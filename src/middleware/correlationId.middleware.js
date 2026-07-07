'use strict';

const { randomUUID } = require('crypto');
const asyncContext = require('../config/asyncContext');
const logger = require('../config/logger');

function correlationIdMiddleware(req, res, next) {
  const entrante = req.headers['x-correlation-id'];
  const correlationId = (typeof entrante === 'string' && entrante.trim()) || randomUUID();
  req.correlationId = correlationId;
  res.setHeader('X-Correlation-Id', correlationId);

  const inicio = process.hrtime.bigint();
  res.on('finish', () => {
    if (req.path === '/health' || req.path === '/metrics') return;
    const duracionMs = Number(process.hrtime.bigint() - inicio) / 1e6;
    const nivel = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info';
    logger[nivel]({ metodo: req.method, ruta: req.originalUrl, statusCode: res.statusCode, duracionMs: Math.round(duracionMs) }, 'Petición HTTP completada');
  });

  asyncContext.run(new Map([['correlationId', correlationId]]), next);
}

module.exports = { correlationIdMiddleware };
