'use strict';

const { DomainError } = require('../domain/errors');

const MAX_CONCURRENTES = parseInt(process.env.MAX_SOLICITUDES_CONCURRENTES || '50');
let enCurso = 0;

function backpressureMiddleware(req, res, next) {
  if (enCurso >= MAX_CONCURRENTES) {
    return next(new DomainError('SERVICIO_SATURADO', 503, 'Servicio saturado. Intente nuevamente en unos segundos.'));
  }
  enCurso++;
  res.on('finish', () => { enCurso--; });
  res.on('close', () => { enCurso--; });
  next();
}

module.exports = { backpressureMiddleware };
