'use strict';

const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
require('dotenv').config();

const pool = require('./config/database');
const { PolizasCacheRepository } = require('./repositories/PolizasCacheRepository');
const { polizasCacheRoutes } = require('./routes/polizasCache.routes');
const { correlationIdMiddleware } = require('./middleware/correlationId.middleware');
const { errorHandler } = require('./middleware/errorHandler.middleware');
const { metricsMiddleware } = require('./middleware/metrics.middleware');
const { backpressureMiddleware } = require('./middleware/backpressure.middleware');
const { register } = require('./config/metrics');

const app = express();
app.use(helmet());
app.use(cors());
app.use(metricsMiddleware);
app.use(correlationIdMiddleware);
app.use(express.json());

const polizasCacheRepo = new PolizasCacheRepository(pool);

app.get('/health', (req, res) => res.status(200).json({ status: 'ok', servicio: 'seguros-fallback-service' }));

app.get('/metrics', async (req, res) => {
  try {
    res.set('Content-Type', register.contentType);
    res.end(await register.metrics());
  } catch (err) {
    res.status(500).end(err.message);
  }
});

app.use('/interno/polizas-cache', backpressureMiddleware, polizasCacheRoutes(polizasCacheRepo));

app.use((req, res) => {
  res.status(404).json({
    codigo: 'RUTA_NO_ENCONTRADA',
    mensaje: `${req.method} ${req.path} no existe.`,
    correlationId: req.correlationId || null,
    timestamp: new Date().toISOString(),
  });
});

app.use(errorHandler);

module.exports = { app, polizasCacheRepo };
