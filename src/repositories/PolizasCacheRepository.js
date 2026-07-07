'use strict';

const { randomUUID } = require('crypto');
const pool = require('../config/database');

class PolizasCacheRepository {
  /**
   * Upsert por clave natural (tipo_documento+numero_documento) — reejecutar
   * con los mismos datos no duplica ni cambia el resultado final (idempotente).
   */
  async upsert({
    tipoDocumento, numeroDocumento, idAseguradora, numeroPoliza, plan,
    porcentajeCobertura, fechaInicio, fechaFin, estadoPoliza, origen, correlationId,
  }) {
    const id = randomUUID();
    await pool.execute(
      `INSERT INTO polizas_cache
        (id, tipo_documento, numero_documento, id_aseguradora, numero_poliza, plan,
         porcentaje_cobertura, fecha_inicio, fecha_fin, estado_poliza, origen, correlation_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         id_aseguradora = VALUES(id_aseguradora),
         numero_poliza = VALUES(numero_poliza),
         plan = VALUES(plan),
         porcentaje_cobertura = VALUES(porcentaje_cobertura),
         fecha_inicio = VALUES(fecha_inicio),
         fecha_fin = VALUES(fecha_fin),
         estado_poliza = VALUES(estado_poliza),
         ultima_verificacion = CURRENT_TIMESTAMP,
         origen = VALUES(origen),
         correlation_id = VALUES(correlation_id)`,
      [id, tipoDocumento, numeroDocumento, idAseguradora, numeroPoliza, plan || null,
       porcentajeCobertura ?? null, fechaInicio, fechaFin, estadoPoliza, origen, correlationId || null]
    );
  }

  /**
   * Lectura con vigencia recalculada en el momento — nunca confía en
   * estado_poliza='VIGENTE' guardado sin verificar el rango de fechas.
   */
  async buscarConVigencia(tipoDocumento, numeroDocumento) {
    const [rows] = await pool.execute(
      `SELECT *,
              (estado_poliza = 'VIGENTE' AND CURDATE() BETWEEN fecha_inicio AND fecha_fin) AS vigente
       FROM polizas_cache
       WHERE tipo_documento = ? AND numero_documento = ?
       LIMIT 1`,
      [tipoDocumento, numeroDocumento]
    );
    if (rows.length === 0) return null;
    const r = rows[0];
    return {
      encontrado: true,
      vigente: !!r.vigente,
      idAseguradora: r.id_aseguradora,
      numeroPoliza: r.numero_poliza,
      plan: r.plan,
      porcentajeCobertura: r.porcentaje_cobertura !== null ? parseFloat(r.porcentaje_cobertura) : null,
      fechaInicio: r.fecha_inicio,
      fechaFin: r.fecha_fin,
      estadoPoliza: r.estado_poliza,
      ultimaVerificacion: r.ultima_verificacion,
    };
  }

  /** Lote para el worker de reconciliación: prioriza las que vencen antes o llevan más tiempo sin revalidar. */
  async obtenerLoteParaReconciliar(limit = 20) {
    const [rows] = await pool.query(
      `SELECT id, tipo_documento, numero_documento, numero_poliza
       FROM polizas_cache
       ORDER BY fecha_fin ASC, ultima_verificacion ASC
       LIMIT ${Number(limit)}`
    );
    return rows.map((r) => ({
      id: r.id,
      tipoDocumento: r.tipo_documento,
      numeroDocumento: r.numero_documento,
      numeroPoliza: r.numero_poliza,
    }));
  }
}

module.exports = { PolizasCacheRepository };
