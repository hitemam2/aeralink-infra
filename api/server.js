require('dotenv').config();
const path = require('path');
const express = require('express');
const cors = require('cors');
const jwt = require('jsonwebtoken');
const loginAttempts = {};
function checkRateLimit(ip) {
  if (!loginAttempts[ip]) loginAttempts[ip] = [];
  const now = Date.now();
  loginAttempts[ip] = loginAttempts[ip].filter(t => now - t < 15 * 60 * 1000);
  if (loginAttempts[ip].length >= 5) return false;
  loginAttempts[ip].push(now);
  return true;
}
const sql = require('mssql');

const app = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'AirscanSecretTresLong2026ChangeMoiEnProd';

app.use(cors());
app.use(express.json());

const dbConfig = {
  user: process.env.DB_USER || 'sa',
  password: process.env.DB_PASSWORD,
  database: process.env.DB_DATABASE || 'AirscanDB',
  server: process.env.DB_SERVER,
  port: parseInt(process.env.DB_PORT || '1433', 10),
  pool: {
    max: 10,
    min: 0,
    idleTimeoutMillis: 30000
  },
  options: {
    encrypt: false,
    trustServerCertificate: true,
    enableArithAbort: true,
    instanceName: undefined
  },
  requestTimeout: 30000
};

let pool = null;

async function getPool() {
  if (pool) return pool;
  console.log('[DB] Connexion a', dbConfig.server + ':' + dbConfig.port, dbConfig.database);
  try {
    pool = await sql.connect(dbConfig);
    console.log('[DB] Pool connecte OK');
    return pool;
  } catch (err) {
    console.error('[DB] Erreur connexion:', err.message);
    throw err;
  }
}

function hashPassword(password) {
  const crypto = require('crypto');
  return crypto.createHash('sha256').update(Buffer.from(password, 'utf16le')).digest('hex');
}

function authMiddleware(req, res, next) {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Token manquant' });
  }
  const token = auth.slice(7);
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded;
    next();
  } catch (e) {
    return res.status(401).json({ error: 'Token invalide ou expire' });
  }
}

app.get('/api/health', async (req, res) => {
  try {
    const p = await getPool();
    await p.request().query('SELECT 1 AS n');
    res.json({ status: 'ok', db: 'connected' });
  } catch (err) {
    res.status(500).json({ status: 'error', db: err.message });
  }
});

app.post('/api/login', async (req, res) => {
  const clientIp = req.ip || req.connection.remoteAddress;
  if (!checkRateLimit(clientIp)) return res.status(429).json({ error: 'Trop de tentatives, réessayez dans 15 minutes.' });
  const { email, password } = req.body || {};
  if (!email || !password) {
    return res.status(400).json({ error: 'Email et mot de passe requis' });
  }
  try {
    const p = await getPool();
    const hash = hashPassword(password);
    const result = await p.request()
      .input('email', sql.NVarChar(255), email)
      .input('passwordHash', sql.NVarChar(64), hash)
      .query(`
        SELECT Id, Email, FullName, Role, ClientId
        FROM dbo.Users
        WHERE Email = @email AND PasswordHash = @passwordHash
      `);
    if (!result.recordset || result.recordset.length === 0) {
      return res.status(401).json({ error: 'Identifiants incorrects' });
    }
    const user = result.recordset[0];
    const payload = { id: user.Id, email: user.Email, role: user.Role };
    if (user.ClientId != null) payload.clientId = user.ClientId;
    const token = jwt.sign(payload, JWT_SECRET, { expiresIn: '24h' });
    const userResponse = {
      id: user.Id,
      email: user.Email,
      fullName: user.FullName,
      role: user.Role
    };
    if (user.ClientId != null) userResponse.clientId = user.ClientId;
    res.json({ token, user: userResponse });
  } catch (err) {
    console.error('[POST /api/login]', err.message);
    res.status(500).json({ error: 'Erreur serveur', detail: err.message });
  }
});

app.get('/api/me', authMiddleware, (req, res) => {
  res.json({ user: req.user });
});

// Changement de mot de passe (utilisateur connecte)
app.put('/api/me/password', authMiddleware, async (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (!currentPassword || !newPassword) {
    return res.status(400).json({ error: 'Ancien et nouveau mot de passe requis' });
  }
  if (newPassword.length < 8) {
    return res.status(400).json({ error: 'Le nouveau mot de passe doit faire au moins 8 caracteres' });
  }
  try {
    const p = await getPool();
    const currentHash = hashPassword(currentPassword);
    const check = await p.request()
      .input('id', sql.Int, req.user.id)
      .input('passwordHash', sql.NVarChar(64), currentHash)
      .query('SELECT Id FROM dbo.Users WHERE Id = @id AND PasswordHash = @passwordHash');
    if (!check.recordset || check.recordset.length === 0) {
      return res.status(401).json({ error: 'Mot de passe actuel incorrect' });
    }
    const newHash = hashPassword(newPassword);
    await p.request()
      .input('id', sql.Int, req.user.id)
      .input('newHash', sql.NVarChar(64), newHash)
      .query('UPDATE dbo.Users SET PasswordHash = @newHash WHERE Id = @id');
    res.json({ success: true });
  } catch (err) {
    console.error('[PUT /api/me/password]', err.message);
    res.status(500).json({ error: 'Erreur serveur', detail: err.message });
  }
});

app.get('/api/dashboard', authMiddleware, async (req, res) => {
  try {
    const p = await getPool();
    const [clients, sensors, measurements] = await Promise.all([
      p.request().query('SELECT COUNT(*) AS n FROM dbo.Clients'),
      p.request().query('SELECT COUNT(*) AS n FROM dbo.Sensors'),
      p.request().query('SELECT COUNT(*) AS n FROM dbo.Measurements')
    ]);
    const payload = {
      user: req.user,
      stats: {
        clients: clients.recordset[0].n,
        sensors: sensors.recordset[0].n,
        measurements: measurements.recordset[0].n
      }
    };
    if (req.user.role === 'admin') {
      const [recent, allClients] = await Promise.all([
        p.request().query(`
          SELECT TOP 5 c.Id, c.Name, c.Address, sub.LastAt AS LastMeasurementAt
          FROM dbo.Clients c
          OUTER APPLY (SELECT MAX(m.MeasuredAt) AS LastAt FROM dbo.Measurements m INNER JOIN dbo.Sensors s ON s.Id = m.SensorId AND s.ClientId = c.Id) sub
          ORDER BY sub.LastAt DESC, c.Name
        `),
        p.request().query('SELECT Id, Name, Address FROM dbo.Clients ORDER BY Name')
      ]);
      payload.recentClients = recent.recordset || [];
      payload.clientsForMap = allClients.recordset || [];
    }
    res.json(payload);
  } catch (err) {
    console.error('[GET /api/dashboard]', err.message);
    res.status(500).json({ error: 'Erreur serveur', detail: err.message });
  }
});

// --- Admin : liste clients, détail client, données (réservé admin) ---
function adminOnlyMiddleware(req, res, next) {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Acces reserve aux administrateurs' });
  }
  next();
}

// Mesures dernières 24 h (comptage par tranche d'1 h) pour mini courbe admin
app.get('/api/dashboard/last24h', authMiddleware, adminOnlyMiddleware, async (req, res) => {
  try {
    const p = await getPool();
    const result = await p.request().query(`
      SELECT DATEDIFF(HOUR, MeasuredAt, GETDATE()) AS HoursAgo, COUNT(*) AS Cnt
      FROM dbo.Measurements
      WHERE MeasuredAt >= DATEADD(HOUR, -24, GETDATE())
      GROUP BY DATEDIFF(HOUR, MeasuredAt, GETDATE())
      ORDER BY DATEDIFF(HOUR, MeasuredAt, GETDATE())
    `);
    const values = Array(24).fill(0);
    (result.recordset || []).forEach(r => {
      const idx = 23 - (r.HoursAgo >= 0 && r.HoursAgo < 24 ? r.HoursAgo : 0);
      if (idx >= 0 && idx < 24) values[idx] = r.Cnt;
    });
    const labels = Array.from({ length: 24 }, (_, i) => (23 - i) + 'h');
    res.json({ labels, values });
  } catch (err) {
    console.error('[GET /api/dashboard/last24h]', err.message);
    res.status(500).json({ error: 'Erreur serveur', detail: err.message });
  }
});

// Jours du mois ayant au moins une mesure (pour calendrier admin)
app.get('/api/admin/stats/measurement-days', authMiddleware, adminOnlyMiddleware, async (req, res) => {
  const year = parseInt(req.query.year, 10);
  const month = parseInt(req.query.month, 10);
  if (isNaN(year) || isNaN(month) || month < 1 || month > 12) {
    return res.status(400).json({ error: 'Parametres year et month requis (1-12)' });
  }
  try {
    const p = await getPool();
    const result = await p.request()
      .input('year', sql.Int, year)
      .input('month', sql.Int, month)
      .query(`
        SELECT DISTINCT CAST(m.MeasuredAt AS DATE) AS Day
        FROM dbo.Measurements m
        WHERE YEAR(m.MeasuredAt) = @year AND MONTH(m.MeasuredAt) = @month
        ORDER BY Day
      `);
    const dates = (result.recordset || []).map(r => {
      const d = r.Day;
      if (!d) return null;
      const s = typeof d === 'string' ? d.slice(0, 10) : new Date(d).toISOString().slice(0, 10);
      return s;
    }).filter(Boolean);
    res.json({ dates });
  } catch (err) {
    console.error('[GET /api/admin/stats/measurement-days]', err.message);
    res.status(500).json({ error: 'Erreur serveur', detail: err.message });
  }
});

app.get('/api/admin/clients', authMiddleware, adminOnlyMiddleware, async (req, res) => {
  const q = (req.query.q && String(req.query.q).trim()) || '';
  const likePattern = q ? '%' + String(q).replace(/%/g, '[%]').replace(/_/g, '[_]') + '%' : '%';
  try {
    const p = await getPool();
    const result = await p.request()
      .input('q', sql.NVarChar(255), likePattern)
      .query(`
        SELECT c.Id, c.Name, c.Address, c.ContactEmail,
          (SELECT COUNT(*) FROM dbo.Sensors s WHERE s.ClientId = c.Id) AS SensorCount,
          (SELECT MAX(m.MeasuredAt) FROM dbo.Measurements m INNER JOIN dbo.Sensors s ON s.Id = m.SensorId AND s.ClientId = c.Id) AS LastMeasurementAt
        FROM dbo.Clients c
        WHERE (ISNULL(c.Name, '') LIKE @q OR ISNULL(c.Address, '') LIKE @q)
        ORDER BY c.Name
      `);
    res.json({ clients: result.recordset || [] });
  } catch (err) {
    console.error('[GET /api/admin/clients]', err.message);
    res.status(500).json({ error: 'Erreur serveur', detail: err.message });
  }
});

app.get('/api/admin/clients/:id', authMiddleware, adminOnlyMiddleware, async (req, res) => {
  const clientId = parseInt(req.params.id, 10);
  if (isNaN(clientId)) return res.status(400).json({ error: 'Id client invalide' });
  try {
    const p = await getPool();
    const [client, sensors] = await Promise.all([
      p.request().input('id', sql.Int, clientId).query('SELECT Id, Name, Address, ContactEmail FROM dbo.Clients WHERE Id = @id'),
      p.request().input('clientId', sql.Int, clientId).query('SELECT Id, Name, Location, SensorType, SerialNumber, IsActive FROM dbo.Sensors WHERE ClientId = @clientId ORDER BY Name')
    ]);
    if (!client.recordset || client.recordset.length === 0) {
      return res.status(404).json({ error: 'Client introuvable' });
    }
    res.json({
      client: client.recordset[0],
      sensors: sensors.recordset || []
    });
  } catch (err) {
    console.error('[GET /api/admin/clients/:id]', err.message);
    res.status(500).json({ error: 'Erreur serveur', detail: err.message });
  }
});

app.get('/api/admin/clients/:id/measurements', authMiddleware, adminOnlyMiddleware, async (req, res) => {
  const clientId = parseInt(req.params.id, 10);
  const { date, dateFrom, dateTo, sensorId } = req.query;
  if (isNaN(clientId)) return res.status(400).json({ error: 'Id client invalide' });
  const singleDate = date;
  const range = dateFrom && dateTo;
  if (!singleDate && !range) return res.status(400).json({ error: 'Parametres date ou dateFrom+dateTo requis' });
  try {
    const p = await getPool();
    const reqSql = p.request().input('clientId', sql.Int, clientId);
    let whereClause = '';
    if (singleDate) {
      reqSql.input('date', sql.Date, singleDate);
      whereClause = 'CAST(m.MeasuredAt AS DATE) = @date';
    } else {
      reqSql.input('dateFrom', sql.Date, dateFrom).input('dateTo', sql.Date, dateTo);
      whereClause = 'CAST(m.MeasuredAt AS DATE) >= @dateFrom AND CAST(m.MeasuredAt AS DATE) <= @dateTo';
    }
    let sqlText = `
      SELECT s.Id AS SensorId, s.Name AS SensorName, DATEPART(HOUR, m.MeasuredAt) AS Hour,
             AVG(CAST(m.PM25 AS FLOAT)) AS PM25, AVG(CAST(m.PM10 AS FLOAT)) AS PM10, AVG(m.CO2) AS CO2,
             AVG(CAST(m.Temperature AS FLOAT)) AS Temperature, AVG(CAST(m.Humidity AS FLOAT)) AS Humidity
      FROM dbo.Measurements m
      INNER JOIN dbo.Sensors s ON s.Id = m.SensorId AND s.ClientId = @clientId
      WHERE ${whereClause}
    `;
    if (sensorId) {
      sqlText += ' AND s.Id = @sensorId';
      reqSql.input('sensorId', sql.Int, sensorId);
    }
    sqlText += ' GROUP BY s.Id, s.Name, DATEPART(HOUR, m.MeasuredAt) ORDER BY s.Id, DATEPART(HOUR, m.MeasuredAt)';
    const result = await reqSql.query(sqlText);
    res.json({ data: result.recordset || [] });
  } catch (err) {
    console.error('[GET /api/admin/clients/:id/measurements]', err.message);
    res.status(500).json({ error: 'Erreur serveur', detail: err.message });
  }
});

// Export CSV mesures client (dateFrom, dateTo)
app.get('/api/admin/clients/:id/measurements/export', authMiddleware, adminOnlyMiddleware, async (req, res) => {
  const clientId = parseInt(req.params.id, 10);
  const { dateFrom, dateTo } = req.query;
  if (isNaN(clientId)) return res.status(400).json({ error: 'Id client invalide' });
  if (!dateFrom || !dateTo) return res.status(400).json({ error: 'Parametres dateFrom et dateTo requis (YYYY-MM-DD)' });
  try {
    const p = await getPool();
    const result = await p.request()
      .input('clientId', sql.Int, clientId)
      .input('dateFrom', sql.Date, dateFrom)
      .input('dateTo', sql.Date, dateTo)
      .query(`
        SELECT s.Name AS SensorName, m.MeasuredAt, m.PM25, m.PM10, m.CO2, m.Temperature, m.Humidity
        FROM dbo.Measurements m
        INNER JOIN dbo.Sensors s ON s.Id = m.SensorId AND s.ClientId = @clientId
        WHERE CAST(m.MeasuredAt AS DATE) >= @dateFrom AND CAST(m.MeasuredAt AS DATE) <= @dateTo
        ORDER BY m.MeasuredAt, s.Name
      `);
    const rows = result.recordset || [];
    const header = 'Capteur;DateHeure;PM2.5;PM10;CO2;Temperature;Humidite\n';
    const csv = header + rows.map(r => {
      const d = r.MeasuredAt != null ? new Date(r.MeasuredAt).toISOString().replace('T', ' ').slice(0, 19) : '';
      return [r.SensorName, d, r.PM25, r.PM10, r.CO2, r.Temperature, r.Humidity].join(';');
    }).join('\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename=mesures-' + clientId + '-' + dateFrom + '-' + dateTo + '.csv');
    res.send('\uFEFF' + csv);
  } catch (err) {
    console.error('[GET /api/admin/clients/:id/measurements/export]', err.message);
    res.status(500).json({ error: 'Erreur serveur', detail: err.message });
  }
});

// Liste des utilisateurs (admin)
app.get('/api/admin/users', authMiddleware, adminOnlyMiddleware, async (req, res) => {
  try {
    const p = await getPool();
    const result = await p.request().query(`
      SELECT u.Id, u.Email, u.FullName, u.Role, u.ClientId, c.Name AS ClientName
      FROM dbo.Users u
      LEFT JOIN dbo.Clients c ON c.Id = u.ClientId
      ORDER BY u.Role, u.Email
    `);
    res.json({ users: result.recordset || [] });
  } catch (err) {
    console.error('[GET /api/admin/users]', err.message);
    res.status(500).json({ error: 'Erreur serveur', detail: err.message });
  }
});

// Réinitialiser mot de passe d'un utilisateur (admin)
app.put('/api/admin/users/:id/password', authMiddleware, adminOnlyMiddleware, async (req, res) => {
  const userId = parseInt(req.params.id, 10);
  const { newPassword } = req.body || {};
  if (isNaN(userId)) return res.status(400).json({ error: 'Id utilisateur invalide' });
  if (!newPassword || String(newPassword).length < 8) {
    return res.status(400).json({ error: 'Le nouveau mot de passe doit faire au moins 8 caracteres' });
  }
  try {
    const p = await getPool();
    const newHash = hashPassword(newPassword);
    const result = await p.request()
      .input('id', sql.Int, userId)
      .input('newHash', sql.NVarChar(64), newHash)
      .query('UPDATE dbo.Users SET PasswordHash = @newHash WHERE Id = @id; SELECT @@ROWCOUNT AS n');
    if (result.recordset[0].n === 0) {
      return res.status(404).json({ error: 'Utilisateur introuvable' });
    }
    res.json({ success: true });
  } catch (err) {
    console.error('[PUT /api/admin/users/:id/password]', err.message);
    res.status(500).json({ error: 'Erreur serveur', detail: err.message });
  }
});

// --- Portail client (role client, donnees limitees au ClientId) ---
function clientOnlyMiddleware(req, res, next) {
  if (req.user.role !== 'client' || req.user.clientId == null) {
    return res.status(403).json({ error: 'Acces reserve aux clients' });
  }
  next();
}

// Infos client + capteurs du client
app.get('/api/client/dashboard', authMiddleware, clientOnlyMiddleware, async (req, res) => {
  try {
    const p = await getPool();
    const clientId = req.user.clientId;
    const sensors = await p.request()
      .input('clientId', sql.Int, clientId)
      .query('SELECT Id, Name, Location, SensorType, IsActive FROM dbo.Sensors WHERE ClientId = @clientId AND IsActive = 1');
    const client = await p.request()
      .input('clientId', sql.Int, clientId)
      .query('SELECT Id, Name, Address FROM dbo.Clients WHERE Id = @clientId');
    res.json({
      client: client.recordset[0] || null,
      sensors: sensors.recordset || []
    });
  } catch (err) {
    console.error('[GET /api/client/dashboard]', err.message);
    res.status(500).json({ error: 'Erreur serveur', detail: err.message });
  }
});

// Mesures par jour/heure pour graphiques (client). date = un jour (par heure); dateFrom+dateTo = plage (par jour)
app.get('/api/client/measurements', authMiddleware, clientOnlyMiddleware, async (req, res) => {
  const { date, dateFrom, dateTo, sensorId } = req.query;
  const range = dateFrom && dateTo;
  if (!date && !range) return res.status(400).json({ error: 'Parametre date ou dateFrom+dateTo requis (YYYY-MM-DD)' });
  try {
    const p = await getPool();
    const clientId = req.user.clientId;
    const reqSql = p.request().input('clientId', sql.Int, clientId);
    if (range) {
      reqSql.input('dateFrom', sql.Date, dateFrom).input('dateTo', sql.Date, dateTo);
      let sqlText = `
        SELECT CAST(m.MeasuredAt AS DATE) AS Day,
               AVG(CAST(m.PM25 AS FLOAT)) AS PM25, AVG(CAST(m.PM10 AS FLOAT)) AS PM10, AVG(m.CO2) AS CO2,
               AVG(CAST(m.Temperature AS FLOAT)) AS Temperature, AVG(CAST(m.Humidity AS FLOAT)) AS Humidity
        FROM dbo.Measurements m
        INNER JOIN dbo.Sensors s ON s.Id = m.SensorId AND s.ClientId = @clientId
        WHERE CAST(m.MeasuredAt AS DATE) >= @dateFrom AND CAST(m.MeasuredAt AS DATE) <= @dateTo
      `;
      if (sensorId) {
        sqlText += ' AND s.Id = @sensorId';
        reqSql.input('sensorId', sql.Int, sensorId);
      }
      sqlText += ' GROUP BY CAST(m.MeasuredAt AS DATE) ORDER BY CAST(m.MeasuredAt AS DATE)';
      const result = await reqSql.query(sqlText);
      return res.json({ data: result.recordset || [], byDay: true });
    }
    reqSql.input('date', sql.Date, date);
    let sqlText = `
      SELECT s.Id AS SensorId, s.Name AS SensorName, DATEPART(HOUR, m.MeasuredAt) AS Hour,
             AVG(CAST(m.PM25 AS FLOAT)) AS PM25, AVG(CAST(m.PM10 AS FLOAT)) AS PM10, AVG(m.CO2) AS CO2,
             AVG(CAST(m.Temperature AS FLOAT)) AS Temperature, AVG(CAST(m.Humidity AS FLOAT)) AS Humidity
      FROM dbo.Measurements m
      INNER JOIN dbo.Sensors s ON s.Id = m.SensorId AND s.ClientId = @clientId
      WHERE CAST(m.MeasuredAt AS DATE) = @date
    `;
    if (sensorId) {
      sqlText += ' AND s.Id = @sensorId';
      reqSql.input('sensorId', sql.Int, sensorId);
    }
    sqlText += ' GROUP BY s.Id, s.Name, DATEPART(HOUR, m.MeasuredAt) ORDER BY s.Id, DATEPART(HOUR, m.MeasuredAt)';
    const result = await reqSql.query(sqlText);
    res.json({ data: result.recordset || [] });
  } catch (err) {
    console.error('[GET /api/client/measurements]', err.message);
    res.status(500).json({ error: 'Erreur serveur', detail: err.message });
  }
});

// Servir le front (dossier web) en local pour tester : http://localhost:3000
const webDir = path.join(__dirname, '..', 'web');
app.use(express.static(webDir));

app.listen(PORT, '0.0.0.0', () => {
  console.log('[API] Ecoute sur 0.0.0.0:' + PORT);
  console.log('[API] Front : http://localhost:' + PORT + ' (index.html = page de connexion)');
});

const { verifierEtEnvoyerAlertes } = require("./alertes");
setInterval(() => verifierEtEnvoyerAlertes(getPool), 5 * 60 * 1000);
console.log("[ALERTE] Module alertes email demarre");
