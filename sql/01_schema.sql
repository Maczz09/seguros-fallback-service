CREATE DATABASE IF NOT EXISTS db_seguros_fallback CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE db_seguros_fallback;

-- Cache persistente de asegurados/pólizas, alimentada por medicitas-backend
-- cada vez que valida exitosamente contra la aseguradora real ("cache-aside").
-- Sirve como fallback cuando el circuit breaker hacia aseguradora-api está
-- abierto. La vigencia NUNCA se confía ciegamente al leer: se recalcula
-- fecha_inicio <= HOY <= fecha_fin AND estado_poliza='VIGENTE' en cada lectura
-- (mismo criterio que Poliza.estaVigente() en aseguradora-api), así que una
-- póliza que venció naturalmente deja de servirse como válida sin necesidad
-- de ningún job — el worker de reconciliación solo existe para detectar
-- cancelaciones/suspensiones ANTES de la fecha_fin natural.
CREATE TABLE IF NOT EXISTS polizas_cache (
  id                    VARCHAR(36)  NOT NULL DEFAULT (UUID()),
  tipo_documento        VARCHAR(20)  NOT NULL,
  numero_documento      VARCHAR(20)  NOT NULL,
  id_aseguradora        VARCHAR(50)  NOT NULL,
  numero_poliza         VARCHAR(100) NOT NULL,
  plan                  VARCHAR(100),
  porcentaje_cobertura  DECIMAL(5,2),
  fecha_inicio          DATE         NOT NULL,
  fecha_fin             DATE         NOT NULL,
  estado_poliza         ENUM('VIGENTE','VENCIDA','SUSPENDIDA') NOT NULL,
  ultima_verificacion   TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  origen                ENUM('LIVE','RECONCILIACION') NOT NULL DEFAULT 'LIVE',
  correlation_id        VARCHAR(36),
  created_at            TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at            TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  PRIMARY KEY (id),
  UNIQUE KEY uq_documento (tipo_documento, numero_documento),
  INDEX idx_fecha_fin (fecha_fin),
  INDEX idx_ultima_verificacion (ultima_verificacion)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
