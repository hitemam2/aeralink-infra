const nodemailer = require("nodemailer");
const SMTP_HOST = "172.16.50.80";
const SMTP_PORT = 587;
const SMTP_USER = "notifications@aeralink.com";
const SMTP_PASS = "P@ssw0rd";
const ALERT_FROM = "notifications@aeralink.com";
const ALERT_TO = "notifications@aeralink.com";
const SEUILS = {
  CO2: { max: 1000, unit: "ppm" },
  PM25: { max: 25, unit: "ug/m3" },
  PM10: { max: 50, unit: "ug/m3" },
  Temperature: { max: 30, unit: "C" },
  Humidity: { max: 70, min: 30, unit: "%" }
};
const ACTIONS = {
  CO2: "Aerer immediatement les locaux. Ouvrir les fenetres et activer la ventilation.",
  PM25: "Eviter les activites physiques intenses. Verifier les filtres de ventilation.",
  PM10: "Nettoyer les surfaces poussiereuses. Verifier les systemes de filtration.",
  Temperature: "Activer la climatisation ou ouvrir les fenetres pour rafraichir la piece.",
  Humidity: "Humidite anormale detectee. Verifier la ventilation et rechercher des sources."
};
const ICONS = { CO2: "💨", PM25: "🌫️", PM10: "🌫️", Temperature: "🌡️", Humidity: "💧" };
const transporter = nodemailer.createTransport({
  host: SMTP_HOST, port: SMTP_PORT, secure: false, requireTLS: true,
  auth: { user: SMTP_USER, pass: SMTP_PASS },
  tls: { rejectUnauthorized: false }
});
const alertesActives = new Map();
function buildMail(m, param, valeur, seuil) {
  const icon = ICONS[param] || "⚠️";
  const date = new Date(m.MeasuredAt).toLocaleString("fr-FR");
  const now = new Date().toLocaleString("fr-FR");
  return `<!DOCTYPE html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#0f1117;font-family:'Segoe UI',Arial,sans-serif">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#0f1117;padding:32px 0">
<tr><td align="center">
<table width="600" cellpadding="0" cellspacing="0" style="background:#1a1d27;border-radius:16px;overflow:hidden;box-shadow:0 8px 32px rgba(0,0,0,0.4)">

<!-- HEADER -->
<tr><td style="background:linear-gradient(135deg,#1e3a5f 0%,#0d2137 100%);padding:32px 40px;text-align:center">
<div style="font-size:11px;letter-spacing:3px;color:#38bdf8;text-transform:uppercase;margin-bottom:8px">Supervision Qualite de l Air</div>
<div style="font-size:28px;font-weight:700;color:#ffffff;letter-spacing:1px">◇ AIRSCAN</div>
<div style="margin-top:20px;display:inline-block;background:rgba(239,68,68,0.15);border:1px solid rgba(239,68,68,0.4);border-radius:100px;padding:8px 24px">
<span style="color:#ef4444;font-size:13px;font-weight:600;letter-spacing:1px">⚠ ALERTE ACTIVE — ${param}</span>
</div>
</td></tr>

<!-- SENSOR INFO -->
<tr><td style="padding:32px 40px 0">
<table width="100%" cellpadding="0" cellspacing="0">
<tr>
<td style="background:#252836;border-radius:12px;padding:20px;width:48%">
<div style="font-size:11px;color:#64748b;text-transform:uppercase;letter-spacing:1px;margin-bottom:6px">Client</div>
<div style="font-size:16px;font-weight:600;color:#e2e8f0">${m.ClientName}</div>
</td>
<td width="4%"></td>
<td style="background:#252836;border-radius:12px;padding:20px;width:48%">
<div style="font-size:11px;color:#64748b;text-transform:uppercase;letter-spacing:1px;margin-bottom:6px">Capteur</div>
<div style="font-size:16px;font-weight:600;color:#e2e8f0">${m.SensorName} <span style="color:#64748b;font-size:13px">#${m.SensorId}</span></div>
</td>
</tr>
</table>
</td></tr>

<!-- ALERT VALUE -->
<tr><td style="padding:24px 40px 0">
<div style="background:linear-gradient(135deg,rgba(239,68,68,0.1),rgba(239,68,68,0.05));border:1px solid rgba(239,68,68,0.3);border-radius:16px;padding:28px;text-align:center">
<div style="font-size:48px;margin-bottom:4px">${icon}</div>
<div style="font-size:13px;color:#94a3b8;text-transform:uppercase;letter-spacing:2px;margin-bottom:12px">${param} — Valeur mesurée</div>
<div style="font-size:56px;font-weight:800;color:#ef4444;line-height:1">${valeur}<span style="font-size:20px;color:#94a3b8;font-weight:400;margin-left:4px">${seuil.unit}</span></div>
<div style="margin-top:12px;font-size:13px;color:#64748b">Seuil : ${seuil.max ? "> " + seuil.max : "< " + seuil.min} ${seuil.unit}</div>
</div>
</td></tr>

<!-- ALL MEASURES -->
<tr><td style="padding:24px 40px 0">
<div style="font-size:11px;color:#64748b;text-transform:uppercase;letter-spacing:2px;margin-bottom:16px">Toutes les mesures</div>
<table width="100%" cellpadding="0" cellspacing="0">
<tr>
<td style="background:#252836;border-radius:12px;padding:16px;text-align:center;width:18%">
<div style="font-size:10px;color:#64748b;margin-bottom:6px">CO2</div>
<div style="font-size:20px;font-weight:700;color:${m.CO2 > 1000 ? "#ef4444" : "#34d399"}">${m.CO2 || "-"}</div>
<div style="font-size:10px;color:#475569;margin-top:2px">ppm</div>
</td>
<td width="2%"></td>
<td style="background:#252836;border-radius:12px;padding:16px;text-align:center;width:18%">
<div style="font-size:10px;color:#64748b;margin-bottom:6px">PM2.5</div>
<div style="font-size:20px;font-weight:700;color:${m.PM25 > 25 ? "#ef4444" : "#34d399"}">${m.PM25 || "-"}</div>
<div style="font-size:10px;color:#475569;margin-top:2px">ug/m3</div>
</td>
<td width="2%"></td>
<td style="background:#252836;border-radius:12px;padding:16px;text-align:center;width:18%">
<div style="font-size:10px;color:#64748b;margin-bottom:6px">PM10</div>
<div style="font-size:20px;font-weight:700;color:${m.PM10 > 50 ? "#ef4444" : "#34d399"}">${m.PM10 || "-"}</div>
<div style="font-size:10px;color:#475569;margin-top:2px">ug/m3</div>
</td>
<td width="2%"></td>
<td style="background:#252836;border-radius:12px;padding:16px;text-align:center;width:18%">
<div style="font-size:10px;color:#64748b;margin-bottom:6px">Temp.</div>
<div style="font-size:20px;font-weight:700;color:${m.Temperature > 30 ? "#ef4444" : "#34d399"}">${m.Temperature || "-"}</div>
<div style="font-size:10px;color:#475569;margin-top:2px">°C</div>
</td>
<td width="2%"></td>
<td style="background:#252836;border-radius:12px;padding:16px;text-align:center;width:18%">
<div style="font-size:10px;color:#64748b;margin-bottom:6px">Humidite</div>
<div style="font-size:20px;font-weight:700;color:${(m.Humidity > 70 || m.Humidity < 30) ? "#ef4444" : "#34d399"}">${m.Humidity || "-"}</div>
<div style="font-size:10px;color:#475569;margin-top:2px">%</div>
</td>
</tr>
</table>
</td></tr>

<!-- ACTION -->
<tr><td style="padding:24px 40px 0">
<div style="background:linear-gradient(135deg,rgba(251,191,36,0.08),rgba(251,191,36,0.03));border:1px solid rgba(251,191,36,0.25);border-radius:12px;padding:20px">
<div style="font-size:11px;color:#fbbf24;text-transform:uppercase;letter-spacing:2px;margin-bottom:10px">Action recommandee</div>
<div style="font-size:14px;color:#cbd5e1;line-height:1.6">${ACTIONS[param]}</div>
</div>
</td></tr>

<!-- DATE -->
<tr><td style="padding:24px 40px">
<div style="background:#252836;border-radius:10px;padding:14px 20px;display:flex">
<span style="font-size:12px;color:#64748b">Mesure effectuee le <strong style="color:#94a3b8">${date}</strong> — Alerte generee le <strong style="color:#94a3b8">${now}</strong></span>
</div>
</td></tr>

<!-- FOOTER -->
<tr><td style="background:#13161f;padding:20px 40px;text-align:center;border-top:1px solid #252836">
<div style="font-size:11px;color:#334155;letter-spacing:1px">AIRSCAN — Supervision qualite de l air</div>
<div style="font-size:10px;color:#1e293b;margin-top:4px">Ce message est genere automatiquement, merci de ne pas y repondre.</div>
</td></tr>

</table>
</td></tr>
</table>
</body></html>`;
}
async function verifierEtEnvoyerAlertes(getPool) {
  try {
    const p = await getPool();
    const result = await p.request().query("SELECT TOP 1 m.SensorId, s.Name AS SensorName, c.Name AS ClientName, m.CO2, m.PM25, m.PM10, m.Temperature, m.Humidity, m.MeasuredAt FROM dbo.Measurements m INNER JOIN dbo.Sensors s ON s.Id = m.SensorId INNER JOIN dbo.Clients c ON c.Id = s.ClientId ORDER BY m.MeasuredAt DESC");
    if (!result.recordset || result.recordset.length === 0) return;
    for (const m of result.recordset) {
      const checks = [
        { param: "CO2", valeur: m.CO2 },
        { param: "PM25", valeur: m.PM25 },
        { param: "PM10", valeur: m.PM10 },
        { param: "Temperature", valeur: m.Temperature },
        { param: "Humidity", valeur: m.Humidity }
      ];
      for (const { param, valeur } of checks) {
        if (valeur == null) continue;
        const seuil = SEUILS[param];
        const cle = m.SensorId + "_" + param;
        const enAlerte = (seuil.max && valeur > seuil.max) || (seuil.min && valeur < seuil.min);
        if (enAlerte && !alertesActives.has(cle)) {
          alertesActives.set(cle, true);
          const sujet = "ALERTE Qualite Air — " + param + " — " + m.SensorName + " (" + m.ClientName + ")";
          await transporter.sendMail({ from: ALERT_FROM, to: ALERT_TO, subject: sujet, html: buildMail(m, param, valeur, seuil) });
          console.log("[ALERTE] Email envoye pour " + param + " capteur " + m.SensorId);
        } else if (!enAlerte && alertesActives.has(cle)) {
          alertesActives.delete(cle);
          console.log("[ALERTE] Retour a la normale pour " + param + " capteur " + m.SensorId);
        }
      }
    }
  } catch (err) {
    console.error("[ALERTE] Erreur:", err.message);
  }
}
module.exports = { verifierEtEnvoyerAlertes };
