'use strict';

const mysql = require('mysql2/promise');
require('dotenv').config();

// Bulkhead: pool de conexión propio y acotado (connectionLimit bajo a
// propósito) — aislado del pool de medicitas-backend. Un pico de carga en
// este servicio nunca puede agotar las conexiones que el backend principal
// necesita para el resto del sistema.
const pool = mysql.createPool({
  host: process.env.DB_HOST,
  port: process.env.DB_PORT,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  waitForConnections: true,
  connectionLimit: 8,
  queueLimit: 0,
});

module.exports = pool;
