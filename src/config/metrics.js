'use strict';

const client = require('prom-client');

const register = new client.Registry();
client.collectDefaultMetrics({ register });

const httpRequestDuration = new client.Histogram({
  name: 'http_request_duration_seconds',
  help: 'Duración de peticiones HTTP en segundos',
  labelNames: ['method', 'route', 'status_code'],
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
  registers: [register],
});

const httpRequestTotal = new client.Counter({
  name: 'http_requests_total',
  help: 'Total de peticiones HTTP',
  labelNames: ['method', 'route', 'status_code'],
  registers: [register],
});

const httpRequestErrors = new client.Counter({
  name: 'http_request_errors_total',
  help: 'Total de errores HTTP (4xx y 5xx)',
  labelNames: ['method', 'route', 'status_code'],
  registers: [register],
});

// --- Métricas de negocio ---

const cacheUpsertsCounter = new client.Counter({
  name: 'seguros_fallback_cache_upserts_total',
  help: 'Total de escrituras cache-aside (validaciones reales cacheadas)',
  registers: [register],
});

const cacheLecturasCounter = new client.Counter({
  name: 'seguros_fallback_lecturas_total',
  help: 'Total de lecturas de fallback servidas, por resultado',
  labelNames: ['resultado'], // vigente | vencida | no_encontrado
  registers: [register],
});

const reconciliacionCounter = new client.Counter({
  name: 'seguros_fallback_reconciliaciones_total',
  help: 'Total de pólizas reconciliadas contra aseguradora-api real, por resultado',
  labelNames: ['resultado'], // actualizada | sin_cambios | error | omitida_circuito_abierto
  registers: [register],
});

module.exports = {
  register,
  httpRequestDuration,
  httpRequestTotal,
  httpRequestErrors,
  cacheUpsertsCounter,
  cacheLecturasCounter,
  reconciliacionCounter,
};

cacheLecturasCounter.inc({ resultado: 'vigente' }, 0);
cacheLecturasCounter.inc({ resultado: 'vencida' }, 0);
cacheLecturasCounter.inc({ resultado: 'no_encontrado' }, 0);
reconciliacionCounter.inc({ resultado: 'actualizada' }, 0);
reconciliacionCounter.inc({ resultado: 'sin_cambios' }, 0);
reconciliacionCounter.inc({ resultado: 'error' }, 0);
reconciliacionCounter.inc({ resultado: 'omitida_circuito_abierto' }, 0);
