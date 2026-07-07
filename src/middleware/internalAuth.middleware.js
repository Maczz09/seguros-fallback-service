'use strict';

const { DomainError } = require('../domain/errors');

// Este servicio solo lo llama medicitas-backend (nunca farmacia-api/aseguradora-api
// directamente) — reusa el mismo patrón INTERNAL_SERVICE_TOKEN ya establecido
// para los adaptadores S2S internos, en vez del flujo OAuth client-credentials
// (ese es específico para servicios externos al ecosistema).
function internalAuthMiddleware(req, res, next) {
  const header = req.headers['authorization'] || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : null;

  if (!process.env.INTERNAL_SERVICE_TOKEN) {
    return next(new DomainError('SERVICIO_MAL_CONFIGURADO', 503, 'INTERNAL_SERVICE_TOKEN no configurado.'));
  }
  if (!token || token !== process.env.INTERNAL_SERVICE_TOKEN.trim()) {
    return next(new DomainError('NO_AUTORIZADO', 401, 'Token de servicio inválido o ausente.'));
  }
  next();
}

module.exports = { internalAuthMiddleware };
