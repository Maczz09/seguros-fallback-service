'use strict';

const { Router } = require('express');
const { internalAuthMiddleware } = require('../middleware/internalAuth.middleware');
const { DomainError } = require('../domain/errors');
const { cacheUpsertsCounter, cacheLecturasCounter } = require('../config/metrics');
const { AuditoriaNotifier } = require('../services/AuditoriaNotifier');

const notifier = new AuditoriaNotifier();

function polizasCacheRoutes(repo) {
  const router = Router();
  router.use(internalAuthMiddleware);

  router.put('/', async (req, res, next) => {
    try {
      const {
        tipoDocumento, numeroDocumento, idAseguradora, numeroPoliza, plan,
        porcentajeCobertura, fechaInicio, fechaFin, estadoPoliza, correlationId,
      } = req.body || {};

      if (!tipoDocumento || !numeroDocumento || !idAseguradora || !numeroPoliza || !fechaInicio || !fechaFin || !estadoPoliza) {
        throw new DomainError('DATOS_INCOMPLETOS', 400, 'Faltan campos obligatorios para cachear la póliza.');
      }

      const cid = correlationId || req.correlationId;
      await repo.upsert({
        tipoDocumento, numeroDocumento, idAseguradora, numeroPoliza, plan,
        porcentajeCobertura, fechaInicio, fechaFin, estadoPoliza,
        origen: 'LIVE', correlationId: cid,
      });

      cacheUpsertsCounter.inc();
      notifier.notificar('CoberturaCacheActualizada', { tipoDocumento, numeroDocumento, numeroPoliza, estadoPoliza }, cid);
      res.status(200).json({ actualizado: true, correlationId: req.correlationId, timestamp: new Date().toISOString() });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:tipoDocumento/:numeroDocumento', async (req, res, next) => {
    try {
      const { tipoDocumento, numeroDocumento } = req.params;
      const resultado = await repo.buscarConVigencia(tipoDocumento, numeroDocumento);

      if (!resultado) {
        cacheLecturasCounter.inc({ resultado: 'no_encontrado' });
        return res.status(200).json({ encontrado: false, correlationId: req.correlationId, timestamp: new Date().toISOString() });
      }

      cacheLecturasCounter.inc({ resultado: resultado.vigente ? 'vigente' : 'vencida' });
      notifier.notificar('CoberturaFallbackServida', { tipoDocumento, numeroDocumento, vigente: resultado.vigente }, req.correlationId);
      res.status(200).json({ ...resultado, correlationId: req.correlationId, timestamp: new Date().toISOString() });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

module.exports = { polizasCacheRoutes };
