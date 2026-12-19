import "dotenv/config";
import bcrypt from "bcryptjs";
import cors from "cors";
import express from "express";
import jwt from "jsonwebtoken";
import { getPool } from "./db.js";
import { DISTRICTS, canonicalDistrict } from "./districts.js";
import { initDatabase } from "./initDb.js";
import { co2Kg } from "./portalData.js";
import { BENEFICIARY_COLUMNS, DASHBOARD_COLUMNS, devicePlan, districtOf, parseBeneficiaryWorkbook, parseDashboardWorkbook, sheetStamp } from "./beneficiary.js";
import { INVERTER_COLUMNS, generationTimes, parseGenerationWorkbook, parseInverterWorkbook } from "./dayData.js";
import { readWorkbook, workbook } from "./xlsx.js";
import { publicUser, requireAdmin, requireAuth, scopeParts } from "./middleware.js";

const app = express();
const port = Number(process.env.PORT) || 3001;
const pageSizeDefault = 12;
const allowedOrigins = (process.env.CORS_ORIGIN
  || "https://suncloudhost.com,https://www.suncloudhost.com")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

app.use(cors({
  origin(origin, callback) {
    if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
    if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return callback(null, true);
    return callback(null, false);
  },
}));
app.use(express.json({ limit: "80mb" }));

const wrap = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);

function whereSql(parts) {
  return parts.length ? parts.join(" AND ") : "1=1";
}

function likeTerm(value) {
  return `%${String(value).trim()}%`;
}

function durationLabel(openedAt, closedAt) {
  const start = new Date(openedAt).getTime();
  const end = closedAt ? new Date(closedAt).getTime() : Date.now();
  const minutes = Math.max(0, Math.round((end - start) / 60000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

function parseCsv(text) {
  const lines = String(text || "")
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .filter((line) => line.trim());
  if (lines.length < 2) return [];
  const headers = splitCsvLine(lines[0]).map((header) => header.trim().toLowerCase());
  return lines.slice(1).map((line, index) => {
    const columns = splitCsvLine(line);
    const row = { __line: index + 2 };
    headers.forEach((header, columnIndex) => {
      row[header] = (columns[columnIndex] || "").trim();
    });
    return row;
  });
}

function splitCsvLine(line) {
  const cells = [];
  let current = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (quoted) {
      if (character === '"' && line[index + 1] === '"') {
        current += '"';
        index += 1;
      } else if (character === '"') quoted = false;
      else current += character;
    } else if (character === '"') quoted = true;
    else if (character === ",") {
      cells.push(current);
      current = "";
    } else current += character;
  }
  cells.push(current);
  return cells;
}

const MAINTENANCE_REASONS = [
  "scheduled_maintenance",
  "inverter_replacement",
  "grid_shutdown",
  "site_issue",
  "weather",
  "other",
];

function validDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value || "")) ? String(value) : "";
}

function indiaNow(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const pick = (type) => Number(parts.find((part) => part.type === type)?.value);
  return { year: pick("year"), month: pick("month"), day: pick("day"), hour: pick("hour"), minute: pick("minute") };
}

function isoToday() {
  const now = indiaNow();
  return `${now.year}-${String(now.month).padStart(2, "0")}-${String(now.day).padStart(2, "0")}`;
}

function shiftDate(value, days) {
  const date = new Date(`${value}T00:00:00`);
  date.setDate(date.getDate() + days);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

async function findPlantForUser(pool, user, id) {
  const [rows] = await pool.query("SELECT * FROM plants WHERE id = ?", [id]);
  const plant = rows[0];
  if (!plant) return null;
  if (user.role === "district" && plant.district !== user.district) return null;
  return plant;
}

async function findDeviceForUser(pool, user, id) {
  const [rows] = await pool.query(
    `SELECT d.*, p.name AS plant_name, p.ucid, p.district, p.id AS plant_id, p.capacity_kw AS plant_capacity_kw, p.commissioned_on
     FROM devices d JOIN plants p ON p.id = d.plant_id
     WHERE d.id = ?`,
    [id],
  );
  const device = rows[0];
  if (!device) return null;
  if (user.role === "district" && device.district !== user.district) return null;
  return device;
}

function localMs(stamp) {
  const text = String(stamp).replace("T", " ").slice(0, 19);
  const [date, time = "00:00:00"] = text.split(" ");
  return new Date(`${date}T${time}+05:30`).getTime();
}

function hourOf(stamp) {
  const [hour, minute] = String(stamp).slice(11, 16).split(":").map(Number);
  return hour + (minute || 0) / 60;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function isGenerationHolder(device, ucid) {
  return device.device_code === `D${ucid}` && device.datalogger_sn === `DL${ucid}`;
}

function applyLivePower(rows) {
  for (const row of rows) {
    if (Number(row.on_maintenance)) {
      row.today_kwh = 0;
      row.live_kw = 0;
      row.active_kw = 0;
      row.dc_kw = 0;
      continue;
    }
    if (row.live_kw != null) row.active_kw = Number(row.live_kw);
  }
  return rows;
}

function outsideMaintenance(plantExpr, dateExpr) {
  return `NOT EXISTS (
    SELECT 1 FROM maintenance_logs m
    WHERE m.plant_id = ${plantExpr}
      AND ${dateExpr} BETWEEN m.from_date AND m.to_date
  )`;
}

function dayText(value) {
  if (!value) return "";
  return String(value).slice(0, 10);
}

function generationOpen(commissioned, date) {
  const start = dayText(commissioned);
  if (!start) return true;
  return dayText(date) > start;
}

function readingAfterCommission(dateExpr = "r.reading_date", column = "p.commissioned_on") {
  return `(${column} IS NULL OR ${dateExpr} > ${column})`;
}

function telemetryAfterCommission(timeExpr = "t.logged_at", column = "p.commissioned_on") {
  return `(${column} IS NULL OR ${timeExpr} >= DATE_ADD(${column}, INTERVAL 1 DAY))`;
}

async function plantCommissioned(pool, plantId) {
  const [rows] = await pool.query("SELECT commissioned_on FROM plants WHERE id = ?", [plantId]);
  return dayText(rows[0]?.commissioned_on);
}

async function maintenanceWindows(pool, plantId) {
  const [rows] = await pool.query(
    "SELECT from_date, to_date FROM maintenance_logs WHERE plant_id = ?",
    [plantId],
  );
  return rows.map((row) => ({
    from: String(row.from_date).slice(0, 10),
    to: String(row.to_date).slice(0, 10),
  }));
}

function dateCovered(windows, date) {
  const day = String(date).slice(0, 10);
  return windows.some((window) => day >= window.from && day <= window.to);
}

function plantIdList(plantIds) {
  return [...new Set(plantIds.map(Number))].filter((id) => id > 0);
}

async function generationSoFar(pool, plantIds) {
  const ids = plantIdList(plantIds);
  const result = new Map(ids.map((id) => [id, 0]));
  if (!ids.length) return result;
  const today = isoToday();
  const [covered] = await pool.query(
    `SELECT DISTINCT plant_id FROM maintenance_logs
     WHERE plant_id IN (${ids.map(() => "?").join(",")})
       AND ? BETWEEN from_date AND to_date`,
    [...ids, today],
  );
  const blocked = new Set(covered.map((row) => Number(row.plant_id)));
  const open = ids.filter((id) => !blocked.has(id));
  if (!open.length) return result;
  const [rows] = await pool.query(
    `SELECT d.plant_id, ROUND(COALESCE(SUM(t.energy_kwh), 0), 2) AS energy
     FROM telemetry t
     JOIN devices d ON d.id = t.device_id
     JOIN plants p ON p.id = d.plant_id
     JOIN (
       SELECT device_id, MAX(logged_at) AS logged_at
       FROM telemetry
       WHERE logged_at >= CURDATE() AND logged_at <= NOW()
       GROUP BY device_id
     ) latest ON latest.device_id = t.device_id AND latest.logged_at = t.logged_at
     WHERE d.plant_id IN (${open.map(() => "?").join(",")})
       AND (p.commissioned_on IS NULL OR CURDATE() > p.commissioned_on)
     GROUP BY d.plant_id`,
    open,
  );
  for (const row of rows) result.set(Number(row.plant_id), Number(row.energy));
  return result;
}

async function todayReadingsMap(pool, plantIds) {
  const ids = plantIdList(plantIds);
  const result = new Map(ids.map((id) => [id, 0]));
  if (!ids.length) return result;
  const [rows] = await pool.query(
    `SELECT r.plant_id, ROUND(COALESCE(SUM(r.energy_kwh), 0), 2) AS energy
     FROM readings r
     JOIN plants p ON p.id = r.plant_id
     WHERE r.plant_id IN (${ids.map(() => "?").join(",")})
       AND r.reading_date = CURDATE()
       AND r.hour <= HOUR(NOW())
       AND ${readingAfterCommission("r.reading_date")}
       AND ${outsideMaintenance("r.plant_id", "r.reading_date")}
     GROUP BY r.plant_id`,
    ids,
  );
  for (const row of rows) result.set(Number(row.plant_id), Number(row.energy));
  return result;
}

function hideMaintenance(plant) {
  delete plant.maintenance_state;
  delete plant.maintenance_note;
  delete plant.maintenance_from;
  delete plant.maintenance_until;
  return plant;
}

function quietGeneration(row) {
  const channels = Array.isArray(row.channels) ? row.channels : [];
  return {
    ...row,
    power_kw: 0,
    energy_kwh: 0,
    dc_kw: 0,
    r_a: 0,
    s_a: 0,
    t_a: 0,
    channels: channels.map((channel) => ({ ...channel, a: 0, power: 0, power_kw: 0, current_a: 0 })),
  };
}

function roundTo(value, digits) {
  return Number(Number(value || 0).toFixed(digits));
}

function reportStamp(date = new Date()) {
  const now = indiaNow(date);
  let hour = now.hour;
  const suffix = hour >= 12 ? "PM" : "AM";
  hour = hour % 12 || 12;
  const minute = String(now.minute).padStart(2, "0");
  return `${now.day} ${MONTHS[now.month - 1]} ${now.year} at ${hour}:${minute} ${suffix}`;
}

function prettyDate(iso) {
  const [year, month, day] = iso.split("-");
  return `${Number(day)} ${MONTHS[Number(month) - 1]} ${year}`;
}

function clock12(stamp) {
  const [hour, minute] = String(stamp).slice(11, 16).split(":").map(Number);
  const suffix = hour >= 12 ? "PM" : "AM";
  const shown = hour % 12 || 12;
  return `${String(shown).padStart(2, "0")}:${String(minute).padStart(2, "0")} ${suffix}`;
}

function productionWindow(points, field = "value", throughEnd = false) {
  const indexes = [];
  points.forEach((point, index) => {
    if (Number(point[field] || 0) > 0.05) indexes.push(index);
  });
  if (!indexes.length) return [];
  const end = throughEnd ? points.length - 1 : indexes[indexes.length - 1];
  return points.slice(indexes[0], end + 1);
}

function parseChannels(value) {
  if (Array.isArray(value)) return value;
  try {
    return JSON.parse(value || "[]");
  } catch {
    return [];
  }
}

function productionRows(rows, throughEnd = false) {
  const indexes = [];
  rows.forEach((row, index) => {
    if (Number(row.power_kw) > 0.05) indexes.push(index);
  });
  if (!indexes.length) return [];
  const end = throughEnd ? rows.length - 1 : indexes[indexes.length - 1];
  return rows.slice(indexes[0], end + 1);
}

function toDayRecord(row, index) {
  const channels = parseChannels(row.channels);
  const dcVoltage = channels.length
    ? channels.reduce((sum, channel) => sum + Number(channel.v || 0), 0) / channels.length
    : 0;
  const dcCurrent = channels.reduce((sum, channel) => sum + Number(channel.a || 0), 0);
  return {
    sno: index + 1,
    time: clock12(row.logged_at),
    dcV: roundTo(dcVoltage, 2),
    dcI: roundTo(dcCurrent, 2),
    dcW: Math.round(Number(row.dc_kw) * 1000),
    energyKwh: roundTo(row.energy_kwh, 2),
    acVr: roundTo(row.r_v, 2),
    acVy: roundTo(row.s_v, 2),
    acVb: roundTo(row.t_v, 2),
    acIr: roundTo(row.r_a, 2),
    acIy: roundTo(row.s_a, 2),
    acIb: roundTo(row.t_a, 2),
    freq: roundTo(row.frequency_hz, 2),
    acW: Math.round(Number(row.power_kw) * 1000),
    temp: roundTo(row.temp_c, 2),
  };
}

const DAY_COLUMNS = [
  "S.No", "Time", "DC V (Avg)", "DC I (Total)", "DC Power (W)", "Energy (kWh)",
  "AC V R (V)", "AC V Y (V)", "AC V B (V)", "AC I R (A)", "AC I Y (A)", "AC I B (A)",
  "Freq (Hz)", "AC Pow (W)", "INV Temp",
];

function buildDayReport(device, date, rows) {
  const records = productionRows(rows, date === isoToday()).map(toDayRecord);
  const [year, month, day] = date.split("-");
  const capacity = Number(device.plant_capacity_kw || device.capacity_kw || 0).toFixed(2);
  const filename = `${device.ucid}_${Number(day)}${MONTHS[Number(month) - 1]}${year}_DayData.xlsx`;
  return {
    deviceId: device.id,
    deviceCode: device.device_code,
    title: `${device.plant_name} — Day Data Report`,
    subtitle: `Date: ${prettyDate(date)}  |  UCID: ${device.ucid}  |  District: ${device.district}  |  Capacity: ${capacity} kW  |  Generated: ${reportStamp()}`,
    filename,
    columns: DAY_COLUMNS,
    rows: records,
  };
}

function dayWorkbook(report) {
  const sheet = [
    [report.title],
    [report.subtitle],
    report.columns,
    ...report.rows.map((row) => [
      row.sno, row.time, row.dcV, row.dcI, row.dcW, row.energyKwh,
      row.acVr, row.acVy, row.acVb, row.acIr, row.acIy, row.acIb,
      row.freq, row.acW, row.temp,
    ]),
  ];
  return workbook(sheet);
}

async function loadDayTelemetry(pool, deviceId, date) {
  const [devices] = await pool.query(
    `SELECT d.plant_id, p.commissioned_on
     FROM devices d JOIN plants p ON p.id = d.plant_id
     WHERE d.id = ?`,
    [deviceId],
  );
  if (!devices[0] || !generationOpen(devices[0].commissioned_on, date)) return [];
  const [rows] = await pool.query(
    `SELECT logged_at, power_kw, energy_kwh, dc_kw, r_v, s_v, t_v, r_a, s_a, t_a,
            frequency_hz, temp_c, channels
     FROM telemetry
     WHERE device_id = ? AND logged_at >= ? AND logged_at < DATE_ADD(?, INTERVAL 1 DAY)
       AND logged_at <= NOW()
     ORDER BY logged_at`,
    [deviceId, `${date} 00:00:00`, date],
  );
  const windows = await maintenanceWindows(pool, devices[0].plant_id);
  if (!dateCovered(windows, date)) return rows;
  return rows.map((row) => quietGeneration({
    ...row,
    channels: typeof row.channels === "string" ? JSON.parse(row.channels || "[]") : (row.channels || []),
  }));
}

async function plantSeries(pool, plantId, range, date) {
  const commissioned = await plantCommissioned(pool, plantId);
  const open = outsideMaintenance("?", "reading_date");
  const after = "(? IS NULL OR reading_date > ?)";
  const afterParams = [commissioned || null, commissioned || null];
  if (range === "day") {
    if (!generationOpen(commissioned, date)) return [];
    const windows = await maintenanceWindows(pool, plantId);
    if (dateCovered(windows, date)) return [];
    const [rows] = await pool.query(
      `SELECT t.logged_at AS stamp, ROUND(SUM(t.power_kw), 2) AS value
       FROM telemetry t
       JOIN devices d ON d.id = t.device_id
       WHERE d.plant_id = ? AND t.logged_at >= ? AND t.logged_at < DATE_ADD(?, INTERVAL 1 DAY)
         AND t.logged_at <= NOW()
       GROUP BY t.logged_at
       ORDER BY t.logged_at`,
      [plantId, `${date} 00:00:00`, date],
    );
    if (rows.length) {
      return productionWindow(rows.map((row) => ({
        label: String(row.stamp).slice(11, 16),
        x: hourOf(row.stamp),
        value: Number(row.value),
      })), "value", date === isoToday());
    }
    const [hourly] = await pool.query(
      `SELECT hour, power_kw FROM readings
       WHERE plant_id = ? AND reading_date = ?
         AND (? < CURDATE() OR hour <= HOUR(NOW()))
       ORDER BY hour`,
      [plantId, date, date],
    );
    return hourly.map((row) => ({
      label: `${String(row.hour).padStart(2, "0")}:00`,
      x: Number(row.hour),
      value: Number(row.power_kw),
    }));
  }
  if (range === "month") {
    const start = `${date.slice(0, 7)}-01`;
    const [rows] = await pool.query(
      `SELECT DAY(reading_date) AS day, ROUND(SUM(energy_kwh), 2) AS value
       FROM readings
       WHERE plant_id = ? AND reading_date >= ? AND reading_date < DATE_ADD(?, INTERVAL 1 MONTH)
         AND (reading_date < CURDATE() OR (reading_date = CURDATE() AND hour <= HOUR(NOW())))
         AND ${after}
         AND ${open}
       GROUP BY reading_date ORDER BY reading_date`,
      [plantId, start, start, ...afterParams, plantId],
    );
    const found = new Map(rows.map((row) => [Number(row.day), Number(row.value)]));
    if (date.slice(0, 7) === isoToday().slice(0, 7)) {
      const soFar = await generationSoFar(pool, [plantId]);
      found.set(Number(isoToday().slice(8, 10)), soFar.get(Number(plantId)) || 0);
    }
    const daysInMonth = new Date(Number(date.slice(0, 4)), Number(date.slice(5, 7)), 0).getDate();
    const today = isoToday();
    const days = date.slice(0, 7) === today.slice(0, 7) ? Number(today.slice(8, 10)) : daysInMonth;
    return Array.from({ length: days }, (_, index) => ({
      label: String(index + 1),
      key: String(index + 1).padStart(2, "0"),
      value: found.get(index + 1) || 0,
    }));
  }
  if (range === "year") {
    const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const [rows] = await pool.query(
      `SELECT MONTH(reading_date) AS month, ROUND(SUM(energy_kwh), 2) AS value
       FROM readings WHERE plant_id = ? AND YEAR(reading_date) = ?
         AND (reading_date < CURDATE() OR (reading_date = CURDATE() AND hour <= HOUR(NOW())))
         AND ${after}
         AND ${outsideMaintenance("?", "reading_date")}
       GROUP BY MONTH(reading_date) ORDER BY month`,
      [plantId, Number(date.slice(0, 4)), ...afterParams, plantId],
    );
    const found = new Map(rows.map((row) => [Number(row.month), Number(row.value)]));
    const now = indiaNow();
    if (Number(date.slice(0, 4)) === now.year) {
      const soFar = await generationSoFar(pool, [plantId]);
      const included = await todayReadingsMap(pool, [plantId]);
      found.set(now.month, roundTo((found.get(now.month) || 0) + (soFar.get(Number(plantId)) || 0) - (included.get(Number(plantId)) || 0), 2));
    }
    const limit = Number(date.slice(0, 4)) === now.year ? now.month : 12;
    return names.slice(0, limit).map((label, index) => ({
      label,
      key: String(index + 1).padStart(2, "0"),
      value: found.get(index + 1) || 0,
    }));
  }
  const [rows] = await pool.query(
    `SELECT YEAR(reading_date) AS year, ROUND(SUM(energy_kwh), 2) AS value
     FROM readings WHERE plant_id = ?
       AND (reading_date < CURDATE() OR (reading_date = CURDATE() AND hour <= HOUR(NOW())))
       AND ${after}
       AND ${outsideMaintenance("?", "reading_date")}
     GROUP BY YEAR(reading_date) ORDER BY year`,
    [plantId, ...afterParams, plantId],
  );
  const soFar = await generationSoFar(pool, [plantId]);
  const included = await todayReadingsMap(pool, [plantId]);
  const delta = roundTo((soFar.get(Number(plantId)) || 0) - (included.get(Number(plantId)) || 0), 2);
  return rows.map((row) => ({
    label: String(row.year),
    key: String(row.year),
    value: roundTo(Number(row.value) + (Number(row.year) === indiaNow().year ? delta : 0), 2),
  }));
}

async function plantDaywise(pool, plantId, from, to) {
  const commissioned = await plantCommissioned(pool, plantId);
  const [rows] = await pool.query(
    `SELECT reading_date AS date,
            ROUND(SUM(energy_kwh), 2) AS energyKwh,
            SUM(power_kw > 0.05) AS sunHours
     FROM readings WHERE plant_id = ?
       AND (reading_date < CURDATE() OR (reading_date = CURDATE() AND hour <= HOUR(NOW())))
     GROUP BY reading_date ORDER BY reading_date`,
    [plantId],
  );
  const windows = await maintenanceWindows(pool, plantId);
  const soFar = await generationSoFar(pool, [plantId]);
  let running = 0;
  const all = rows.filter((row) => generationOpen(commissioned, row.date)).map((row) => {
    const covered = dateCovered(windows, row.date);
    const day = covered
      ? 0
      : String(row.date).slice(0, 10) === isoToday()
        ? (soFar.get(Number(plantId)) || 0)
        : Number(row.energyKwh);
    running += day;
    return {
      date: String(row.date).slice(0, 10),
      energyKwh: day,
      sunHours: covered ? 0 : Number(row.sunHours),
      totalKwh: Number(running.toFixed(2)),
      dayCo2: co2Kg(day),
      totalCo2: co2Kg(running),
    };
  });
  const filtered = all.filter((row) => (!from || row.date >= from) && (!to || row.date <= to));
  const totalKwh = filtered.reduce((sum, row) => sum + row.energyKwh, 0);
  const peak = filtered.reduce((best, row) => (row.energyKwh > best ? row.energyKwh : best), 0);
  return {
    rows: [...filtered].reverse(),
    summary: {
      totalKwh: Number(totalKwh.toFixed(2)),
      avgKwh: filtered.length ? Number((totalKwh / filtered.length).toFixed(2)) : 0,
      peakKwh: Number(peak.toFixed(2)),
      days: filtered.length,
      co2Kg: co2Kg(totalKwh),
    },
  };
}

app.get("/api/health", (_req, res) => {
  res.json({ ok: true });
});

app.post("/api/auth/login", wrap(async (req, res) => {
  const username = String(req.body?.username || "").trim();
  const password = String(req.body?.password || "");
  if (!username || !password) {
    return res.status(400).json({ message: "Username and password are required" });
  }

  const pool = await getPool();
  const [rows] = await pool.query("SELECT * FROM users WHERE username = ?", [username]);
  const user = rows[0];
  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    return res.status(401).json({ message: "Invalid username or password" });
  }

  const token = jwt.sign(
    { id: user.id },
    process.env.JWT_SECRET || "breda-rms-dev-secret",
    { expiresIn: "12h" },
  );
  res.json({ token, user: publicUser(user) });
}));

app.get("/api/auth/me", requireAuth, (req, res) => {
  res.json({ user: req.user });
});

app.get("/api/meta", requireAuth, (req, res) => {
  res.json({
    districts: req.user.role === "district" ? [req.user.district] : DISTRICTS,
    user: req.user,
  });
});

app.get("/api/plants/summary", requireAuth, wrap(async (req, res) => {
  const pool = await getPool();
  const { parts, params } = scopeParts(req.user, req.query.district);
  const where = whereSql(parts);
  const [totals] = await pool.query(
    `SELECT COUNT(*) AS total,
            SUM(p.status = 'online') AS online,
            SUM(p.status = 'offline') AS offline,
            ROUND(COALESCE(SUM(p.capacity_kw), 0), 1) AS capacityKw
     FROM plants p WHERE ${where}`,
    params,
  );
  const [alertRows] = await pool.query(
    `SELECT COUNT(*) AS activeAlerts
     FROM alerts a JOIN plants p ON p.id = a.plant_id
     WHERE a.status = 'open' AND ${where}`,
    params,
  );
  const [clearRows] = await pool.query(
    `SELECT COUNT(*) AS noAlerts FROM plants p
     WHERE ${where}
       AND NOT EXISTS (
         SELECT 1 FROM alerts a WHERE a.plant_id = p.id AND a.status = 'open'
       )`,
    params,
  );
  const row = totals[0];
  res.json({
    total: Number(row.total || 0),
    online: Number(row.online || 0),
    offline: Number(row.offline || 0),
    capacityKw: Number(row.capacityKw || 0),
    activeAlerts: Number(alertRows[0].activeAlerts || 0),
    noAlerts: Number(clearRows[0].noAlerts || 0),
  });
}));

app.get("/api/plants/options", requireAuth, wrap(async (req, res) => {
  const pool = await getPool();
  const { parts, params } = scopeParts(req.user, req.query.district);
  const [rows] = await pool.query(
    `SELECT id, name, ucid, district FROM plants p WHERE ${whereSql(parts)} ORDER BY name`,
    params,
  );
  res.json({ plants: rows });
}));

app.get("/api/plants", requireAuth, wrap(async (req, res) => {
  const pool = await getPool();
  const page = Math.max(1, Number(req.query.page) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize) || pageSizeDefault));
  const { parts, params } = scopeParts(req.user, req.query.district);
  if (req.query.status === "online" || req.query.status === "offline") {
    parts.push("p.status = ?");
    params.push(req.query.status);
  } else if (req.query.status === "alerts") {
    parts.push("EXISTS (SELECT 1 FROM alerts a WHERE a.plant_id = p.id AND a.status = 'open')");
  } else if (req.query.status === "no-alerts") {
    parts.push("NOT EXISTS (SELECT 1 FROM alerts a WHERE a.plant_id = p.id AND a.status = 'open')");
  }
  if (req.query.q) {
    parts.push("(p.name LIKE ? OR p.ucid LIKE ?)");
    params.push(likeTerm(req.query.q), likeTerm(req.query.q));
  }
  const where = whereSql(parts);
  const [countRows] = await pool.query(`SELECT COUNT(*) AS total FROM plants p WHERE ${where}`, params);
  const total = Number(countRows[0].total || 0);
  const [plants] = await pool.query(
    `SELECT p.*,
            (SELECT COUNT(*) FROM alerts a WHERE a.plant_id = p.id AND a.status = 'open') AS open_alerts,
            CASE
              WHEN EXISTS (
                SELECT 1 FROM maintenance_logs m
                WHERE m.plant_id = p.id AND CURDATE() BETWEEN m.from_date AND m.to_date
              ) THEN 0
              WHEN (p.commissioned_on IS NULL OR CURDATE() > p.commissioned_on) AND (
                SELECT COUNT(*) FROM telemetry t
                JOIN devices d ON d.id = t.device_id
                WHERE d.plant_id = p.id AND t.logged_at >= CURDATE() AND t.logged_at <= NOW()
              ) > 0 THEN (
                SELECT ROUND(COALESCE(SUM(t.energy_kwh), 0), 2)
                FROM telemetry t
                JOIN devices d ON d.id = t.device_id
                JOIN (
                  SELECT device_id, MAX(logged_at) AS logged_at
                  FROM telemetry
                  WHERE logged_at >= CURDATE() AND logged_at <= NOW()
                  GROUP BY device_id
                ) latest ON latest.device_id = t.device_id AND latest.logged_at = t.logged_at
                WHERE d.plant_id = p.id
              )
              WHEN p.commissioned_on IS NULL OR CURDATE() > p.commissioned_on THEN COALESCE(p.sheet_today_kwh, 0)
              ELSE 0
            END AS today_kwh,
            (SELECT COUNT(*) FROM readings r WHERE r.plant_id = p.id AND r.reading_date = CURDATE() AND r.hour <= HOUR(NOW()) AND r.power_kw > 0.05
               AND (p.commissioned_on IS NULL OR r.reading_date > p.commissioned_on)
               AND ${outsideMaintenance("p.id", "r.reading_date")}) AS sun_hours,
            (SELECT COUNT(*) FROM devices d
             WHERE d.plant_id = p.id
               AND NOT (d.device_code = CONCAT('D', p.ucid) AND d.datalogger_sn = CONCAT('DL', p.ucid))
            ) AS inverter_count
     FROM plants p
     WHERE ${where}
     ORDER BY p.name
     LIMIT ? OFFSET ?`,
    [...params, pageSize, (page - 1) * pageSize],
  );
  for (const row of plants) {
    row.sheet_updated = sheetStamp(row.sheet_updated);
    if (req.user.role !== "admin") hideMaintenance(row);
  }
  res.json({
    plants,
    page,
    pageSize,
    total,
    pages: Math.max(1, Math.ceil(total / pageSize)),
  });
}));

app.get("/api/plants/:id", requireAuth, wrap(async (req, res) => {
  const pool = await getPool();
  const plant = await findPlantForUser(pool, req.user, req.params.id);
  if (!plant) return res.status(404).json({ message: "Plant not found" });

  const date = validDate(req.query.date) || isoToday();
  const range = ["day", "month", "year", "lifetime"].includes(req.query.range) ? req.query.range : "day";
  const from = validDate(req.query.from) || shiftDate(date, -29);
  const to = validDate(req.query.to) || date;

  const [devices] = await pool.query(
    `SELECT d.*,
            (SELECT COUNT(*) FROM alerts a WHERE a.device_id = d.id AND a.status = 'open') AS open_alerts,
            (SELECT t.energy_kwh FROM telemetry t
             WHERE t.device_id = d.id AND t.logged_at >= CURDATE() AND t.logged_at <= NOW()
               AND (p.commissioned_on IS NULL OR t.logged_at >= DATE_ADD(p.commissioned_on, INTERVAL 1 DAY))
             ORDER BY t.logged_at DESC LIMIT 1) AS today_kwh,
            (SELECT t.power_kw FROM telemetry t
             WHERE t.device_id = d.id AND t.logged_at <= NOW()
               AND (p.commissioned_on IS NULL OR t.logged_at >= DATE_ADD(p.commissioned_on, INTERVAL 1 DAY))
             ORDER BY t.logged_at DESC LIMIT 1) AS live_kw
     FROM devices d JOIN plants p ON p.id = d.plant_id
     WHERE d.plant_id = ? ORDER BY d.device_code`,
    [plant.id],
  );
  applyLivePower(devices);
  const [alerts] = await pool.query(
    `SELECT a.*, d.device_code, (SELECT COUNT(*) FROM alerts x WHERE x.plant_id = a.plant_id) AS plant_alert_count
     FROM alerts a LEFT JOIN devices d ON d.id = a.device_id
     WHERE a.plant_id = ? ORDER BY a.opened_at DESC LIMIT 12`,
    [plant.id],
  );
  const [alertCountRows] = await pool.query(
    "SELECT COUNT(*) AS total FROM alerts WHERE plant_id = ?",
    [plant.id],
  );
  const [totals] = await pool.query(
    `SELECT ROUND(COALESCE(SUM(energy_kwh), 0), 2) AS totalKwh,
            ROUND(COALESCE(SUM(CASE WHEN YEAR(reading_date) = YEAR(?) THEN energy_kwh ELSE 0 END), 0), 2) AS yearKwh,
            ROUND(COALESCE(SUM(CASE WHEN DATE_FORMAT(reading_date, '%Y-%m') = DATE_FORMAT(?, '%Y-%m') THEN energy_kwh ELSE 0 END), 0), 2) AS monthKwh,
            ROUND(COALESCE(SUM(CASE WHEN reading_date = ? THEN energy_kwh ELSE 0 END), 0), 2) AS dayKwh
     FROM readings WHERE plant_id = ?
       AND (reading_date < CURDATE() OR (reading_date = CURDATE() AND hour <= HOUR(NOW())))
       AND (? IS NULL OR reading_date > ?)
       AND ${outsideMaintenance("?", "reading_date")}`,
    [date, date, date, plant.id, dayText(plant.commissioned_on) || null, dayText(plant.commissioned_on) || null, plant.id],
  );
  const [live] = await pool.query(
    `SELECT ROUND(SUM(t.power_kw), 2) AS power_kw
     FROM telemetry t
     JOIN devices d ON d.id = t.device_id
     WHERE d.plant_id = ?
       AND t.logged_at = (
         SELECT MAX(t2.logged_at)
         FROM telemetry t2
         JOIN devices d2 ON d2.id = t2.device_id
         WHERE d2.plant_id = ?
           AND t2.logged_at >= ? AND t2.logged_at < DATE_ADD(?, INTERVAL 1 DAY)
           AND t2.logged_at <= NOW()
       )`,
    [plant.id, plant.id, `${date} 00:00:00`, date],
  );
  const [maintenanceLogs] = await pool.query(
    `SELECT m.*, u.full_name AS logged_by_name
     FROM maintenance_logs m
     LEFT JOIN users u ON u.id = m.logged_by
     WHERE m.plant_id = ?
     ORDER BY m.created_at DESC`,
    [plant.id],
  );
  const energy = totals[0];
  const dayOpen = generationOpen(plant.commissioned_on, date);
  const soFar = await generationSoFar(pool, [plant.id]);
  const includedToday = await todayReadingsMap(pool, [plant.id]);
  const todayDelta = roundTo((soFar.get(Number(plant.id)) || 0) - (includedToday.get(Number(plant.id)) || 0), 2);
  energy.totalKwh = roundTo(Number(energy.totalKwh) + todayDelta, 2);
  if (date.slice(0, 4) === isoToday().slice(0, 4)) energy.yearKwh = roundTo(Number(energy.yearKwh) + todayDelta, 2);
  if (date.slice(0, 7) === isoToday().slice(0, 7)) energy.monthKwh = roundTo(Number(energy.monthKwh) + todayDelta, 2);
  const windows = await maintenanceWindows(pool, plant.id);
  const maintained = dateCovered(windows, date);
  const todayOff = dateCovered(windows, isoToday());
  if (!dayOpen) {
    energy.dayKwh = 0;
    for (const device of devices) {
      device.today_kwh = 0;
      device.active_kw = 0;
      device.live_kw = 0;
    }
  } else if (date !== isoToday()) {
    if (maintained) {
      for (const device of devices) {
        device.today_kwh = 0;
        device.active_kw = 0;
        device.live_kw = 0;
        device.comm_label = "Standby";
      }
    } else {
      const [lastRows] = await pool.query(
        `SELECT t.device_id, t.energy_kwh, t.power_kw
         FROM telemetry t
         JOIN (
           SELECT device_id, MAX(logged_at) AS logged_at
           FROM telemetry
           WHERE device_id IN (SELECT id FROM devices WHERE plant_id = ?)
             AND logged_at >= ? AND logged_at < DATE_ADD(?, INTERVAL 1 DAY)
             AND logged_at <= NOW()
           GROUP BY device_id
         ) latest ON latest.device_id = t.device_id AND latest.logged_at = t.logged_at`,
        [plant.id, `${date} 00:00:00`, date],
      );
      const byDevice = new Map(lastRows.map((row) => [Number(row.device_id), row]));
      for (const device of devices) {
        const row = byDevice.get(Number(device.id));
        device.today_kwh = row ? Number(row.energy_kwh) : 0;
        device.active_kw = row ? Number(row.power_kw) : 0;
        device.live_kw = device.active_kw;
      }
    }
  } else if (todayOff) {
    for (const device of devices) {
      device.today_kwh = 0;
      device.active_kw = 0;
      device.live_kw = 0;
      device.comm_label = "Standby";
    }
  }
  if (maintained || !dayOpen) {
    energy.dayKwh = 0;
  } else if (date === isoToday()) {
    const throughNow = devices
      .filter((device) => device.today_kwh != null)
      .reduce((sum, device) => sum + Number(device.today_kwh), 0);
    if (devices.some((device) => device.today_kwh != null)) energy.dayKwh = roundTo(throughNow, 2);
  } else {
    const [generated] = await pool.query(
      `SELECT COUNT(*) AS samples, ROUND(COALESCE(SUM(t.energy_kwh), 0), 2) AS energy
       FROM telemetry t
       JOIN (
         SELECT device_id, MAX(logged_at) AS logged_at
         FROM telemetry
         WHERE device_id IN (SELECT id FROM devices WHERE plant_id = ?)
           AND logged_at >= ? AND logged_at < DATE_ADD(?, INTERVAL 1 DAY)
         GROUP BY device_id
       ) latest ON latest.device_id = t.device_id AND latest.logged_at = t.logged_at`,
      [plant.id, `${date} 00:00:00`, date],
    );
    if (Number(generated[0]?.samples) > 0) energy.dayKwh = Number(generated[0].energy);
  }
  const generation = await plantDaywise(pool, plant.id, from, to);
  const [yearRows] = await pool.query(
    `SELECT DISTINCT YEAR(reading_date) AS year FROM readings
     WHERE plant_id = ? AND (? IS NULL OR reading_date > ?)
     ORDER BY year DESC`,
    [plant.id, dayText(plant.commissioned_on) || null, dayText(plant.commissioned_on) || null],
  );
  const [latestRows] = await pool.query(
    `SELECT MAX(reading_date) AS latest FROM readings
     WHERE plant_id = ?
       AND (reading_date < CURDATE() OR (reading_date = CURDATE() AND hour <= HOUR(NOW())))
       AND (? IS NULL OR reading_date > ?)`,
    [plant.id, dayText(plant.commissioned_on) || null, dayText(plant.commissioned_on) || null],
  );
  if (req.user.role !== "admin") hideMaintenance(plant);
  const inverters = devices.filter((device) => !isGenerationHolder(device, plant.ucid));
  const curveDevices = inverters.length
    ? inverters
    : devices.filter((device) => isGenerationHolder(device, plant.ucid)).slice(0, 1);
  plant.inverter_count = inverters.length;
  res.json({
    plant,
    date,
    range,
    devices: inverters,
    alerts: alerts.map((alert) => ({
      ...alert,
      duration: durationLabel(alert.opened_at, alert.closed_at),
    })),
    alertTotal: Number(alertCountRows[0].total || 0),
    ...(req.user.role === "admin" ? { maintenanceLogs, onMaintenance: maintained } : {}),
    kpis: {
      totalKwh: Number(energy.totalKwh),
      totalMwh: Number((Number(energy.totalKwh) / 1000).toFixed(2)),
      yearKwh: Number(energy.yearKwh),
      yearMwh: Number((Number(energy.yearKwh) / 1000).toFixed(2)),
      monthKwh: Number(energy.monthKwh),
      dayKwh: Number(energy.dayKwh),
      activeKw: !dayOpen || maintained ? 0 : (live[0]?.power_kw != null
        ? Number(live[0].power_kw)
        : (date === isoToday()
          ? devices.reduce((sum, device) => sum + Number(device.active_kw || 0), 0)
          : 0)),
      co2Kg: co2Kg(energy.totalKwh),
      year: Number(date.slice(0, 4)),
      month: date.slice(0, 7),
    },
    series: await plantSeries(pool, plant.id, range, date),
    dayReports: range === "day"
      ? await Promise.all(curveDevices.map(async (device) => buildDayReport({
        ...device,
        plant_name: plant.name,
        ucid: plant.ucid,
        district: plant.district,
        plant_capacity_kw: plant.capacity_kw,
      }, date, await loadDayTelemetry(pool, device.id, date))))
      : [],
    years: yearRows.map((row) => Number(row.year)),
    latestDate: latestRows[0]?.latest ? String(latestRows[0].latest).slice(0, 10) : null,
    daywise: generation.rows,
    generation: generation.summary,
  });
}));

app.post("/api/plants/:id/maintenance", requireAuth, requireAdmin, wrap(async (req, res) => {
  const state = req.body?.state;
  if (!["none", "scheduled", "active"].includes(state)) {
    return res.status(400).json({ message: "Choose a maintenance state" });
  }
  const pool = await getPool();
  const plant = await findPlantForUser(pool, req.user, req.params.id);
  if (!plant) return res.status(404).json({ message: "Plant not found" });

  const note = String(req.body?.note || "").trim() || null;
  const from = validDate(req.body?.from);
  const until = validDate(req.body?.until) || from;
  const reason = MAINTENANCE_REASONS.includes(req.body?.reason) ? req.body.reason : "scheduled_maintenance";
  if (state !== "none") {
    if (!from || !until || until < from) {
      return res.status(400).json({ message: "A valid from and to date are required" });
    }
    await pool.query(
      `INSERT INTO maintenance_logs (plant_id, from_date, to_date, reason, note, logged_by)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [plant.id, from, until, reason, note, req.user.id],
    );
  }

  await pool.query(
    `UPDATE plants
     SET maintenance_state = ?, maintenance_note = ?, maintenance_from = ?, maintenance_until = ?
     WHERE id = ?`,
    [
      state,
      state === "none" ? null : note,
      state === "none" ? null : from,
      state === "none" ? null : until,
      plant.id,
    ],
  );
  res.json({ ok: true });
}));

app.delete("/api/plants/:id/maintenance/:logId", requireAuth, requireAdmin, wrap(async (req, res) => {
  const pool = await getPool();
  const plant = await findPlantForUser(pool, req.user, req.params.id);
  if (!plant) return res.status(404).json({ message: "Plant not found" });
  const [result] = await pool.query(
    "DELETE FROM maintenance_logs WHERE id = ? AND plant_id = ?",
    [req.params.logId, plant.id],
  );
  if (!result.affectedRows) return res.status(404).json({ message: "Maintenance window not found" });
  const [latest] = await pool.query(
    `SELECT from_date, to_date, note FROM maintenance_logs
     WHERE plant_id = ? ORDER BY to_date DESC, id DESC LIMIT 1`,
    [plant.id],
  );
  const current = latest[0];
  await pool.query(
    `UPDATE plants
     SET maintenance_state = ?, maintenance_note = ?, maintenance_from = ?, maintenance_until = ?
     WHERE id = ?`,
    [
      current ? "active" : "none",
      current?.note || null,
      current ? String(current.from_date).slice(0, 10) : null,
      current ? String(current.to_date).slice(0, 10) : null,
      plant.id,
    ],
  );
  res.json({ ok: true });
}));

app.get("/api/devices/summary", requireAuth, wrap(async (req, res) => {
  const pool = await getPool();
  const { parts, params } = scopeParts(req.user, req.query.district);
  const where = whereSql(parts);
  const listed = `${where} AND NOT (d.device_code = CONCAT('D', p.ucid) AND d.datalogger_sn = CONCAT('DL', p.ucid))`;
  const [totals] = await pool.query(
    `SELECT COUNT(*) AS total,
            SUM(d.status = 'online') AS online,
            SUM(d.status = 'offline') AS offline
     FROM devices d JOIN plants p ON p.id = d.plant_id
     WHERE ${listed}`,
    params,
  );
  const [alertRows] = await pool.query(
    `SELECT COUNT(*) AS activeAlerts
     FROM alerts a JOIN plants p ON p.id = a.plant_id
     WHERE a.status = 'open' AND a.device_id IS NOT NULL AND ${where}`,
    params,
  );
  const [clearRows] = await pool.query(
    `SELECT COUNT(*) AS noAlerts FROM devices d JOIN plants p ON p.id = d.plant_id
     WHERE ${listed}
       AND NOT EXISTS (
         SELECT 1 FROM alerts a WHERE a.device_id = d.id AND a.status = 'open'
       )`,
    params,
  );
  res.json({
    total: Number(totals[0].total || 0),
    online: Number(totals[0].online || 0),
    offline: Number(totals[0].offline || 0),
    activeAlerts: Number(alertRows[0].activeAlerts || 0),
    noAlerts: Number(clearRows[0].noAlerts || 0),
  });
}));

app.get("/api/devices", requireAuth, wrap(async (req, res) => {
  const pool = await getPool();
  const page = Math.max(1, Number(req.query.page) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize) || pageSizeDefault));
  const { parts, params } = scopeParts(req.user, req.query.district);
  if (req.query.status === "online" || req.query.status === "offline") {
    parts.push("d.status = ?");
    params.push(req.query.status);
  } else if (req.query.status === "alerts") {
    parts.push("EXISTS (SELECT 1 FROM alerts a WHERE a.device_id = d.id AND a.status = 'open')");
  } else if (req.query.status === "no-alerts") {
    parts.push("NOT EXISTS (SELECT 1 FROM alerts a WHERE a.device_id = d.id AND a.status = 'open')");
  }
  if (req.query.q) {
    parts.push("(d.device_code LIKE ? OR d.serial_no LIKE ? OR p.name LIKE ? OR p.ucid LIKE ?)");
    const term = likeTerm(req.query.q);
    params.push(term, term, term, term);
  }
  parts.push("NOT (d.device_code = CONCAT('D', p.ucid) AND d.datalogger_sn = CONCAT('DL', p.ucid))");
  const where = whereSql(parts);
  const [countRows] = await pool.query(
    `SELECT COUNT(*) AS total FROM devices d JOIN plants p ON p.id = d.plant_id WHERE ${where}`,
    params,
  );
  const total = Number(countRows[0].total || 0);
  const [devices] = await pool.query(
    `SELECT d.*, p.name AS plant_name, p.ucid, p.district, p.id AS plant_id,
            (SELECT COUNT(*) FROM alerts a WHERE a.device_id = d.id AND a.status = 'open') AS open_alerts,
            (SELECT t.energy_kwh FROM telemetry t
             WHERE t.device_id = d.id AND t.logged_at >= CURDATE() AND t.logged_at <= NOW()
               AND (p.commissioned_on IS NULL OR t.logged_at >= DATE_ADD(p.commissioned_on, INTERVAL 1 DAY))
             ORDER BY t.logged_at DESC LIMIT 1) AS today_kwh,
            (SELECT t.power_kw FROM telemetry t
             WHERE t.device_id = d.id AND t.logged_at <= NOW()
               AND (p.commissioned_on IS NULL OR t.logged_at >= DATE_ADD(p.commissioned_on, INTERVAL 1 DAY))
             ORDER BY t.logged_at DESC LIMIT 1) AS live_kw,
            EXISTS (
              SELECT 1 FROM maintenance_logs m
              WHERE m.plant_id = p.id AND CURDATE() BETWEEN m.from_date AND m.to_date
            ) AS on_maintenance
     FROM devices d JOIN plants p ON p.id = d.plant_id
     WHERE ${where}
     ORDER BY p.name, d.device_code
     LIMIT ? OFFSET ?`,
    [...params, pageSize, (page - 1) * pageSize],
  );
  applyLivePower(devices);
  res.json({
    devices,
    page,
    pageSize,
    total,
    pages: Math.max(1, Math.ceil(total / pageSize)),
  });
}));

app.get("/api/alerts/summary", requireAuth, wrap(async (req, res) => {
  const pool = await getPool();
  const { parts, params } = scopeParts(req.user, req.query.district);
  if (req.query.plantId) {
    parts.push("a.plant_id = ?");
    params.push(Number(req.query.plantId));
  }
  if (req.query.deviceId) {
    parts.push("a.device_id = ?");
    params.push(Number(req.query.deviceId));
  }
  const where = whereSql(parts);
  const [rows] = await pool.query(
    `SELECT COUNT(*) AS total,
            SUM(a.status = 'open') AS openCount,
            SUM(a.status = 'closed') AS resolved,
            SUM(a.status = 'open' AND a.severity IN ('CRITICAL', 'HIGH')) AS criticalHigh
     FROM alerts a JOIN plants p ON p.id = a.plant_id
     WHERE ${where}`,
    params,
  );
  const row = rows[0];
  res.json({
    total: Number(row.total || 0),
    open: Number(row.openCount || 0),
    resolved: Number(row.resolved || 0),
    criticalHigh: Number(row.criticalHigh || 0),
  });
}));

app.get("/api/alerts", requireAuth, wrap(async (req, res) => {
  const pool = await getPool();
  const page = Math.max(1, Number(req.query.page) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize) || pageSizeDefault));
  const { parts, params } = scopeParts(req.user, req.query.district);
  if (req.query.status === "open" || req.query.status === "closed") {
    parts.push("a.status = ?");
    params.push(req.query.status);
  }
  if (req.query.severity === "critical-high") {
    parts.push("a.severity IN ('CRITICAL', 'HIGH')");
  } else if (["CRITICAL", "HIGH", "MEDIUM", "LOW"].includes(req.query.severity)) {
    parts.push("a.severity = ?");
    params.push(req.query.severity);
  }
  if (req.query.plantId) {
    parts.push("a.plant_id = ?");
    params.push(Number(req.query.plantId));
  }
  if (req.query.deviceId) {
    parts.push("a.device_id = ?");
    params.push(Number(req.query.deviceId));
  }
  if (req.query.q) {
    parts.push("(a.title LIKE ? OR a.description LIKE ? OR p.name LIKE ? OR d.device_code LIKE ?)");
    const term = likeTerm(req.query.q);
    params.push(term, term, term, term);
  }
  const where = whereSql(parts);
  const [countRows] = await pool.query(
    `SELECT COUNT(*) AS total
     FROM alerts a
     JOIN plants p ON p.id = a.plant_id
     LEFT JOIN devices d ON d.id = a.device_id
     WHERE ${where}`,
    params,
  );
  const total = Number(countRows[0].total || 0);
  let sheetAlerts = 0;
  if (req.query.plantId) {
    const [sheetRows] = await pool.query(
      `SELECT p.sheet_alerts FROM plants p WHERE p.id = ? AND ${whereSql(scopeParts(req.user, req.query.district).parts)}`,
      [Number(req.query.plantId), ...scopeParts(req.user, req.query.district).params],
    );
    sheetAlerts = Number(sheetRows[0]?.sheet_alerts || 0);
  }
  const [alerts] = await pool.query(
    `SELECT a.*, p.name AS plant_name, p.ucid, p.district, d.device_code
     FROM alerts a
     JOIN plants p ON p.id = a.plant_id
     LEFT JOIN devices d ON d.id = a.device_id
     WHERE ${where}
     ORDER BY a.opened_at DESC
     LIMIT ? OFFSET ?`,
    [...params, pageSize, (page - 1) * pageSize],
  );
  res.json({
    alerts: alerts.map((alert) => ({
      ...alert,
      duration: durationLabel(alert.opened_at, alert.closed_at),
    })),
    page,
    pageSize,
    total,
    pages: Math.max(1, Math.ceil(total / pageSize)),
    sheetAlerts,
  });
}));

app.post("/api/alerts", requireAuth, requireAdmin, wrap(async (req, res) => {
  const plantId = Number(req.body?.plantId);
  const severity = req.body?.severity;
  const title = String(req.body?.title || "").trim();
  const description = String(req.body?.description || "").trim();
  if (!plantId || !title || !description) {
    return res.status(400).json({ message: "Plant, title, and description are required" });
  }
  if (!["CRITICAL", "HIGH", "MEDIUM", "LOW"].includes(severity)) {
    return res.status(400).json({ message: "Choose a severity" });
  }

  const pool = await getPool();
  const plant = await findPlantForUser(pool, req.user, plantId);
  if (!plant) return res.status(404).json({ message: "Plant not found" });
  const [devices] = await pool.query(
    "SELECT id FROM devices WHERE plant_id = ? ORDER BY id LIMIT 1",
    [plant.id],
  );
  await pool.query(
    `INSERT INTO alerts (plant_id, device_id, title, description, severity, status, opened_at, created_by)
     VALUES (?, ?, ?, ?, ?, 'open', NOW(), ?)`,
    [plant.id, devices[0]?.id || null, title, description, severity, req.user.id],
  );
  res.status(201).json({ ok: true });
}));

app.patch("/api/alerts/:id", requireAuth, requireAdmin, wrap(async (req, res) => {
  if (req.body?.status !== "closed") {
    return res.status(400).json({ message: "Only closing an alert is supported" });
  }
  const pool = await getPool();
  const [rows] = await pool.query(
    `SELECT a.id FROM alerts a JOIN plants p ON p.id = a.plant_id WHERE a.id = ?`,
    [req.params.id],
  );
  if (!rows[0]) return res.status(404).json({ message: "Alert not found" });
  await pool.query(
    "UPDATE alerts SET status = 'closed', closed_at = NOW() WHERE id = ? AND status = 'open'",
    [req.params.id],
  );
  res.json({ ok: true });
}));

app.get("/api/reports/generation", requireAuth, wrap(async (req, res) => {
  const from = req.query.from;
  const to = req.query.to;
  if (!from || !to) return res.status(400).json({ message: "From and to dates are required" });

  const pool = await getPool();
  const { parts, params } = scopeParts(req.user, req.query.district);
  const [rows] = await pool.query(
    `SELECT p.id, p.name, p.ucid, p.district, p.capacity_kw,
            ROUND(COALESCE(SUM(CASE WHEN ${outsideMaintenance("p.id", "r.reading_date")} THEN r.energy_kwh ELSE 0 END), 0), 2) AS energyKwh,
            COUNT(DISTINCT CASE WHEN r.power_kw > 0.05 AND ${outsideMaintenance("p.id", "r.reading_date")} THEN CONCAT(r.reading_date, '-', r.hour) END) AS sunHours
     FROM plants p
     LEFT JOIN readings r ON r.plant_id = p.id AND r.reading_date BETWEEN ? AND ?
       AND (r.reading_date < CURDATE() OR (r.reading_date = CURDATE() AND r.hour <= HOUR(NOW())))
       AND ${readingAfterCommission("r.reading_date")}
     WHERE ${whereSql(parts)}
     GROUP BY p.id, p.name, p.ucid, p.district, p.capacity_kw
     ORDER BY p.name`,
    [from, to, ...params],
  );

  const cleaned = rows.map((row) => {
    const capacity = Number(row.capacity_kw);
    const energy = Number(row.energyKwh);
    return {
      ...row,
      capacity_kw: capacity,
      energyKwh: energy,
      specificYield: capacity ? Number((energy / capacity).toFixed(2)) : 0,
    };
  });
  const today = isoToday();
  if (from <= today && today <= to && cleaned.length) {
    const ids = cleaned.map((row) => row.id);
    const soFar = await generationSoFar(pool, ids);
    const included = await todayReadingsMap(pool, ids);
    for (const row of cleaned) {
      const delta = roundTo((soFar.get(Number(row.id)) || 0) - (included.get(Number(row.id)) || 0), 2);
      row.energyKwh = roundTo(row.energyKwh + delta, 2);
      row.specificYield = row.capacity_kw ? roundTo(row.energyKwh / row.capacity_kw, 2) : 0;
    }
  }
  const totalEnergy = cleaned.reduce((sum, row) => sum + row.energyKwh, 0);
  res.json({
    rows: cleaned,
    totalEnergy: Number(totalEnergy.toFixed(2)),
    sites: cleaned.length,
  });
}));

app.get("/api/users", requireAuth, requireAdmin, wrap(async (req, res) => {
  const pool = await getPool();
  const [users] = await pool.query(
    "SELECT id, username, full_name, role, district, created_at FROM users ORDER BY created_at DESC",
  );
  res.json({ users });
}));

app.post("/api/users", requireAuth, requireAdmin, wrap(async (req, res) => {
  const username = String(req.body?.username || "").trim();
  const fullName = String(req.body?.fullName || "").trim();
  const password = String(req.body?.password || "");
  const role = req.body?.role;
  const district = role === "district" ? canonicalDistrict(req.body?.district) : null;

  if (!username || !fullName || !password) {
    return res.status(400).json({ message: "Name, username, and password are required" });
  }
  if (!["admin", "bredaadmin", "district"].includes(role)) {
    return res.status(400).json({ message: "Choose a valid role" });
  }
  if (password.length < 6) {
    return res.status(400).json({ message: "Password must be at least 6 characters" });
  }
  if (role === "district" && !district) {
    return res.status(400).json({ message: "District users need a district" });
  }

  const pool = await getPool();
  const [existing] = await pool.query("SELECT id FROM users WHERE username = ?", [username]);
  if (existing[0]) return res.status(409).json({ message: "That username already exists" });

  const passwordHash = await bcrypt.hash(password, 10);
  await pool.query(
    "INSERT INTO users (username, password_hash, full_name, role, district) VALUES (?, ?, ?, ?, ?)",
    [username, passwordHash, fullName, role, district],
  );
  res.status(201).json({ ok: true });
}));

app.delete("/api/users/:id", requireAuth, requireAdmin, wrap(async (req, res) => {
  if (Number(req.params.id) === req.user.id) {
    return res.status(400).json({ message: "You cannot remove your own account" });
  }
  const pool = await getPool();
  const [result] = await pool.query("DELETE FROM users WHERE id = ?", [req.params.id]);
  if (!result.affectedRows) return res.status(404).json({ message: "User not found" });
  res.json({ ok: true });
}));

app.get("/api/import/template", requireAuth, requireAdmin, (_req, res) => {
  const file = workbook([
    DASHBOARD_COLUMNS,
    ["78980000001", "SAMPLE HIGH SCHOOL", "Sample High School, Patna", "100000000001", "Patna", 10, "Online", "2026-01-15", 18.4, "1.40 MWh", 0, "2026-11-24 14:30"],
    ["78980000002", "BLOCK OFFICE EXAMPLE", "Block Office, Gaya", "100000000002", "Gaya", 20, "Offline", "2025-08-21", 0, "860 kWh", 1, "2026-11-24 09:15"],
  ]);
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", 'attachment; filename="site-wise-details.xlsx"');
  res.send(file);
});

app.get("/api/import/beneficiary-template", requireAuth, requireAdmin, (_req, res) => {
  const file = workbook([
    BENEFICIARY_COLUMNS,
    [
      "78980000001", "SAMPLE HIGH SCHOOL", "Sample High School, Patna", "100000000001", "Patna", 10, "1",
      "phase 1", 30, 335, 2, 2, 15, 1000, "2401999001", "1800000001", "THREE PHASE", "2026-01-15", "BIHAR",
      620, 12.4, 7.7, 239.2, 240.1, 238.6, 10.2, 10.1, 10.4, 50.02, 0.99, 42.5, "9876543210", "V1.03", "V2.10", "V1.04", "V3.21",
    ],
    [
      "78980000002", "BLOCK OFFICE EXAMPLE", "Block Office, Gaya", "100000000002", "GAYA", 20, "1(10kw),1(10kw)",
      "phase 1", 60, 335, 2, 4, 15, 1000, "2401999002, 2401999003", "1800000002, 1800000003", "THREE PHASE", "2025-08-21", "BIHAR",
      640, 18.2, 11.6, 238.4, 239.6, 237.9, 14.8, 14.6, 15.1, 49.98, 0.98, 46.2, "9876543211", "V1.03", "V2.10", "V1.04", "V3.21",
    ],
  ]);
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", 'attachment; filename="breda-beneficiary-template.xlsx"');
  res.send(file);
});

app.get("/api/import/day-template", requireAuth, requireAdmin, (_req, res) => {
  const times = generationTimes();
  const curve = (peak) => times.map((label) => {
    const [hour, minute] = label.split(":").map(Number);
    const x = hour + minute / 60;
    const rise = Math.sin(Math.max(0, Math.min(Math.PI, ((x - 6) / 12) * Math.PI)));
    return Math.round(peak * rise * 100) / 100;
  });
  const dayTotal = (values) => {
    let energy = 0;
    for (let index = 1; index < values.length; index += 1) {
      const [fromHour, fromMinute] = times[index - 1].split(":").map(Number);
      const [toHour, toMinute] = times[index].split(":").map(Number);
      const hours = (toHour + toMinute / 60) - (fromHour + fromMinute / 60);
      energy += ((values[index - 1] + values[index]) / 2) * hours;
    }
    return Math.round(energy * 100) / 100;
  };
  const todayCurve = curve(8);
  const yesterdayCurve = curve(7.2);
  const file = workbook([
    ["USC No", "Date", "Total energy", ...times],
    ["78980000001", "2026-11-16", dayTotal(todayCurve), ...todayCurve],
    ["78980000001", "2026-11-15", dayTotal(yesterdayCurve), ...yesterdayCurve],
  ]);
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", 'attachment; filename="all-site-generation.xlsx"');
  res.send(file);
});

app.get("/api/import/inverter-template", requireAuth, requireAdmin, (_req, res) => {
  const times = generationTimes();
  const curve = times.map((label) => {
    const [hour, minute] = label.split(":").map(Number);
    const x = hour + minute / 60;
    const rise = Math.sin(Math.max(0, Math.min(Math.PI, ((x - 6) / 12) * Math.PI)));
    return Math.round(5 * rise * 100) / 100;
  });
  let energy = 0;
  for (let index = 1; index < curve.length; index += 1) {
    const [fromHour, fromMinute] = times[index - 1].split(":").map(Number);
    const [toHour, toMinute] = times[index].split(":").map(Number);
    energy += ((curve[index - 1] + curve[index]) / 2) * ((toHour + toMinute / 60) - (fromHour + fromMinute / 60));
  }
  const file = workbook([
    INVERTER_COLUMNS,
    [
      "78980000001", "2401999001", "1800000001", 10, "2026-11-16", Math.round(energy * 100) / 100,
      ...curve,
      1.2, 1.1, 0.9, 0, 0, 0, 0, 0, 0, 0,
      239.2, 240.1, 238.6, 4.2, 4.1, 4.3, 50.02, 0.99, 42.5,
    ],
  ]);
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", 'attachment; filename="inverterwise-data.xlsx"');
  res.send(file);
});

async function saveInverterReadings(connection, deviceId, electrical) {
  if (!electrical) return;
  const reading = electrical;
  const stringKw = (item) => {
    const stated = Number(item.kw);
    if (Number.isFinite(stated) && stated !== 0) return stated;
    return Number(item.v || 0) * Number(item.a || 0) / 1000;
  };
  const dcKw = reading.dcKw != null
    ? reading.dcKw
    : reading.pv?.length
      ? roundTo(reading.pv.reduce((sum, item) => sum + stringKw(item), 0), 2)
      : null;
  await connection.query(
    `UPDATE devices SET
       dc_kw = COALESCE(?, dc_kw),
       temp_c = COALESCE(?, temp_c),
       frequency_hz = COALESCE(?, frequency_hz),
       power_factor = COALESCE(?, power_factor),
       sim_number = COALESCE(?, sim_number),
       firmware_version = COALESCE(?, firmware_version),
       dsp_version = COALESCE(?, dsp_version),
       dsp2_version = COALESCE(?, dsp2_version),
       arm_version = COALESCE(?, arm_version)
     WHERE id = ?`,
    [
      dcKw, reading.temp, reading.freq, reading.powerFactor,
      reading.sim || null, reading.firmware || null, reading.dsp || null, reading.dsp2 || null, reading.arm || null,
      deviceId,
    ],
  );
  const channels = [];
  if (reading.pv?.length) {
    for (const item of reading.pv) {
      channels.push([deviceId, "pv", item.label, item.v || 0, item.a || 0, roundTo(stringKw(item), 3), null]);
    }
  } else if (reading.dcV != null || reading.dcI != null || reading.dcKw != null) {
    channels.push([deviceId, "pv", "PV1", reading.dcV || 0, reading.dcI || 0, reading.dcKw || 0, null]);
  }
  const phases = [
    ["R", reading.acVr, reading.acIr],
    ["S", reading.acVy, reading.acIy],
    ["T", reading.acVb, reading.acIb],
  ];
  for (const [label, voltage, current] of phases) {
    if (voltage == null && current == null) continue;
    channels.push([deviceId, "phase", label, voltage || 0, current || 0, 0, reading.freq]);
  }
  if (!channels.length) return;
  await connection.query("DELETE FROM device_channels WHERE device_id = ?", [deviceId]);
  await connection.query(
    `INSERT INTO device_channels (device_id, kind, label, voltage_v, current_a, power_kw, frequency_hz) VALUES ?`,
    [channels],
  );
}

function beneficiaryFromCsv(text) {
  return parseCsv(text).map((row) => ({
    line: row.__line,
    ucid: row.ucid,
    name: row.name,
    location: row.location || "",
    caNumber: row.ca_number || "",
    district: row.district,
    capacity: Number(row.capacity_kw || row.capacity),
    inverterLayout: row.inverter_layout || "",
    phase: row.phase || "",
    panels: row.panels_count || "",
    panelWatt: row.panelwat || row.panel_watt || "",
    mppts: row.mppts || "",
    strings: row.strings || "",
    perString: row.each_string_panels || row.panels_per_string || "",
    maxDc: row.max_dc_voltage || "",
    deviceIds: String(row.device_id || "").split(",").map((item) => item.trim()).filter(Boolean),
    loggers: String(row.datalogger_no || "").split(",").map((item) => item.trim()).filter(Boolean),
    sizes: [],
    output: row.out_config || row.output_config || "",
    installed: row.date_inst || row.commissioned_on || "",
    state: row.state || "",
  }));
}

function importFileName(req) {
  const name = String(req.body?.fileName || "workbook.xlsx").trim();
  return name.slice(0, 180) || "workbook.xlsx";
}

const IMPORT_ROW_LIMIT = 15000;

function capImportRows(rows) {
  if (!Array.isArray(rows) || rows.length <= IMPORT_ROW_LIMIT) return { rows, notice: "" };
  const extra = rows.length - IMPORT_ROW_LIMIT;
  return {
    rows: rows.slice(0, IMPORT_ROW_LIMIT),
    notice: `Saved the first ${IMPORT_ROW_LIMIT.toLocaleString("en-IN")} rows. ${extra.toLocaleString("en-IN")} more ${extra === 1 ? "row is" : "rows are"} still in the file. Upload the rest in another file.`,
  };
}

function withImportNotice(message, notice) {
  if (!notice) return message;
  return message ? `${message} ${notice}` : notice;
}

async function saveImportLog(pool, row) {
  await pool.query(
    `INSERT INTO import_logs (user_id, kind, file_name, status, uploaded, failed, message, errors)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      row.userId || null,
      row.kind,
      row.fileName,
      row.status,
      row.uploaded,
      row.failed,
      String(row.message || "").slice(0, 500),
      JSON.stringify((row.errors || []).slice(0, 300)),
    ],
  );
}

async function replyImport(res, pool, req, { kind, uploaded, failed, message, errors = [], statusCode = 400, extra = {} }) {
  const status = uploaded > 0 ? (failed > 0 ? "partial" : "success") : "failed";
  const summary = message || (
    status === "success"
      ? `Uploaded ${uploaded}`
      : status === "partial"
        ? `Uploaded ${uploaded}. ${failed} failed.`
        : (errors[0]?.message || "Nothing was uploaded")
  );
  try {
    await saveImportLog(pool, {
      userId: req.user?.id,
      kind,
      fileName: importFileName(req),
      status,
      uploaded,
      failed,
      message: summary,
      errors,
    });
  } catch (error) {
    console.error("Import log failed", error);
  }
  return res.status(status === "failed" ? statusCode : 200).json({
    kind,
    uploaded,
    failed,
    status,
    message: summary,
    errors,
    ...extra,
  });
}

app.get("/api/import/logs", requireAuth, requireAdmin, wrap(async (req, res) => {
  const pool = await getPool();
  const [rows] = await pool.query(
    `SELECT l.id, l.kind, l.file_name, l.status, l.uploaded, l.failed, l.message, l.errors, l.created_at,
            u.full_name
     FROM import_logs l
     LEFT JOIN users u ON u.id = l.user_id
     ORDER BY l.id DESC
     LIMIT 40`,
  );
  res.json({
    logs: rows.map((row) => ({
      id: row.id,
      kind: row.kind,
      fileName: row.file_name,
      status: row.status,
      uploaded: Number(row.uploaded),
      failed: Number(row.failed),
      message: row.message,
      errors: typeof row.errors === "string" ? JSON.parse(row.errors || "[]") : (row.errors || []),
      createdAt: row.created_at,
      user: row.full_name || "",
    })),
  });
}));

app.post("/api/import/plants", requireAuth, requireAdmin, wrap(async (req, res) => {
  let rows = [];
  try {
    if (req.body?.fileBase64) {
      const buffer = Buffer.from(String(req.body.fileBase64), "base64");
      const preview = readWorkbook(buffer);
      const header = preview.find((row) => row.some((cell) => /site name|usc|ucid|ben_details|beneficiary|commissioning/i.test(String(cell))));
      const headerText = (header || []).map((cell) => String(cell).toLowerCase()).join(" ");
      const beneficiary = /ben_details|beneficiary|date_inst|divice|inverter no/.test(headerText);
      rows = beneficiary ? parseBeneficiaryWorkbook(buffer) : parseDashboardWorkbook(buffer);
    } else {
      rows = beneficiaryFromCsv(req.body?.csv);
    }
  } catch (error) {
    const pool = await getPool();
    return replyImport(res, pool, req, {
      kind: "sites",
      uploaded: 0,
      failed: 1,
      message: error.message || "Could not read the workbook",
      errors: [{ line: null, message: error.message || "Could not read the workbook" }],
    });
  }
  const poolForReject = await getPool();
  if (!rows.length) {
    return replyImport(res, poolForReject, req, {
      kind: "sites",
      uploaded: 0,
      failed: 0,
      message: "The file has no data rows",
      errors: [{ line: null, message: "The file has no data rows. Fill the sheet below the header and upload it again." }],
    });
  }
  const cappedSites = capImportRows(rows);
  rows = cappedSites.rows;
  const siteNotice = cappedSites.notice;

  if (rows[0]?.dashboard) {
    const pool = await getPool();
    let created = 0;
    let updated = 0;
    const errors = [];
    for (const row of rows) {
      if (!row.ucid) {
        errors.push({ line: row.line, message: `Row ${row.line}: UCID is required` });
        continue;
      }
      const district = row.district ? districtOf(row) : "";
      if (row.district && !district) {
        errors.push({ line: row.line, message: `Row ${row.line} (${row.ucid}): district “${row.district}” is not a Bihar district` });
        continue;
      }
      if (row.capacityText && (!Number.isFinite(row.capacity) || row.capacity <= 0)) {
        errors.push({ line: row.line, message: `Row ${row.line} (${row.ucid}): capacity must be a number of kW` });
        continue;
      }
      if (row.commissionedText && !row.commissioned) {
        errors.push({ line: row.line, message: `Row ${row.line} (${row.ucid}): commissioning date “${row.commissionedText}” is not a date` });
        continue;
      }
      const [existing] = await pool.query("SELECT id FROM plants WHERE ucid = ?", [row.ucid]);
      if (existing[0]) {
        const sets = ["source_kind = 'sheet'"];
        const params = [];
        const set = (column, value) => {
          sets.push(`${column} = ?`);
          params.push(value);
        };
        if (row.name) set("name", row.name);
        if (district) set("district", district);
        if (row.capacityText) set("capacity_kw", row.capacity);
        if (row.status) set("status", row.status);
        if (row.location) set("location", row.location);
        if (row.caNumber) set("ca_number", row.caNumber);
        if (row.commissioned) set("commissioned_on", row.commissioned);
        if (row.todayKwh != null) set("sheet_today_kwh", row.todayKwh);
        if (row.totalText) set("sheet_total_text", row.totalText);
        if (row.alerts != null) set("sheet_alerts", Math.round(row.alerts));
        if (row.updated) set("sheet_updated", row.updated);
        if (sets.length === 1) {
          errors.push({ line: row.line, message: `Row ${row.line} (${row.ucid}): enter a value in at least one column to update the site` });
          continue;
        }
        await pool.query(`UPDATE plants SET ${sets.join(", ")} WHERE id = ?`, [...params, existing[0].id]);
        updated += 1;
      } else if (!row.name || !district || !row.capacityText) {
        errors.push({ line: row.line, message: `Row ${row.line} (${row.ucid}): a new site needs a site name, district, and capacity` });
      } else {
        await pool.query(
          `INSERT INTO plants (
             name, ucid, district, capacity_kw, status, inverter_count, source_kind,
             location, ca_number, commissioned_on,
             sheet_today_kwh, sheet_total_text, sheet_alerts, sheet_updated
           ) VALUES (?, ?, ?, ?, ?, 0, 'sheet', ?, ?, ?, ?, ?, ?, ?)`,
          [
            row.name, row.ucid, district, row.capacity, row.status || "online",
            row.location || null, row.caNumber || null, row.commissioned || null,
            row.todayKwh, row.totalText || null, row.alerts == null ? null : Math.round(row.alerts), row.updated || null,
          ],
        );
        created += 1;
      }
    }
    const uploaded = created + updated;
    return replyImport(res, pool, req, {
      kind: "sites",
      uploaded,
      failed: errors.length,
      message: withImportNotice(
        errors.length ? `Uploaded ${uploaded}. ${errors.length} failed.` : `Uploaded ${uploaded}`,
        siteNotice,
      ),
      errors,
      extra: { created, updated, notice: siteNotice },
    });
  }

  const pool = await getPool();
  let created = 0;
  let updated = 0;
  const errors = [];

  for (const row of rows) {
    const district = row.district ? districtOf(row) : "";
    if (!row.ucid) {
      errors.push({ line: row.line, message: `Row ${row.line}: UCID is required` });
      continue;
    }
    if (row.district && !district) {
      errors.push({ line: row.line, message: `Row ${row.line} (${row.ucid}): district “${row.district}” is not a Bihar district` });
      continue;
    }
    if (row.capacity != null && !Number.isFinite(row.capacity)) {
      errors.push({ line: row.line, message: `Row ${row.line} (${row.ucid}): capacity must be a number of kW` });
      continue;
    }

    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const [existing] = await connection.query("SELECT id FROM plants WHERE ucid = ?", [row.ucid]);
      let plantId = existing[0]?.id;
      if (plantId) {
        const sets = ["source_kind = 'sheet'"];
        const params = [];
        const set = (column, value) => {
          sets.push(`${column} = ?`);
          params.push(value);
        };
        if (row.name) set("name", row.name);
        if (district) set("district", district);
        if (Number.isFinite(row.capacity) && row.capacity > 0) set("capacity_kw", row.capacity);
        if (row.installed) set("commissioned_on", row.installed);
        if (row.location) set("location", row.location);
        if (row.caNumber) set("ca_number", row.caNumber);
        if (row.phase) set("phase_label", row.phase);
        if (row.panels) set("panels_count", row.panels);
        if (row.panelWatt) set("panel_watt", row.panelWatt);
        if (row.mppts) set("mppt_layout", row.mppts);
        if (row.strings) set("string_count", row.strings);
        if (row.perString) set("panels_per_string", row.perString);
        if (row.maxDc) set("max_dc_voltage", row.maxDc);
        if (row.inverterLayout) set("inverter_layout", row.inverterLayout);
        if (row.output) set("output_config", row.output);
        if (row.state) set("state_name", row.state);
        if (sets.length === 1 && !row.deviceIds?.length && !row.loggers?.length) {
          errors.push({ line: row.line, message: `Row ${row.line} (${row.ucid}): enter a value in at least one column to update the site` });
          await connection.rollback();
          continue;
        }
        await connection.query(`UPDATE plants SET ${sets.join(", ")} WHERE id = ?`, [...params, plantId]);
        updated += 1;
      } else if (!row.name || !district || !(Number.isFinite(row.capacity) && row.capacity > 0)) {
        errors.push({ line: row.line, message: `Row ${row.line} (${row.ucid}): a new site needs a beneficiary, district, and capacity` });
        await connection.rollback();
        continue;
      } else {
        const [result] = await connection.query(
          `INSERT INTO plants (
             name, ucid, district, capacity_kw, status, commissioned_on, inverter_count,
             location, ca_number, phase_label, panels_count, panel_watt, mppt_layout,
             string_count, panels_per_string, max_dc_voltage, inverter_layout, output_config, state_name, source_kind
           ) VALUES (?, ?, ?, ?, 'online', ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'sheet')`,
          [
            row.name, row.ucid, district, row.capacity, row.installed || null,
            row.location || null, row.caNumber || null, row.phase || null, row.panels || null,
            row.panelWatt || null, row.mppts || null, row.strings || null, row.perString || null,
            row.maxDc || null, row.inverterLayout || null, row.output || null, row.state || null,
          ],
        );
        plantId = result.insertId;
        created += 1;
      }

      const touchDevices = !existing[0] || row.deviceIds?.length || row.loggers?.length || row.inverterLayout;
      if (!touchDevices) {
        await connection.commit();
        continue;
      }
      for (const device of devicePlan(row)) {
        const [deviceRows] = await connection.query("SELECT id FROM devices WHERE device_code = ?", [device.code]);
        let deviceId = deviceRows[0]?.id;
        if (deviceId) {
          await connection.query(
            `UPDATE devices
             SET plant_id = ?, serial_no = ?, capacity_kw = ?, mppt_count = ?, datalogger_sn = COALESCE(?, datalogger_sn),
                 phase_system = COALESCE(?, phase_system)
             WHERE id = ?`,
            [plantId, device.code, device.capacity, device.mppt, device.logger || null, row.output || null, deviceId],
          );
        } else {
          const [inserted] = await connection.query(
            `INSERT INTO devices (
               plant_id, device_code, serial_no, model, capacity_kw, status, active_kw, temp_c, mppt_count, datalogger_sn, phase_system
             ) VALUES (?, ?, ?, 'SGTU-153', ?, 'online', 0, 0, ?, ?, ?)`,
            [plantId, device.code, device.code, device.capacity, device.mppt, device.logger || null, row.output || "THREE PHASE"],
          );
          deviceId = inserted.insertId;
        }
        await saveInverterReadings(connection, deviceId, row.electrical);
      }

      const [countRows] = await connection.query("SELECT COUNT(*) AS total FROM devices WHERE plant_id = ?", [plantId]);
      await connection.query("UPDATE plants SET inverter_count = ? WHERE id = ?", [Number(countRows[0].total || 1), plantId]);
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      errors.push({ line: row.line, message: error.message });
    } finally {
      connection.release();
    }
  }

  const uploaded = created + updated;
  return replyImport(res, pool, req, {
    kind: "sites",
    uploaded,
    failed: errors.length,
    message: withImportNotice(
      errors.length ? `Uploaded ${uploaded}. ${errors.length} failed.` : `Uploaded ${uploaded}`,
      siteNotice,
    ),
    errors,
    extra: { created, updated, notice: siteNotice },
  });
}));

function parseReportDate(value) {
  const match = String(value || "").trim().match(/^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$/);
  if (!match) return "";
  const month = MONTHS.findIndex((item) => item.toLowerCase() === match[2].slice(0, 3).toLowerCase());
  if (month < 0) return "";
  return `${match[3]}-${String(month + 1).padStart(2, "0")}-${String(Number(match[1])).padStart(2, "0")}`;
}

function parseClockStamp(iso, value) {
  const match = String(value || "").trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (!match) return "";
  let hour = Number(match[1]) % 12;
  if (match[3].toUpperCase() === "PM") hour += 12;
  return `${iso} ${String(hour).padStart(2, "0")}:${match[2]}:00`;
}

function cellNumber(value) {
  const number = Number(String(value ?? "").replace(/,/g, ""));
  return Number.isFinite(number) ? number : 0;
}

function parseDayWorkbook(buffer) {
  const rows = readWorkbook(buffer);
  const title = String(rows[0]?.[0] || "");
  const subtitle = String(rows[1]?.[0] || "");
  const name = title.replace(/\s*[—–-]\s*Day Data Report\s*$/i, "").trim();
  const fields = {};
  for (const part of subtitle.split("|")) {
    const split = part.indexOf(":");
    if (split < 0) continue;
    fields[part.slice(0, split).trim().toLowerCase()] = part.slice(split + 1).trim();
  }
  const date = parseReportDate(fields.date);
  const ucid = String(fields.ucid || "").trim();
  const district = canonicalDistrict(fields.district);
  const capacity = cellNumber(String(fields.capacity || "").replace(/kw/i, ""));
  const headerIndex = rows.findIndex((row) => String(row[0]).trim().toLowerCase() === "s.no");
  if (!name || !date || !ucid || !district || !(capacity > 0) || headerIndex < 0) {
    throw new Error("Use a day data workbook with the plant name, date, UCID, district, capacity, and 5-minute columns.");
  }
  const header = rows[headerIndex].map((cell) => String(cell).trim().toLowerCase());
  const column = (label) => header.indexOf(label);
  const columns = {
    time: column("time"),
    dcV: column("dc v (avg)"),
    dcI: column("dc i (total)"),
    dcW: column("dc power (w)"),
    energy: column("energy (kwh)"),
    vr: column("ac v r (v)"),
    vy: column("ac v y (v)"),
    vb: column("ac v b (v)"),
    ir: column("ac i r (a)"),
    iy: column("ac i y (a)"),
    ib: column("ac i b (a)"),
    freq: column("freq (hz)"),
    acW: column("ac pow (w)"),
    temp: column("inv temp"),
  };
  if (Object.values(columns).some((index) => index < 0)) {
    throw new Error("The day data columns do not match the portal workbook.");
  }
  const samples = [];
  for (const row of rows.slice(headerIndex + 1)) {
    const stamp = parseClockStamp(date, row[columns.time]);
    if (!stamp) continue;
    const acW = cellNumber(row[columns.acW]);
    samples.push({
      at: stamp,
      power: roundTo(acW / 1000, 2),
      energy: roundTo(cellNumber(row[columns.energy]), 2),
      dc: roundTo(cellNumber(row[columns.dcW]) / 1000, 2),
      dcV: roundTo(cellNumber(row[columns.dcV]), 2),
      dcI: roundTo(cellNumber(row[columns.dcI]), 2),
      rV: roundTo(cellNumber(row[columns.vr]), 2),
      sV: roundTo(cellNumber(row[columns.vy]), 2),
      tV: roundTo(cellNumber(row[columns.vb]), 2),
      rA: roundTo(cellNumber(row[columns.ir]), 2),
      sA: roundTo(cellNumber(row[columns.iy]), 2),
      tA: roundTo(cellNumber(row[columns.ib]), 2),
      freq: roundTo(cellNumber(row[columns.freq]), 2),
      temp: roundTo(cellNumber(row[columns.temp]), 1),
      status: acW > 20 ? "Generating" : "Standby",
    });
  }
  if (!samples.length) {
    throw new Error("The workbook has no time rows.");
  }
  return { name, date, ucid, district, capacity, samples };
}

function readingRowsForDay(plantId, date, samples) {
  const ordered = [...samples].sort((left, right) => left.at.localeCompare(right.at));
  const hours = new Map();
  let previous = 0;
  for (const sample of ordered) {
    const hour = Number(String(sample.at).slice(11, 13));
    const bucket = hours.get(hour) || { power: 0, count: 0, energy: 0 };
    bucket.power += Number(sample.power);
    bucket.count += 1;
    const energy = Number(sample.energy);
    bucket.energy += Math.max(0, roundTo(energy - previous, 2));
    previous = energy;
    hours.set(hour, bucket);
  }
  return [...hours.entries()].map(([hour, bucket]) => [
    plantId,
    date,
    hour,
    roundTo(bucket.power / bucket.count, 2),
    roundTo(bucket.energy, 2),
  ]);
}

async function importSiteGeneration(connection, days) {
  const errors = [];
  const extra = [];
  let failed = 0;
  let missing = 0;
  let incomplete = 0;
  let blocked = 0;
  let other = 0;
  const pushError = (line, message, kind = "other") => {
    failed += 1;
    if (kind === "missing") missing += 1;
    else if (kind === "incomplete") incomplete += 1;
    else if (kind === "blocked") blocked += 1;
    else other += 1;
    const bucket = kind === "incomplete" ? extra : errors;
    if (bucket.length < 40) bucket.push({ line, message });
  };
  const pending = [];
  for (const day of days) {
    if (!day.ucid || !day.date || !day.samples?.length) {
      pushError(day.line, `Row ${day.line} needs a USC number, a date, and generation in the time columns`, "incomplete");
      continue;
    }
    pending.push(day);
  }

  const plantsByUcid = new Map();
  const ucids = [...new Set(pending.map((day) => day.ucid))];
  for (let index = 0; index < ucids.length; index += 400) {
    const [rows] = await connection.query(
      "SELECT id, name, capacity_kw, ucid FROM plants WHERE ucid IN (?)",
      [ucids.slice(index, index + 400)],
    );
    for (const row of rows) plantsByUcid.set(String(row.ucid), row);
  }

  const wanted = new Map();
  for (const day of pending) {
    const plant = plantsByUcid.get(String(day.ucid));
    if (!plant) {
      pushError(day.line, `Row ${day.line}: USC ${day.ucid} is not in the portal yet`, "missing");
      continue;
    }
    let group = wanted.get(plant.id);
    if (!group) {
      group = { plant, days: new Map() };
      wanted.set(plant.id, group);
    }
    group.days.set(day.date, day);
  }

  const plantIdList = [...wanted.keys()];
  const devicesByPlant = new Map();
  for (let index = 0; index < plantIdList.length; index += 400) {
    const [rows] = await connection.query(
      "SELECT id, plant_id, datalogger_sn FROM devices WHERE plant_id IN (?) ORDER BY id",
      [plantIdList.slice(index, index + 400)],
    );
    for (const row of rows) {
      const list = devicesByPlant.get(row.plant_id) || [];
      list.push(row);
      devicesByPlant.set(row.plant_id, list);
    }
  }

  const ready = [];
  for (const group of wanted.values()) {
    const devices = devicesByPlant.get(group.plant.id) || [];
    const real = devices.filter((device) => !String(device.datalogger_sn || "").toUpperCase().startsWith("DL"));
    if (real.length > 1) {
      for (const day of group.days.values()) {
        pushError(day.line, `Row ${day.line}: USC ${day.ucid} already has inverter generation. Import that date on the inverter workbook.`, "blocked");
      }
      continue;
    }
    if (devices.length) {
      ready.push({
        ...group,
        deviceId: devices[0].id,
        deviceIds: devices.map((device) => device.id),
      });
      continue;
    }
    const ucid = String(group.plant.ucid);
    const code = `D${ucid}`.slice(0, 40);
    try {
      const [inserted] = await connection.query(
        `INSERT INTO devices
          (plant_id, device_code, serial_no, model, capacity_kw, status, active_kw, temp_c, mppt_count, datalogger_sn)
         VALUES (?, ?, ?, 'SGTU-153', ?, 'online', 0, 0, 1, ?)`,
        [group.plant.id, code, code, group.plant.capacity_kw, `DL${ucid}`.slice(0, 40)],
      );
      ready.push({ ...group, deviceId: inserted.insertId, deviceIds: [inserted.insertId] });
    } catch (error) {
      for (const day of group.days.values()) {
        pushError(day.line, `Row ${day.line}: USC ${ucid} could not be saved. ${error.message}`, "other");
      }
    }
  }

  let saved = 0;
  let sampleCount = 0;
  let energyKwh = 0;
  const names = new Set();
  const savedPlantIds = new Set();
  const dates = new Set();
  for (let index = 0; index < ready.length; index += 40) {
    const chunk = ready.slice(index, index + 40);
    await connection.beginTransaction();
    try {
      const telemetry = [];
      const readings = [];
      const latest = new Map();
      for (const group of chunk) {
        const dayList = [...group.days.values()].sort((left, right) => left.date.localeCompare(right.date));
        const dayDates = dayList.map((day) => day.date);
        await connection.query(
          `DELETE FROM telemetry
           WHERE device_id IN (?)
             AND logged_at >= ? AND logged_at < DATE_ADD(?, INTERVAL 1 DAY)
             AND DATE(logged_at) IN (?)`,
          [group.deviceIds, `${dayDates[0]} 00:00:00`, dayDates[dayDates.length - 1], dayDates],
        );
        await connection.query(
          "DELETE FROM readings WHERE plant_id = ? AND reading_date IN (?)",
          [group.plant.id, dayDates],
        );
        for (const day of dayList) {
          for (const sample of day.samples) {
            telemetry.push([
              group.deviceId,
              sample.at,
              sample.power,
              sample.energy,
              0, 0, 0, 0, 0, 0, 0, 0, 0,
              sample.power > 0.05 ? "Generating" : "Standby",
              "[]",
            ]);
            const current = latest.get(group.deviceId);
            if (!current || sample.at > current.at) latest.set(group.deviceId, sample);
          }
          readings.push(...readingRowsForDay(group.plant.id, day.date, day.samples));
        }
      }
      for (let row = 0; row < telemetry.length; row += 1500) {
        const batch = telemetry.slice(row, row + 1500);
        if (!batch.length) continue;
        await connection.query(
          `INSERT INTO telemetry
            (device_id, logged_at, power_kw, energy_kwh, dc_kw, r_v, s_v, t_v, r_a, s_a, t_a, frequency_hz, temp_c, status_label, channels)
           VALUES ?`,
          [batch],
        );
      }
      for (let row = 0; row < readings.length; row += 1500) {
        const batch = readings.slice(row, row + 1500);
        if (!batch.length) continue;
        await connection.query(
          "INSERT INTO readings (plant_id, reading_date, hour, power_kw, energy_kwh) VALUES ?",
          [batch],
        );
      }
      const touchIds = chunk.map((group) => group.plant.id);
      await connection.query("UPDATE plants SET source_kind = 'sheet' WHERE id IN (?)", [touchIds]);
      const deviceIds = [...latest.keys()];
      if (deviceIds.length) {
        const [maxRows] = await connection.query(
          "SELECT device_id, MAX(logged_at) AS latest FROM telemetry WHERE device_id IN (?) GROUP BY device_id",
          [deviceIds],
        );
        for (const row of maxRows) {
          const sample = latest.get(row.device_id);
          if (!sample || String(row.latest || "").slice(0, 16) !== sample.at.slice(0, 16)) continue;
          await connection.query(
            "UPDATE devices SET active_kw = ?, comm_label = ?, status = 'online' WHERE id = ?",
            [sample.power, sample.power > 0.05 ? "Generating" : "Standby", row.device_id],
          );
        }
      }
      await connection.commit();
      for (const group of chunk) {
        names.add(group.plant.name);
        savedPlantIds.add(group.plant.id);
        for (const day of group.days.values()) {
          saved += 1;
          sampleCount += day.samples.length;
          energyKwh += Number(day.samples[day.samples.length - 1]?.energy || 0);
          dates.add(day.date);
        }
      }
    } catch (error) {
      await connection.rollback();
      pushError(null, error.sqlMessage || error.message || "Generation import failed", "other");
      break;
    }
  }

  if (errors.length < 40) errors.push(...extra.slice(0, 40 - errors.length));
  return {
    saved,
    failed,
    errors,
    samples: sampleCount,
    energyKwh,
    names,
    plantIds: savedPlantIds,
    dates,
    missing,
    incomplete,
    blocked,
    other,
  };
}

async function rebuildPlantDay(connection, plantId, date) {
  const [rows] = await connection.query(
    `SELECT t.logged_at, ROUND(SUM(t.power_kw), 2) AS power_kw, ROUND(SUM(t.energy_kwh), 2) AS energy_kwh
     FROM telemetry t
     JOIN devices d ON d.id = t.device_id
     WHERE d.plant_id = ? AND t.logged_at >= ? AND t.logged_at < DATE_ADD(?, INTERVAL 1 DAY)
     GROUP BY t.logged_at
     ORDER BY t.logged_at`,
    [plantId, `${date} 00:00:00`, date],
  );
  await connection.query("DELETE FROM readings WHERE plant_id = ? AND reading_date = ?", [plantId, date]);
  const hours = new Map();
  let previous = 0;
  for (const row of rows) {
    const hour = Number(String(row.logged_at).slice(11, 13));
    const bucket = hours.get(hour) || { power: 0, count: 0, energy: 0 };
    bucket.power += Number(row.power_kw);
    bucket.count += 1;
    const energy = Number(row.energy_kwh);
    bucket.energy += Math.max(0, roundTo(energy - previous, 2));
    previous = energy;
    hours.set(hour, bucket);
  }
  const readingRows = [...hours.entries()].map(([hour, bucket]) => [
    plantId,
    date,
    hour,
    roundTo(bucket.power / bucket.count, 2),
    roundTo(bucket.energy, 2),
  ]);
  if (readingRows.length) {
    await connection.query(
      "INSERT INTO readings (plant_id, reading_date, hour, power_kw, energy_kwh) VALUES ?",
      [readingRows],
    );
  }
}

async function writeGenerationDay(connection, plantId, deviceId, date, samples) {
  await connection.query(
    `DELETE FROM telemetry
     WHERE device_id IN (SELECT id FROM devices WHERE plant_id = ?)
       AND logged_at >= ? AND logged_at < DATE_ADD(?, INTERVAL 1 DAY)`,
    [plantId, `${date} 00:00:00`, date],
  );
  const telemetry = samples.map((sample) => [
    deviceId,
    sample.at,
    sample.power,
    sample.energy,
    0, 0, 0, 0, 0, 0, 0, 0, 0,
    sample.power > 0.05 ? "Generating" : "Standby",
    "[]",
  ]);
  for (let index = 0; index < telemetry.length; index += 400) {
    await connection.query(
      `INSERT INTO telemetry
        (device_id, logged_at, power_kw, energy_kwh, dc_kw, r_v, s_v, t_v, r_a, s_a, t_a, frequency_hz, temp_c, status_label, channels)
       VALUES ?`,
      [telemetry.slice(index, index + 400)],
    );
  }
  await rebuildPlantDay(connection, plantId, date);
  const last = samples[samples.length - 1];
  const [latest] = await connection.query(
    "SELECT MAX(logged_at) AS latest FROM telemetry WHERE device_id = ?",
    [deviceId],
  );
  if (String(latest[0]?.latest || "").slice(0, 16) === last.at.slice(0, 16)) {
    await connection.query(
      "UPDATE devices SET active_kw = ?, comm_label = ?, status = 'online' WHERE id = ?",
      [last.power, last.power > 0.05 ? "Generating" : "Standby", deviceId],
    );
  }
  return last.energy;
}

async function writeDeviceGeneration(connection, plantId, deviceId, date, samples, electrical) {
  await connection.query(
    `DELETE t FROM telemetry t
     JOIN devices d ON d.id = t.device_id
     JOIN plants p ON p.id = d.plant_id
     WHERE d.plant_id = ?
       AND d.device_code = CONCAT('D', p.ucid)
       AND d.datalogger_sn = CONCAT('DL', p.ucid)
       AND t.logged_at >= ? AND t.logged_at < DATE_ADD(?, INTERVAL 1 DAY)`,
    [plantId, `${date} 00:00:00`, date],
  );
  await connection.query(
    `DELETE FROM telemetry
     WHERE device_id = ? AND logged_at >= ? AND logged_at < DATE_ADD(?, INTERVAL 1 DAY)`,
    [deviceId, `${date} 00:00:00`, date],
  );
  const reading = electrical || {};
  const pvPower = (item) => {
    const stated = Number(item.kw);
    if (Number.isFinite(stated) && stated !== 0) return stated;
    return Number(item.v || 0) * Number(item.a || 0) / 1000;
  };
  const fromStrings = reading.pv?.length
    ? roundTo(reading.pv.reduce((sum, item) => sum + pvPower(item), 0), 2)
    : 0;
  const dcKw = reading.dcKw != null ? Number(reading.dcKw) : fromStrings;
  const channels = JSON.stringify((reading.pv || []).map((item) => ({
    label: item.label,
    v: Number(item.v || 0),
    a: Number(item.a || 0),
    power: roundTo(pvPower(item), 3),
  })));
  const telemetry = samples.map((sample) => [
    deviceId,
    sample.at,
    sample.power,
    sample.energy,
    dcKw,
    reading.acVr || 0,
    reading.acVy || 0,
    reading.acVb || 0,
    reading.acIr || 0,
    reading.acIy || 0,
    reading.acIb || 0,
    reading.freq || 0,
    reading.temp || 0,
    sample.power > 0.05 ? "Generating" : "Standby",
    channels,
  ]);
  for (let index = 0; index < telemetry.length; index += 400) {
    await connection.query(
      `INSERT INTO telemetry
        (device_id, logged_at, power_kw, energy_kwh, dc_kw, r_v, s_v, t_v, r_a, s_a, t_a, frequency_hz, temp_c, status_label, channels)
       VALUES ?`,
      [telemetry.slice(index, index + 400)],
    );
  }
  await rebuildPlantDay(connection, plantId, date);
  const last = samples[samples.length - 1];
  const [latest] = await connection.query(
    "SELECT MAX(logged_at) AS latest FROM telemetry WHERE device_id = ?",
    [deviceId],
  );
  if (String(latest[0]?.latest || "").slice(0, 16) === last.at.slice(0, 16)) {
    await connection.query(
      "UPDATE devices SET active_kw = ?, comm_label = ?, status = 'online' WHERE id = ?",
      [last.power, last.power > 0.05 ? "Generating" : "Standby", deviceId],
    );
  }
  await saveInverterReadings(connection, deviceId, reading);
  return last.energy;
}

app.post("/api/import/inverters", requireAuth, requireAdmin, wrap(async (req, res) => {
  const encoded = String(req.body?.fileBase64 || "");
  if (!encoded) return res.status(400).json({ message: "Choose an Excel file" });
  let days;
  try {
    days = parseInverterWorkbook(Buffer.from(encoded, "base64"));
  } catch (error) {
    const pool = await getPool();
    return replyImport(res, pool, req, {
      kind: "inverters",
      uploaded: 0,
      failed: 1,
      message: error.message || "Could not read the workbook",
      errors: [{ line: null, message: error.message || "Could not read the workbook" }],
    });
  }
  const cappedInverters = capImportRows(days);
  days = cappedInverters.rows;
  const inverterNotice = cappedInverters.notice;
  const pool = await getPool();
  const connection = await pool.getConnection();
  const errors = [];
  let samples = 0;
  let energyKwh = 0;
  const saved = [];
  try {
    await connection.beginTransaction();
    for (const day of days) {
      if (!day.ucid || !day.serial || !day.date || !day.samples.length) {
        errors.push({
          line: day.line,
          message: `Row ${day.line} needs a UCID, inverter serial, date, and generation in the time columns`,
        });
        continue;
      }
      const [plants] = await connection.query("SELECT id, name FROM plants WHERE ucid = ?", [day.ucid]);
      if (!plants[0]) {
        errors.push({ line: day.line, message: `UCID ${day.ucid} is not in the portal yet. Import the site details first.` });
        continue;
      }
      const plantId = plants[0].id;
      await connection.query("UPDATE plants SET source_kind = 'sheet' WHERE id = ?", [plantId]);
      const capacity = Number.isFinite(day.capacity) && day.capacity > 0 ? day.capacity : null;
      const [devices] = await connection.query(
        "SELECT id FROM devices WHERE plant_id = ? AND (device_code = ? OR serial_no = ?)",
        [plantId, day.serial, day.serial],
      );
      let deviceId = devices[0]?.id;
      if (deviceId) {
        await connection.query(
          `UPDATE devices SET
             device_code = ?, serial_no = ?, datalogger_sn = COALESCE(?, datalogger_sn),
             capacity_kw = COALESCE(?, capacity_kw), mppt_count = ?
           WHERE id = ?`,
          [day.serial, day.serial, day.logger || null, capacity, Math.max(day.electrical.pv.length, 1), deviceId],
        );
      } else {
        const [inserted] = await connection.query(
          `INSERT INTO devices (
             plant_id, device_code, serial_no, model, capacity_kw, status, active_kw, temp_c, mppt_count, datalogger_sn, phase_system
           ) VALUES (?, ?, ?, 'SGTU-153', ?, 'online', 0, 0, ?, ?, 'THREE PHASE')`,
          [plantId, day.serial, day.serial, capacity || 0, Math.max(day.electrical.pv.length, 1), day.logger || null],
        );
        deviceId = inserted.insertId;
      }
      const energy = await writeDeviceGeneration(connection, plantId, deviceId, day.date, day.samples, day.electrical);
      const [countRows] = await connection.query("SELECT COUNT(*) AS total FROM devices WHERE plant_id = ?", [plantId]);
      await connection.query("UPDATE plants SET inverter_count = ? WHERE id = ?", [Number(countRows[0].total || 1), plantId]);
      samples += day.samples.length;
      energyKwh += energy;
      saved.push({ plantId, name: plants[0].name, date: day.date });
    }
    if (!saved.length) {
      await connection.rollback();
      return replyImport(res, pool, req, {
        kind: "inverters",
        uploaded: 0,
        failed: errors.length,
        message: withImportNotice(errors[0]?.message || "No inverter rows were imported", inverterNotice),
        errors,
      });
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    return replyImport(res, pool, req, {
      kind: "inverters",
      uploaded: 0,
      failed: errors.length || 1,
      message: error.message || "Inverter import failed",
      errors: [...errors, { line: null, message: error.message || "Inverter import failed" }],
      statusCode: 500,
    });
  } finally {
    connection.release();
  }
  const onePlant = new Set(saved.map((item) => item.plantId)).size === 1;
  const oneDay = new Set(saved.map((item) => item.date)).size === 1;
  return replyImport(res, pool, req, {
    kind: "inverters",
    uploaded: saved.length,
    failed: errors.length,
    message: withImportNotice(
      errors.length ? `Uploaded ${saved.length}. ${errors.length} failed.` : `Uploaded ${saved.length}`,
      inverterNotice,
    ),
    errors,
    extra: {
      samples,
      days: saved.length,
      energyKwh: roundTo(energyKwh, 2),
      name: onePlant ? saved[0].name : "",
      plantId: onePlant ? saved[0].plantId : null,
      date: oneDay ? saved[0].date : "",
      notice: inverterNotice,
    },
  });
}));

app.post("/api/import/day-data", requireAuth, requireAdmin, wrap(async (req, res) => {
  const encoded = String(req.body?.fileBase64 || "");
  if (!encoded) return res.status(400).json({ message: "Choose an Excel file" });
  const buffer = Buffer.from(encoded, "base64");
  let days;
  try {
    days = parseGenerationWorkbook(buffer);
  } catch (error) {
    const pool = await getPool();
    return replyImport(res, pool, req, {
      kind: "generation",
      uploaded: 0,
      failed: 1,
      message: error.message || "Could not read the workbook",
      errors: [{ line: null, message: error.message || "Could not read the workbook" }],
    });
  }
  if (days) {
    const cappedGeneration = capImportRows(days);
    days = cappedGeneration.rows;
    const generationNotice = cappedGeneration.notice;
    const pool = await getPool();
    const connection = await pool.getConnection();
    try {
      const outcome = await importSiteGeneration(connection, days);
      const names = [...outcome.names];
      const plantIds = [...outcome.plantIds];
      const reasons = [];
      if (outcome.missing) reasons.push(`${outcome.missing} rows use a USC number that is not in the portal yet. Import the site details first.`);
      if (outcome.blocked) reasons.push(`${outcome.blocked} rows already have inverter generation. Use the inverter workbook for those dates.`);
      if (outcome.incomplete) reasons.push(`${outcome.incomplete} rows are missing a USC number, a date, or the time values.`);
      if (outcome.other) reasons.push(outcome.errors.find((item) => item.line == null)?.message || `${outcome.other} rows could not be saved.`);
      const message = withImportNotice(
        !outcome.failed
          ? `Uploaded ${outcome.saved}`
          : `${outcome.saved ? `Uploaded ${outcome.saved}. ${outcome.failed} failed.` : "Nothing was uploaded."} ${reasons.join(" ")}`.trim(),
        generationNotice,
      );
      return replyImport(res, pool, req, {
        kind: "generation",
        uploaded: outcome.saved,
        failed: outcome.failed,
        message,
        errors: outcome.errors,
        statusCode: outcome.saved ? 200 : (outcome.errors.some((item) => !item.line) ? 500 : 400),
        extra: {
          days: outcome.saved,
          samples: outcome.samples,
          energyKwh: roundTo(outcome.energyKwh, 2),
          name: names.length === 1 ? names[0] : "",
          plantId: plantIds.length === 1 ? plantIds[0] : null,
          date: outcome.dates.size === 1 ? [...outcome.dates][0] : "",
          notice: generationNotice,
        },
      });
    } catch (error) {
      return replyImport(res, pool, req, {
        kind: "generation",
        uploaded: 0,
        failed: 1,
        message: error.message || "Generation import failed",
        errors: [{ line: null, message: error.message || "Generation import failed" }],
        statusCode: 500,
      });
    } finally {
      connection.release();
    }
  }
  let parsed;
  try {
    parsed = parseDayWorkbook(buffer);
  } catch (error) {
    const pool = await getPool();
    return replyImport(res, pool, req, {
      kind: "generation",
      uploaded: 0,
      failed: 1,
      message: error.message || "Could not read the workbook",
      errors: [{ line: null, message: error.message || "Could not read the workbook" }],
    });
  }
  const pool = await getPool();
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [existing] = await connection.query("SELECT id FROM plants WHERE ucid = ?", [parsed.ucid]);
    let plantId = existing[0]?.id;
    let created = false;
    if (!plantId) {
      const [inserted] = await connection.query(
        `INSERT INTO plants (name, ucid, district, capacity_kw, status, inverter_count)
         VALUES (?, ?, ?, ?, 'online', 1)`,
        [parsed.name, parsed.ucid, parsed.district, parsed.capacity],
      );
      plantId = inserted.insertId;
      created = true;
    } else {
      await connection.query(
        "UPDATE plants SET name = ?, district = ?, capacity_kw = ? WHERE id = ?",
        [parsed.name, parsed.district, parsed.capacity, plantId],
      );
    }

    const [devices] = await connection.query(
      "SELECT id FROM devices WHERE plant_id = ? ORDER BY id LIMIT 1",
      [plantId],
    );
    let deviceId = devices[0]?.id;
    if (!deviceId) {
      const code = `D${parsed.ucid}`;
      const [inserted] = await connection.query(
        `INSERT INTO devices
          (plant_id, device_code, serial_no, model, capacity_kw, status, active_kw, temp_c, mppt_count,
           datalogger_sn, phase_system, grid_standard, input_mode, comm_label)
         VALUES (?, ?, ?, 'SGTU-153', ?, 'online', 0, 0, 1, ?, '3W+N+PE', 'Local', 'Input Independent Mode', 'Generating')`,
        [plantId, code, code, parsed.capacity, `DL${parsed.ucid}`],
      );
      deviceId = inserted.insertId;
    }

    await connection.query(
      "DELETE FROM telemetry WHERE device_id = ? AND logged_at >= ? AND logged_at < DATE_ADD(?, INTERVAL 1 DAY)",
      [deviceId, `${parsed.date} 00:00:00`, parsed.date],
    );
    const telemetry = parsed.samples.map((sample) => [
      deviceId,
      sample.at,
      sample.power,
      sample.energy,
      sample.dc,
      sample.rV,
      sample.sV,
      sample.tV,
      sample.rA,
      sample.sA,
      sample.tA,
      sample.freq,
      sample.temp,
      sample.status,
      JSON.stringify([{ label: "PV1", v: sample.dcV, a: sample.dcI, kw: sample.dc }]),
    ]);
    for (let index = 0; index < telemetry.length; index += 400) {
      await connection.query(
        `INSERT INTO telemetry
          (device_id, logged_at, power_kw, energy_kwh, dc_kw, r_v, s_v, t_v, r_a, s_a, t_a, frequency_hz, temp_c, status_label, channels)
         VALUES ?`,
        [telemetry.slice(index, index + 400)],
      );
    }
    await rebuildPlantDay(connection, plantId, parsed.date);

    const last = parsed.samples[parsed.samples.length - 1];
    const [latest] = await connection.query(
      "SELECT MAX(logged_at) AS latest FROM telemetry WHERE device_id = ?",
      [deviceId],
    );
    if (String(latest[0]?.latest || "").slice(0, 16) === last.at.slice(0, 16)) {
      await connection.query(
        `UPDATE devices
         SET active_kw = ?, temp_c = ?, dc_kw = ?, frequency_hz = ?, power_factor = 0.99,
             comm_label = ?, status = 'online', capacity_kw = ?
         WHERE id = ?`,
        [last.power, last.temp, last.dc, last.freq, last.status, parsed.capacity, deviceId],
      );
      await connection.query("DELETE FROM device_channels WHERE device_id = ?", [deviceId]);
      await connection.query(
        `INSERT INTO device_channels (device_id, kind, label, voltage_v, current_a, power_kw, frequency_hz)
         VALUES ?`,
        [[
          [deviceId, "pv", "PV1", last.dcV, last.dcI, last.dc, null],
          [deviceId, "phase", "R", last.rV, last.rA, roundTo(last.power / 3, 2), last.freq],
          [deviceId, "phase", "S", last.sV, last.sA, roundTo(last.power / 3, 2), last.freq],
          [deviceId, "phase", "T", last.tV, last.tA, roundTo(last.power / 3, 2), last.freq],
        ]],
      );
    }

    await connection.commit();
    return replyImport(res, pool, req, {
      kind: "generation",
      uploaded: 1,
      failed: 0,
      errors: [],
      extra: {
        plantId,
        deviceId,
        name: parsed.name,
        ucid: parsed.ucid,
        district: parsed.district,
        date: parsed.date,
        days: 1,
        samples: parsed.samples.length,
        created,
        energyKwh: last.energy,
      },
    });
  } catch (error) {
    await connection.rollback();
    return replyImport(res, pool, req, {
      kind: "generation",
      uploaded: 0,
      failed: 1,
      message: error.message || "Generation import failed",
      errors: [{ line: null, message: error.message || "Generation import failed" }],
      statusCode: 500,
    });
  } finally {
    connection.release();
  }
}));

app.get("/api/devices/:id", requireAuth, wrap(async (req, res) => {
  const pool = await getPool();
  const device = await findDeviceForUser(pool, req.user, req.params.id);
  if (!device || isGenerationHolder(device, device.ucid)) return res.status(404).json({ message: "Device not found" });
  const date = validDate(req.query.date) || isoToday();
  const [channels] = await pool.query(
    "SELECT kind, label, voltage_v, current_a, power_kw, frequency_hz FROM device_channels WHERE device_id = ? ORDER BY kind, label",
    [device.id],
  );
  const [latestRows] = await pool.query(
    "SELECT * FROM telemetry WHERE device_id = ? AND logged_at <= NOW() ORDER BY logged_at DESC LIMIT 1",
    [device.id],
  );
  const dayOpen = generationOpen(device.commissioned_on, date);
  const [curve] = dayOpen ? await pool.query(
    `SELECT logged_at AS stamp, power_kw AS value, dc_kw AS secondary
     FROM telemetry
     WHERE device_id = ? AND logged_at >= ? AND logged_at < DATE_ADD(?, INTERVAL 1 DAY)
       AND logged_at <= NOW()
     ORDER BY logged_at`,
    [device.id, `${date} 00:00:00`, date],
  ) : [[]];
  const [openRows] = await pool.query(
    "SELECT COUNT(*) AS total FROM alerts WHERE device_id = ? AND status = 'open'",
    [device.id],
  );
  const latest = latestRows[0] || null;
  if (latest && !generationOpen(device.commissioned_on, latest.logged_at)) {
    latest.power_kw = 0;
    latest.energy_kwh = 0;
    latest.dc_kw = 0;
  }
  const windows = await maintenanceWindows(pool, device.plant_id);
  const maintained = dateCovered(windows, date);
  if (dateCovered(windows, isoToday())) {
    device.active_kw = 0;
    device.dc_kw = 0;
    if (latest) {
      latest.power_kw = 0;
      latest.dc_kw = 0;
      latest.energy_kwh = 0;
      latest.r_a = 0;
      latest.s_a = 0;
      latest.t_a = 0;
    }
    for (const channel of channels) channel.power_kw = 0;
  }
  res.json({
    device,
    date,
    channels,
    latest,
    onMaintenance: req.user.role === "admin" && maintained,
    openAlerts: Number(openRows[0].total || 0),
    series: maintained || !dayOpen ? [] : productionWindow(curve.map((row) => ({
      label: String(row.stamp).slice(11, 16),
      x: hourOf(row.stamp),
      value: Number(row.value),
      secondary: Number(row.secondary),
    })), "value", date === isoToday()),
  });
}));

app.get("/api/devices/:id/history", requireAuth, wrap(async (req, res) => {
  const pool = await getPool();
  const device = await findDeviceForUser(pool, req.user, req.params.id);
  if (!device || isGenerationHolder(device, device.ucid)) return res.status(404).json({ message: "Device not found" });
  const date = validDate(req.query.date) || isoToday();
  const range = ["day", "week", "month", "year"].includes(req.query.range) ? req.query.range : "day";
  const metric = ["ac", "dcv", "dca", "power"].includes(req.query.metric) ? req.query.metric : "ac";
  const monthStart = `${date.slice(0, 7)}-01`;
  const monthEndDate = new Date(`${monthStart}T00:00:00`);
  monthEndDate.setMonth(monthEndDate.getMonth() + 1);
  const monthEnd = `${monthEndDate.getFullYear()}-${String(monthEndDate.getMonth() + 1).padStart(2, "0")}-${String(monthEndDate.getDate()).padStart(2, "0")}`;
  const start = dayText(device.commissioned_on);
  let from = range === "week" ? shiftDate(date, -6) : range === "month" ? monthStart : range === "year" ? `${date.slice(0, 4)}-01-01` : date;
  if (start && from <= start) from = shiftDate(start, 1);
  const to = range === "week" ? shiftDate(date, 1) : range === "month" ? monthEnd : range === "year" ? `${Number(date.slice(0, 4)) + 1}-01-01` : shiftDate(date, 1);

  const [rows] = await pool.query(
    `SELECT logged_at, power_kw, energy_kwh, dc_kw, r_v, s_v, t_v, r_a, s_a, t_a,
            frequency_hz, temp_c, status_label, channels
     FROM telemetry
     WHERE device_id = ? AND logged_at >= ? AND logged_at < ? AND logged_at <= NOW()
     ORDER BY logged_at`,
    [device.id, `${from} 00:00:00`, `${to} 00:00:00`],
  );
  const windows = await maintenanceWindows(pool, device.plant_id);
  const parsed = rows.map((row) => {
    const item = {
      ...row,
      channels: typeof row.channels === "string" ? JSON.parse(row.channels || "[]") : (row.channels || []),
    };
    return dateCovered(windows, item.logged_at) ? quietGeneration(item) : item;
  });

  function metricValue(row) {
    const first = row.channels[0] || { v: 0, a: 0 };
    if (metric === "dcv") return Number(first.v || 0);
    if (metric === "dca") return Number(first.a || 0);
    return Number(row.power_kw || 0);
  }

  const dayLog = range === "day" ? productionRows(parsed, date === isoToday()) : parsed;
  const dayReport = range === "day" ? buildDayReport(device, date, parsed) : null;
  let points = [];
  let table = [];
  if (range === "day") {
    points = dayLog.map((row) => ({
      label: clock12(row.logged_at),
      value: metricValue(row),
      secondary: metric === "power" ? Number(row.dc_kw) : undefined,
    }));
    table = dayReport.rows;
  } else {
    const buckets = new Map();
    for (const row of parsed) {
      const stamp = String(row.logged_at);
      const key = range === "year" ? stamp.slice(0, 7) : range === "month" ? stamp.slice(0, 10) : stamp.slice(0, 13);
      const bucket = buckets.get(key) || { key, power: 0, dc: 0, energy: 0, temp: 0, count: 0, metric: 0 };
      bucket.power += Number(row.power_kw);
      bucket.dc += Number(row.dc_kw);
      bucket.temp += Number(row.temp_c);
      bucket.metric += metricValue(row);
      bucket.energy = Math.max(bucket.energy, Number(row.energy_kwh));
      bucket.count += 1;
      buckets.set(key, bucket);
    }
    const ordered = [...buckets.values()];
    points = ordered.map((bucket) => ({
      label: range === "week" ? bucket.key.slice(5, 13).replace(" ", " ") : bucket.key.slice(5),
      value: Number((bucket.metric / bucket.count).toFixed(2)),
      secondary: metric === "power" ? Number((bucket.dc / bucket.count).toFixed(2)) : undefined,
    }));
    table = [...ordered].reverse().map((bucket) => ({
      time: bucket.key.replace("T", " "),
      powerKw: Number((bucket.power / bucket.count).toFixed(2)),
      energyKwh: Number(bucket.energy.toFixed(2)),
      dcKw: Number((bucket.dc / bucket.count).toFixed(2)),
      tempC: Number((bucket.temp / bucket.count).toFixed(1)),
      samples: bucket.count,
    }));
  }

  let chartSeries = [];
  let axis = "hours";
  let colors = [];
  let yAxes = [];
  if (range === "week") {
    const start = localMs(`${from} 00:00:00`);
    const end = Math.min(Date.now(), localMs(`${to} 00:00:00`) - 1);
    const slotMs = 15 * 60 * 1000;
    const buckets = new Map();
    for (const row of parsed) {
      const ms = localMs(row.logged_at);
      const slot = ms - (ms % slotMs);
      const bag = buckets.get(slot) || { n: 0, power: 0, dc: 0, rv: 0, sv: 0, tv: 0, ra: 0, freq: 0, dcv: 0, dca: 0 };
      const channel = row.channels[0] || {};
      bag.n += 1;
      bag.power += Number(row.power_kw);
      bag.dc += Number(row.dc_kw);
      bag.rv += Number(row.r_v);
      bag.sv += Number(row.s_v);
      bag.tv += Number(row.t_v);
      bag.ra += Number(row.r_a);
      bag.freq += Number(row.frequency_hz);
      bag.dcv += Number(channel.v || 0);
      bag.dca += Number(channel.a || 0);
      buckets.set(slot, bag);
    }
    const slots = [];
    for (let time = start; time <= end; time += slotMs) slots.push(time);
    const avg = (time, field) => {
      const bag = buckets.get(time);
      return bag ? Number((bag[field] / bag.n).toFixed(2)) : 0;
    };
    const line = (name, field, yAxis, dash = 0) => ({
      name,
      yAxis,
      dash,
      data: slots.map((time) => [time, avg(time, field)]),
    });
    axis = "datetime";
    if (metric === "dcv") {
      chartSeries = [line("DC Voltage (V)", "dcv", 0)];
      colors = ["#3b82f6"];
      yAxes = [{ title: "Voltage (V)", digits: 0 }];
    } else if (metric === "dca") {
      chartSeries = [line("DC Current (A)", "dca", 0)];
      colors = ["#f472b6"];
      yAxes = [{ title: "Current (A)", digits: 1 }];
    } else if (metric === "power") {
      chartSeries = [line("Total AC Active Power (kW)", "power", 0), line("DC Total Power (kW)", "dc", 0)];
      colors = ["#fb923c", "#22c55e"];
      yAxes = [{ title: "Power (kW)", digits: 1 }];
    } else {
      chartSeries = [
        line("Total AC Active Power (kW)", "power", 1),
        line("AC Voltage R (V)", "rv", 0),
        line("AC Voltage S (V)", "sv", 0),
        line("AC Voltage T (V)", "tv", 0),
        line("AC Current R (A)", "ra", 1),
        line("AC Output Freq (Hz)", "freq", 0, 5),
      ];
      colors = ["#fb923c", "#3b82f6", "#a855f7", "#22c55e", "#f472b6", "#64748b"];
      yAxes = [
        { title: "Voltage (V) / Freq (Hz)", digits: 0 },
        { title: "Current (A) / Power (kW)", opposite: true, digits: 1 },
      ];
    }
  } else if (range === "day" && (metric === "dcv" || metric === "dca")) {
    const labels = [...new Set(dayLog.flatMap((row) => row.channels.map((channel) => channel.label)))];
    chartSeries = labels.map((label) => ({
      name: `${label} ${metric === "dcv" ? "V" : "A"}`,
      data: dayLog.map((row) => {
        const channel = row.channels.find((item) => item.label === label);
        return [hourOf(row.logged_at), metric === "dcv" ? Number(channel?.v || 0) : Number(channel?.a || 0)];
      }),
    }));
  } else if (range === "day") {
    chartSeries = [{
      name: "AC Active Power (kW)",
      data: dayLog.map((row) => [hourOf(row.logged_at), Number(row.power_kw)]),
    }];
    if (metric === "power") {
      chartSeries.push({
        name: "DC Total Power (kW)",
        data: dayLog.map((row) => [hourOf(row.logged_at), Number(row.dc_kw)]),
      });
    }
  }

  res.json({ device, date, range, metric, from, onMaintenance: req.user.role === "admin" && dateCovered(windows, date), points, chartSeries, axis, colors, yAxes, rows: table, dayReport });
}));

app.get("/api/devices/:id/day-data", requireAuth, wrap(async (req, res) => {
  const pool = await getPool();
  const device = await findDeviceForUser(pool, req.user, req.params.id);
  if (!device) return res.status(404).json({ message: "Device not found" });
  const date = validDate(req.query.date) || isoToday();
  const report = buildDayReport(device, date, await loadDayTelemetry(pool, device.id, date));
  const file = dayWorkbook(report);
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", `attachment; filename="${report.filename}"`);
  res.send(file);
}));

app.get("/api/reports/daywise", requireAuth, wrap(async (req, res) => {
  const from = validDate(req.query.from);
  const to = validDate(req.query.to);
  if (!from || !to || to < from) return res.status(400).json({ message: "From and to dates are required" });
  const span = (new Date(`${to}T00:00:00`) - new Date(`${from}T00:00:00`)) / 86400000;
  if (span > 31) return res.status(400).json({ message: "Day-wise report covers up to 31 days" });

  const pool = await getPool();
  const { parts, params } = scopeParts(req.user, req.query.district);
  const ids = String(req.query.plants || "")
    .split(",")
    .map((id) => Number(id))
    .filter((id) => Number.isInteger(id) && id > 0);
  if (ids.length) {
    parts.push(`p.id IN (${ids.map(() => "?").join(",")})`);
    params.push(...ids);
  }
  const [rows] = await pool.query(
    `SELECT p.id, p.name, p.ucid, p.district, p.capacity_kw,
            r.reading_date AS date,
            ROUND(COALESCE(SUM(CASE WHEN ${outsideMaintenance("p.id", "r.reading_date")} THEN r.energy_kwh ELSE 0 END), 0), 2) AS energyKwh
     FROM plants p
     LEFT JOIN readings r ON r.plant_id = p.id AND r.reading_date BETWEEN ? AND ?
       AND (r.reading_date < CURDATE() OR (r.reading_date = CURDATE() AND r.hour <= HOUR(NOW())))
       AND ${readingAfterCommission("r.reading_date")}
     WHERE ${whereSql(parts)}
     GROUP BY p.id, p.name, p.ucid, p.district, p.capacity_kw, r.reading_date
     ORDER BY p.name, r.reading_date`,
    [from, to, ...params],
  );

  const dates = [];
  for (let cursor = from; cursor <= to; cursor = shiftDate(cursor, 1)) dates.push(cursor);
  const byPlant = new Map();
  for (const row of rows) {
    if (!byPlant.has(row.id)) {
      byPlant.set(row.id, {
        id: row.id,
        name: row.name,
        ucid: row.ucid,
        district: row.district,
        capacityKw: Number(row.capacity_kw),
        days: {},
        total: 0,
      });
    }
    if (!row.date) continue;
    const key = String(row.date).slice(0, 10);
    const energy = Number(row.energyKwh);
    const plant = byPlant.get(row.id);
    plant.days[key] = energy;
    plant.total = Number((plant.total + energy).toFixed(2));
  }
  const today = isoToday();
  if (from <= today && today <= to && byPlant.size) {
    const soFar = await generationSoFar(pool, [...byPlant.keys()]);
    for (const plant of byPlant.values()) {
      const previous = plant.days[today] || 0;
      const next = soFar.get(Number(plant.id)) || 0;
      if (previous === next) continue;
      plant.days[today] = next;
      plant.total = roundTo(plant.total - previous + next, 2);
    }
  }
  res.json({
    from,
    to,
    dates,
    rows: [...byPlant.values()],
  });
}));

app.use((error, _req, res, _next) => {
  if (error?.type === "entity.too.large" || error?.status === 413) {
    res.status(413).json({
      message: "This workbook is too large. Split it by month and upload each file.",
      errors: [{ line: null, message: "The file is larger than the upload limit." }],
    });
    return;
  }
  console.error(error);
  res.status(500).json({ message: "Something went wrong" });
});

initDatabase()
  .then(() => {
    app.listen(port, () => {
      console.log(`API listening on http://localhost:${port}`);
    });
  })
  .catch((error) => {
    console.error("Failed to start API", error);
    process.exit(1);
  });
