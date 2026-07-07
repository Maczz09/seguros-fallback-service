'use strict';

const axios = require('axios');
const logger = require('../config/logger');

/**
 * Notifica eventos de negocio a medicitas-backend, que los inserta en su
 * propio outbox de svc_seg (mismo mecanismo transaccional ya usado por
 * ValidarCoberturaUseCase) y de ahí salen a RabbitMQ (medicitas.events) donde
 * el consumer de auditoría YA EXISTENTE los captura automáticamente — este
 * servicio nunca habla AMQP directo, evita darle credenciales de RabbitMQ a
 * un servicio más (medicitas_rabbitmq solo vive en medicitas_net, no en la
 * red compartida).
 *
 * Best-effort: si falla, se loguea pero NUNCA bloquea el flujo de negocio
 * (cache-aside, lectura de fallback, reconciliación) que la originó.
 */
class AuditoriaNotifier {
  constructor() {
    this.baseUrl = process.env.MEDICITAS_INTERNAL_URL || 'http://medicitas_backend:3000';
    this.token = process.env.INTERNAL_SERVICE_TOKEN;
  }

  async notificar(tipoEvento, payload, correlationId) {
    try {
      await axios.post(
        `${this.baseUrl}/api/v2/coberturas/interno/eventos-fallback`,
        { tipoEvento, payload, correlationId },
        { headers: { Authorization: `Bearer ${this.token}` }, timeout: 3000 }
      );
    } catch (err) {
      logger.warn({ tipoEvento, correlationId, err: err.message }, '[AuditoriaNotifier] No se pudo notificar el evento — no bloquea el flujo principal');
    }
  }
}

module.exports = { AuditoriaNotifier };
