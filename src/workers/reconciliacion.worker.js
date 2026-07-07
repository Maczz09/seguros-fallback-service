'use strict';

const cron = require('node-cron');
const logger = require('../config/logger');
const { randomUUID } = require('crypto');
const { AseguradoraClient } = require('../services/AseguradoraClient');
const { AuditoriaNotifier } = require('../services/AuditoriaNotifier');
const { reconciliacionCounter } = require('../config/metrics');

const LOTE = parseInt(process.env.RECONCILIACION_LOTE || '20');
const CRON_EXPR = process.env.RECONCILIACION_CRON || '*/5 * * * *'; // cada 5 min
// Con 2+ réplicas detrás del balanceador, el worker de reconciliación SOLO
// debe correr en una — si corriera en todas, cada réplica procesaría el mismo
// lote en paralelo, duplicando la carga hacia aseguradora-api real (justo lo
// que el backpressure busca evitar). El camino HTTP (lectura/escritura del
// cache) sí se beneficia de las N réplicas; la reconciliación no necesita
// paralelismo — un lote de 20 cada 5 min es deliberadamente conservador.
const RECONCILIACION_ACTIVA = process.env.RECONCILIACION_ACTIVA !== 'false';

/**
 * Revalida un lote de pólizas cacheadas contra la aseguradora-api REAL, para
 * detectar cancelaciones/suspensiones anticipadas (antes de fecha_fin) que la
 * sola comparación de fechas en el camino de lectura no puede ver. Backpressure
 * por diseño: lote fijo por tick, nunca una cola creciente — si el circuit
 * breaker está abierto, el ciclo entero se salta sin acumular reintentos.
 *
 * La API /asegurados/validar de aseguradora-api solo distingue
 * asegurado:true (vigente, con datos) | asegurado:false (no vigente o no
 * encontrado) — no expone el motivo exacto (vencida vs suspendida). Ante
 * asegurado:false para una póliza que teníamos como VIGENTE, se marca
 * SUSPENDIDA de forma conservadora: es lo más seguro que se puede inferir sin
 * enriquecer esa API externa (fuera de alcance de este cambio).
 */
function iniciarWorkerReconciliacion(repo) {
  if (!RECONCILIACION_ACTIVA) {
    logger.info('[Reconciliacion] Worker deshabilitado en esta réplica (RECONCILIACION_ACTIVA=false) — corre solo en la réplica designada.');
    return;
  }

  const aseguradoraClient = new AseguradoraClient();
  const notifier = new AuditoriaNotifier();

  cron.schedule(CRON_EXPR, async () => {
    if (aseguradoraClient.circuitoAbierto()) {
      logger.warn('[Reconciliacion] Circuit breaker hacia aseguradora-api abierto — ciclo omitido por completo.');
      return;
    }

    let lote;
    try {
      lote = await repo.obtenerLoteParaReconciliar(LOTE);
    } catch (err) {
      logger.error({ err: err.message }, '[Reconciliacion] Error obteniendo lote');
      return;
    }

    if (lote.length === 0) return;
    logger.info({ tamano: lote.length }, '[Reconciliacion] Iniciando ciclo');

    for (const item of lote) {
      const correlationId = randomUUID();
      try {
        const respuesta = await aseguradoraClient.validar(item.tipoDocumento, item.numeroDocumento);

        if (respuesta?.asegurado) {
          await repo.upsert({
            tipoDocumento: item.tipoDocumento,
            numeroDocumento: item.numeroDocumento,
            idAseguradora: 'aseguradora-prosalud',
            numeroPoliza: respuesta.numeroPoliza,
            plan: respuesta.plan,
            porcentajeCobertura: respuesta.porcentajeCobertura,
            fechaInicio: respuesta.vigencia?.fechaInicio,
            fechaFin: respuesta.vigencia?.fechaFin,
            estadoPoliza: 'VIGENTE',
            origen: 'RECONCILIACION',
            correlationId,
          });
          reconciliacionCounter.inc({ resultado: 'actualizada' });
        } else {
          await repo.upsert({
            tipoDocumento: item.tipoDocumento,
            numeroDocumento: item.numeroDocumento,
            idAseguradora: 'aseguradora-prosalud',
            numeroPoliza: item.numeroPoliza,
            estadoPoliza: 'SUSPENDIDA',
            fechaInicio: new Date().toISOString().split('T')[0],
            fechaFin: new Date().toISOString().split('T')[0],
            origen: 'RECONCILIACION',
            correlationId,
          });
          reconciliacionCounter.inc({ resultado: 'sin_cambios' });
        }

        notifier.notificar('CoberturaReconciliada', { tipoDocumento: item.tipoDocumento, numeroDocumento: item.numeroDocumento }, correlationId);
      } catch (err) {
        reconciliacionCounter.inc({ resultado: err.code === 'EOPENBREAKER' ? 'omitida_circuito_abierto' : 'error' });
        logger.warn({ item, err: err.message }, '[Reconciliacion] Fallo revalidando póliza — se reintenta en el próximo ciclo');
      }
    }

    logger.info({ tamano: lote.length }, '[Reconciliacion] Ciclo completado');
  });

  logger.info(`[Reconciliacion] Worker iniciado (cron: ${CRON_EXPR}, lote: ${LOTE}).`);
}

module.exports = { iniciarWorkerReconciliacion };
