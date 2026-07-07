'use strict';

const axios = require('axios');
const http = require('http');
const https = require('https');
const CircuitBreaker = require('opossum');
const logger = require('../config/logger');

/**
 * Cliente HTTP hacia aseguradora-api real, usado EXCLUSIVAMENTE por el worker
 * de reconciliación (nunca por el camino de lectura del fallback, que es
 * puramente local). Bulkhead propio (http.Agent dedicado) + circuit breaker
 * propio — completamente aislado del AseguradoraAxiosAdapter de
 * medicitas-backend; un problema aquí no afecta al flujo de validación en vivo.
 *
 * Sin .fallback() registrado en opossum a propósito — igual que
 * circuitBreakerConfig.js de medicitas-backend: el breaker debe rechazar
 * limpio para que el worker decida saltarse el ciclo, no resolver con un
 * valor sintético que oculte el fallo.
 */
class AseguradoraClient {
  constructor() {
    this.client = axios.create({
      baseURL: process.env.ASEGURADORA_API_URL || 'http://localhost:4001/api/v2',
      timeout: parseInt(process.env.HTTP_TIMEOUT_MS || '3000'),
      headers: { 'X-Api-Key': process.env.ASEGURADORA_API_KEY },
      httpAgent: new http.Agent({ maxSockets: 10 }),
      httpsAgent: new https.Agent({ maxSockets: 10 }),
    });

    this.breaker = new CircuitBreaker(this._llamadaReal.bind(this), {
      timeout: parseInt(process.env.CB_TIMEOUT_MS || '3500'),
      errorThresholdPercentage: parseInt(process.env.CB_ERROR_THRESHOLD || '50'),
      resetTimeout: parseInt(process.env.CB_RESET_TIMEOUT_MS || '30000'),
      volumeThreshold: 5,
      rollingCountTimeout: 10000,
      rollingCountBuckets: 10,
    });

    this.breaker.on('open', () => logger.warn('[AseguradoraClient] Circuit Breaker ABIERTO — reconciliación se pausa hasta que cierre.'));
    this.breaker.on('close', () => logger.info('[AseguradoraClient] Circuit Breaker CERRADO — reconciliación puede continuar.'));
  }

  async _llamadaReal(tipoDocumento, numeroDocumento) {
    const { data } = await this.client.get('/asegurados/validar', {
      params: { tipoDocumento, numeroDocumento },
    });
    return data;
  }

  /** true si el circuito está abierto — el worker usa esto para saltar el ciclo entero sin acumular reintentos. */
  circuitoAbierto() {
    return this.breaker.opened;
  }

  async validar(tipoDocumento, numeroDocumento) {
    return this.breaker.fire(tipoDocumento, numeroDocumento);
  }
}

module.exports = { AseguradoraClient };
