# seguros-fallback-service 🛡️

Cache-aside persistente de pólizas de seguro, usado por [`medicitas-backend`](../medicitas-backend) como fallback cuando `aseguradora-prosalud-api` no responde (circuit breaker abierto). Nace en la v2.1.0 del ecosistema MediCitas.

## Índice

- [Por qué existe](#por-qué-existe)
- [Arquitectura](#arquitectura)
- [El problema de la vigencia](#el-problema-de-la-vigencia)
- [Endpoints](#endpoints)
- [Worker de reconciliación](#worker-de-reconciliación)
- [Balanceador de carga](#balanceador-de-carga)
- [Auditoría](#auditoría)
- [Resiliencia y bulkhead](#resiliencia-y-bulkhead)
- [Observabilidad](#observabilidad)
- [Variables de entorno](#variables-de-entorno)
- [Infraestructura Docker](#infraestructura-docker)
- [Instalación y ejecución](#instalación-y-ejecución)
- [Comandos útiles](#comandos-útiles)

## Por qué existe

Cuando `medicitas-backend` valida la cobertura de un paciente, llama a `aseguradora-prosalud-api` en tiempo real. Si esa API está caída, el circuit breaker de `medicitas-backend` se abre y, sin este servicio, la única respuesta posible es un `PENDIENTE` genérico — sin importar si ese mismo paciente ya fue validado exitosamente minutos u horas antes.

Este servicio resuelve eso: cada validación **real y exitosa** contra `aseguradora-prosalud-api` se cachea aquí (escritura best-effort, no bloquea la respuesta al usuario). Cuando el circuit breaker de `medicitas-backend` está abierto, en vez de devolver `PENDIENTE` a ciegas, primero consulta este cache — si encuentra al paciente y su póliza sigue vigente, responde `APROBADA`/`RECHAZADA` con datos reales en vez de un "no sé".

## Arquitectura

```
medicitas-backend (AseguradoraAxiosAdapter)
  │
  │  circuit breaker CERRADO → llama directo a aseguradora-prosalud-api
  │                             (y cachea el resultado aquí, best-effort)
  │
  │  circuit breaker ABIERTO → GET /interno/polizas-cache/:tipo/:numero
  ▼
seguros-fallback-lb (nginx, least_conn)
  ├── seguros-fallback-1 (RECONCILIACION_ACTIVA=true)
  └── seguros-fallback-2 (RECONCILIACION_ACTIVA=false)
         │
         ▼
  mysql-seguros-fallback (BD propia, dedicada)
```

Servicio standalone, en su propio proceso/contenedor/BD — el aislamiento de proceso es la forma de bulkhead más fuerte disponible. No importa código de `medicitas-backend` ni viceversa; toda la comunicación es HTTP.

## El problema de la vigencia

Guardar "este paciente está asegurado" y confiar en ese dato para siempre sería incorrecto: una póliza vence, o la aseguradora la suspende antes de tiempo. Se resuelve en dos niveles:

1. **En cada lectura**, la vigencia se recalcula en el momento — nunca se confía en un flag `estado_poliza='VIGENTE'` guardado sin verificar:
   ```sql
   (estado_poliza = 'VIGENTE' AND CURDATE() BETWEEN fecha_inicio AND fecha_fin) AS vigente
   ```
   Una póliza cacheada hace dos meses que ya venció naturalmente deja de servirse como válida sin que ningún job tenga que hacer nada — el dato caduca solo.

2. **Cancelaciones anticipadas** (la aseguradora corta una póliza antes de su `fecha_fin` natural) no las detecta la sola comparación de fechas — de eso se encarga el [worker de reconciliación](#worker-de-reconciliación).

## Endpoints

Todos bajo `/interno/polizas-cache`, autenticados con `Authorization: Bearer <INTERNAL_SERVICE_TOKEN>` (mismo patrón que los adaptadores S2S internos de `medicitas-backend` — comparación exacta contra la env var, fail-closed si no está configurada).

| Método | Ruta | Descripción |
|---|---|---|
| `PUT` | `/interno/polizas-cache` | Upsert por clave natural (`tipoDocumento`+`numeroDocumento`). Llamado por `medicitas-backend` tras cada validación real y exitosa. Idempotente — reejecutar con los mismos datos no duplica. |
| `GET` | `/interno/polizas-cache/:tipoDocumento/:numeroDocumento` | Lectura de fallback, con vigencia recalculada. Responde `{encontrado, vigente, ...datos}` o `{encontrado:false}`. |

Además:

| Método | Ruta | Auth | Descripción |
|---|---|---|---|
| `GET` | `/health` | No | Liveness check para el healthcheck de Docker |
| `GET` | `/metrics` | No | Métricas Prometheus |

## Worker de reconciliación

Cron (`RECONCILIACION_CRON`, default `*/5 * * * *`) que revalida un **lote fijo** (`RECONCILIACION_LOTE`, default 20 — nunca una cola creciente) de pólizas cacheadas contra la `aseguradora-prosalud-api` real, priorizando las que vencen antes o llevan más tiempo sin revalidar (`ORDER BY fecha_fin ASC, ultima_verificacion ASC`).

- Usa **su propio** circuit breaker + `http.Agent` dedicado hacia `aseguradora-prosalud-api` (bulkhead independiente del camino de lectura/escritura HTTP). Si ese breaker está abierto, el ciclo entero se salta sin acumular reintentos — es el backpressure natural del worker.
- Con 2+ réplicas detrás del balanceador, **solo una** debe correr el worker — si corriera en todas, cada réplica procesaría el mismo lote en paralelo, duplicando la carga hacia la aseguradora real. Controlado por `RECONCILIACION_ACTIVA` (`true` en la réplica 1, `false` en la 2).
- `asegurado:false` para una póliza que se tenía como `VIGENTE` se marca `SUSPENDIDA` de forma conservadora — la API `/asegurados/validar` de la aseguradora no distingue vencida/suspendida/no-encontrada, así que es lo más seguro que se puede inferir sin enriquecer esa API externa.

## Balanceador de carga

`nginx.conf` define un `upstream` con `least_conn` sobre las 2 réplicas — primer uso real de un balanceador en el ecosistema MediCitas (antes, nginx solo hacía reverse-proxy directo a un único backend). `least_conn` en vez de round-robin porque las peticiones tienen duración variable (una lectura de cache es rápida; una escritura con notificación de auditoría es un poco más lenta).

## Auditoría

Sin código nuevo en el consumer de auditoría de `medicitas-backend`: los eventos (`CoberturaCacheActualizada`, `CoberturaFallbackServida`, `CoberturaReconciliada`) se relayan por HTTP a `POST {MEDICITAS_INTERNAL_URL}/api/v2/coberturas/interno/eventos-fallback`, que los inserta en el outbox existente de `medicitas-backend` — reusando 100% el pipeline outbox → RabbitMQ → auditoría ya establecido. El envío es best-effort (`AuditoriaNotifier`): si falla, se loguea y no bloquea la operación principal.

## Resiliencia y bulkhead

| Recurso | Aislamiento |
|---|---|
| Proceso | Contenedor propio, separado de `medicitas-backend` |
| Base de datos | `mysql-seguros-fallback` dedicada, pool `mysql2` acotado (`connectionLimit: 8`) |
| Salida hacia aseguradora-api (worker) | `http.Agent({maxSockets:10})` + circuit breaker propios, independientes del adaptador de `medicitas-backend` |
| Entrada HTTP | `backpressureMiddleware` — rechaza con `503 SERVICIO_SATURADO` por encima de `MAX_SOLICITUDES_CONCURRENTES` |

## Observabilidad

`GET /metrics` (Prometheus), scrapeado desde `medicitas_prometheus` vía `medicitas_shared_net`. Métricas propias, además de las HTTP estándar (`http_request_duration_seconds`, `http_requests_total`, `http_request_errors_total`):

| Métrica | Labels | Qué mide |
|---|---|---|
| `seguros_fallback_cache_upserts_total` | — | Escrituras cache-aside |
| `seguros_fallback_lecturas_total` | `resultado` (`vigente`\|`vencida`\|`no_encontrado`) | Lecturas de fallback servidas |
| `seguros_fallback_reconciliaciones_total` | `resultado` (`actualizada`\|`sin_cambios`\|`error`\|`omitida_circuito_abierto`) | Resultado de cada póliza revalidada por el worker |

Logs estructurados (Pino) con `correlationId` vía `AsyncLocalStorage`, enviados a Loki (`LOKI_HOST`) con el label `seguros-fallback-service` — mismo patrón que los otros backends del ecosistema.

## Variables de entorno

| Variable | Descripción | Default |
|---|---|---|
| `DB_HOST` / `DB_PORT` / `DB_USER` / `DB_PASSWORD` / `DB_NAME` | Conexión a `mysql-seguros-fallback` | — |
| `INTERNAL_SERVICE_TOKEN` | Secreto compartido para autenticar llamadas desde `medicitas-backend` (mismo valor que en ese repo) | — |
| `ASEGURADORA_API_URL` / `ASEGURADORA_API_KEY` | Cliente del worker de reconciliación hacia `aseguradora-prosalud-api` | — |
| `MEDICITAS_INTERNAL_URL` | Base URL para relayar eventos de auditoría | `http://medicitas_backend:3000` |
| `MAX_SOLICITUDES_CONCURRENTES` | Umbral del backpressure de entrada | `50` |
| `RECONCILIACION_ACTIVA` | Si `false`, esta réplica no programa el cron de reconciliación | `true` |
| `RECONCILIACION_LOTE` | Tamaño del lote por ciclo | `20` |
| `RECONCILIACION_CRON` | Expresión cron del worker | `*/5 * * * *` |
| `LOKI_HOST` / `LOKI_APP_LABEL` | Logging estructurado | — |

Ver `.env.example`.

## Infraestructura Docker

| Servicio | Contenedor | Rol |
|---|---|---|
| `seguros-fallback-1` | `seguros_fallback_1` | Réplica con reconciliación activa |
| `seguros-fallback-2` | `seguros_fallback_2` | Réplica sin reconciliación |
| `seguros-fallback-lb` | `seguros_fallback_lb` | nginx, `least_conn`, único puerto publicado (`4010`) |
| `mysql-seguros-fallback` | `mysql_seguros_fallback` | BD dedicada |

Redes: `seguros_fallback_net` (interna, entre las réplicas y su BD) + `medicitas_shared_net` (externa, para que `medicitas-backend`/Prometheus/Loki alcancen el servicio y viceversa).

## Instalación y ejecución

```bash
cp .env.example .env
# completar DB_PASSWORD, INTERNAL_SERVICE_TOKEN (igual al de medicitas-backend),
# ASEGURADORA_API_URL, ASEGURADORA_API_KEY

docker compose up -d --build
```

El servicio queda disponible en `http://localhost:4010` (a través del balanceador). `medicitas-backend` debe apuntar `SEGUROS_FALLBACK_URL=http://seguros_fallback_lb:4010` en su propio `.env`.

Desarrollo local sin Docker (requiere MySQL accesible):

```bash
npm install
npm run dev   # node --watch src/server.js
```

## Comandos útiles

```bash
# Logs de una réplica
docker logs -f seguros_fallback_1

# Probar el upsert manualmente
curl -X PUT http://localhost:4010/interno/polizas-cache \
  -H "Authorization: Bearer $INTERNAL_SERVICE_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"tipoDocumento":"DNI","numeroDocumento":"12345678","idAseguradora":"aseguradora-prosalud","numeroPoliza":"POL-1","porcentajeCobertura":80,"fechaInicio":"2026-01-01","fechaFin":"2026-12-31","estadoPoliza":"VIGENTE"}'

# Probar la lectura de fallback
curl http://localhost:4010/interno/polizas-cache/DNI/12345678 \
  -H "Authorization: Bearer $INTERNAL_SERVICE_TOKEN"

# Ver métricas
curl http://localhost:4010/metrics
```
