/**
 * Serveur d'ingestion AirScan : MQTT → SQL Server
 * S'abonne à un broker MQTT (ex. HiveMQ), reçoit les mesures, les insère dans Measurements.
 *
 * Format de message attendu (JSON sur le topic configuré) :
 * {
 *   "sensorId": 1,
 *   "pm25": 12.5,
 *   "pm10": 20,
 *   "co2": 450,
 *   "temperature": 22.5,
 *   "humidity": 55
 * }
 * Ou topic airscan/sensor/{sensorId} avec payload sans sensorId (sensorId pris du topic).
 */
require('dotenv').config();
const mqtt = require('mqtt');
const sql = require('mssql');

const MQTT_URL = process.env.MQTT_URL || 'mqtts://localhost';
const MQTT_USER = process.env.MQTT_USER;
const MQTT_PASSWORD = process.env.MQTT_PASSWORD;
const MQTT_TOPIC = process.env.MQTT_TOPIC || 'airscan/measurements';

const dbConfig = {
  user: process.env.DB_USER || 'sa',
  password: process.env.DB_PASSWORD,
  database: process.env.DB_DATABASE || 'AirscanDB',
  server: process.env.DB_SERVER,
  port: parseInt(process.env.DB_PORT || '1433', 10),
  pool: { max: 10, min: 0, idleTimeoutMillis: 30000 },
  options: {
    encrypt: false,
    trustServerCertificate: true,
    enableArithAbort: true
  },
  requestTimeout: 30000
};

let pool = null;

async function getPool() {
  if (pool) return pool;
  console.log('[DB] Connexion à', dbConfig.server + ':' + dbConfig.port, dbConfig.database);
  pool = await sql.connect(dbConfig);
  console.log('[DB] Pool connecté OK');
  return pool;
}

/**
 * Insère une mesure en BDD.
 * @param {object} msg - { sensorId, pm25?, pm10?, co2?, temperature?, humidity? }
 */
async function insertMeasurement(msg) {
  const sensorId = parseInt(msg.sensorId, 10);
  if (isNaN(sensorId) || sensorId < 1) {
    console.warn('[INGEST] sensorId invalide:', msg.sensorId);
    return;
  }
  const pm25 = msg.pm25 != null ? parseFloat(msg.pm25) : null;
  const pm10 = msg.pm10 != null ? parseFloat(msg.pm10) : null;
  const co2 = msg.co2 != null ? parseInt(msg.co2, 10) : null;
  const temperature = msg.temperature != null ? parseFloat(msg.temperature) : null;
  const humidity = msg.humidity != null ? parseFloat(msg.humidity) : null;

  try {
    const p = await getPool();
    await p.request()
      .input('sensorId', sql.Int, sensorId)
      .input('pm25', sql.Decimal(10, 2), pm25)
      .input('pm10', sql.Decimal(10, 2), pm10)
      .input('co2', sql.Int, co2)
      .input('temperature', sql.Decimal(5, 2), temperature)
      .input('humidity', sql.Decimal(5, 2), humidity)
      .query(`
        INSERT INTO dbo.Measurements (SensorId, MeasuredAt, PM25, PM10, CO2, Temperature, Humidity)
        VALUES (@sensorId, SYSUTCDATETIME(), @pm25, @pm10, @co2, @temperature, @humidity)
      `);
    console.log('[INGEST] Mesure insérée sensorId=%s', sensorId);
  } catch (err) {
    console.error('[INGEST] Erreur insert:', err.message);
  }
}

/**
 * Parse le topic pour extraire sensorId si format airscan/sensor/{id}
 */
function sensorIdFromTopic(topic) {
  const parts = topic.split('/');
  const idx = parts.indexOf('sensor');
  if (idx >= 0 && parts[idx + 1]) return parseInt(parts[idx + 1], 10);
  return null;
}

function main() {
  if (!process.env.DB_SERVER) {
    console.error('[CONFIG] DB_SERVER requis dans .env');
    process.exit(1);
  }
  const options = {
    port: parseInt(process.env.MQTT_PORT || '8883', 10),
    reconnectPeriod: 5000,
    rejectUnauthorized: process.env.MQTT_TLS !== '0'
  };
  if (MQTT_USER) options.username = MQTT_USER;
  if (MQTT_PASSWORD) options.password = MQTT_PASSWORD;

  console.log('[MQTT] Connexion à', MQTT_URL, 'topic=', MQTT_TOPIC);
  const client = mqtt.connect(MQTT_URL, options);

  client.on('connect', () => {
    console.log('[MQTT] Connecté');
    client.subscribe(MQTT_TOPIC, { qos: 0 }, (err) => {
      if (err) console.error('[MQTT] Erreur subscribe:', err);
      else console.log('[MQTT] Abonné à', MQTT_TOPIC);
    });
  });

  client.on('error', (err) => console.error('[MQTT] Erreur:', err.message));
  client.on('close', () => console.log('[MQTT] Déconnecté'));
  client.on('reconnect', () => console.log('[MQTT] Reconnexion...'));

  client.on('message', async (topic, payload) => {
    let data = null;
    try {
      data = JSON.parse(payload.toString());
    } catch (e) {
      console.warn('[INGEST] Payload non-JSON ignoré:', payload?.slice(0, 80));
      return;
    }
    const sensorIdFromT = sensorIdFromTopic(topic);
    if (data.sensorId == null && sensorIdFromT != null) data.sensorId = sensorIdFromT;
    await insertMeasurement(data);
  });
}

main();
