'use strict';

const logger = require('./config/logger');
require('dotenv').config();

const { app, polizasCacheRepo } = require('./app');
const { iniciarWorkerReconciliacion } = require('./workers/reconciliacion.worker');

const PORT = process.env.PORT || 4010;

app.listen(PORT, () => {
  logger.info(`seguros-fallback-service escuchando en puerto ${PORT}`);
  iniciarWorkerReconciliacion(polizasCacheRepo);
});
