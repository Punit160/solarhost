const CO2_PER_KWH = 0.82;

const DEVICE_COLUMNS = [
  ["phase_system", "VARCHAR(30) NULL"],
  ["grid_standard", "VARCHAR(40) NULL"],
  ["input_mode", "VARCHAR(80) NULL"],
  ["datalogger_sn", "VARCHAR(40) NULL"],
  ["sim_number", "VARCHAR(40) NULL"],
  ["dsp2_version", "VARCHAR(20) NULL"],
  ["dsp_version", "VARCHAR(20) NULL"],
  ["arm_version", "VARCHAR(20) NULL"],
  ["firmware_version", "VARCHAR(40) NULL"],
  ["upgrade_flag", "VARCHAR(10) NULL"],
  ["comm_label", "VARCHAR(60) NULL"],
  ["frequency_hz", "DECIMAL(6,2) NULL"],
  ["power_factor", "DECIMAL(4,2) NULL"],
  ["dc_kw", "DECIMAL(10,2) NULL"],
];

function hashString(value) {
  let hash = 2166136261;
  const text = String(value);
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function randomFrom(seed) {
  let state = seed || 1;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function isoDate(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function pad(value) {
  return String(value).padStart(2, "0");
}

export function co2Kg(kwh) {
  return Number((Number(kwh || 0) * CO2_PER_KWH).toFixed(2));
}

function notImported(alias = "d") {
  return `(${alias}.datalogger_sn IS NULL OR ${alias}.datalogger_sn NOT LIKE 'DL%')`;
}

async function alignReadingsToToday(pool) {
  const [rows] = await pool.query(
    `SELECT MAX(r.reading_date) AS maxDate
     FROM readings r
     WHERE NOT EXISTS (
       SELECT 1 FROM devices d
       WHERE d.plant_id = r.plant_id AND d.datalogger_sn LIKE 'DL%'
     )`,
  );
  const maxDate = rows[0]?.maxDate ? String(rows[0].maxDate).slice(0, 10) : "";
  const today = isoDate(new Date());
  if (!maxDate || maxDate >= today) return;
  const days = Math.round((new Date(`${today}T00:00:00`) - new Date(`${maxDate}T00:00:00`)) / 86400000);
  await pool.query(
    `UPDATE readings r
     SET r.reading_date = DATE_ADD(r.reading_date, INTERVAL ? DAY)
     WHERE NOT EXISTS (
       SELECT 1 FROM devices d WHERE d.plant_id = r.plant_id AND d.datalogger_sn LIKE 'DL%'
     )`,
    [days + 400],
  );
  await pool.query(
    `UPDATE readings r
     SET r.reading_date = DATE_SUB(r.reading_date, INTERVAL 400 DAY)
     WHERE NOT EXISTS (
       SELECT 1 FROM devices d WHERE d.plant_id = r.plant_id AND d.datalogger_sn LIKE 'DL%'
     )`,
  );
  await pool.query(
    `UPDATE telemetry t
     JOIN devices d ON d.id = t.device_id
     SET t.logged_at = DATE_ADD(t.logged_at, INTERVAL ? DAY)
     WHERE ${notImported("d")}`,
    [days],
  );
}

function demoPlantPower(ucid, capacity, status, dateKey, hour, minute) {
  if (status === "offline" || hour < 6 || hour > 18) return 0;
  const bell = Math.sin(((hour - 6 + minute / 60) / 12) * Math.PI);
  const rand = randomFrom(hashString(`${ucid}-${dateKey}`));
  const cloud = 0.55 + rand() * 0.45;
  const wobble = 0.82 + rand() * 0.18;
  return Number((Number(capacity) * bell * cloud * wobble).toFixed(2));
}

function stampParts(date) {
  return {
    key: isoDate(date),
    hour: date.getHours(),
    minute: date.getMinutes(),
    at: `${isoDate(date)} ${pad(date.getHours())}:${pad(date.getMinutes())}:00`,
  };
}

async function extendDemoTelemetry(pool) {
  const [devices] = await pool.query(
    `SELECT d.id, d.device_code, d.capacity_kw, d.status, d.mppt_count,
            p.id AS plant_id, p.capacity_kw AS plant_capacity, p.ucid, p.status AS plant_status
     FROM devices d
     JOIN plants p ON p.id = d.plant_id
     WHERE (d.datalogger_sn IS NULL OR d.datalogger_sn NOT LIKE 'DL%')
       AND (p.ca_number IS NULL OR p.ca_number = '')
       AND (p.source_kind IS NULL OR p.source_kind = '')`,
  );
  const now = new Date();
  now.setSeconds(0, 0);
  for (const device of devices) {
    const [latestRows] = await pool.query(
      `SELECT logged_at, energy_kwh FROM telemetry
       WHERE device_id = ? AND logged_at <= NOW()
       ORDER BY logged_at DESC LIMIT 1`,
      [device.id],
    );
    if (!latestRows[0]) continue;
    const lastAt = new Date(String(latestRows[0].logged_at).replace(" ", "T"));
    if (now - lastAt < 4 * 60 * 1000) continue;
    const sameDay = isoDate(lastAt) === isoDate(now);
    let energy = sameDay ? Number(latestRows[0].energy_kwh) : 0;
    let cursor = sameDay ? new Date(lastAt) : new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
    const rand = randomFrom(hashString(`live-${device.device_code}-${isoDate(now)}`));
    const share = Number(device.plant_capacity) > 0
      ? Number(device.capacity_kw) / Number(device.plant_capacity)
      : 1;
    const mppt = Math.max(1, Number(device.mppt_count) || 2);
    const rows = [];
    while (rows.length < 400) {
      const step = cursor.getHours() >= 6 && cursor.getHours() <= 18 ? 5 : 60;
      cursor = new Date(cursor.getTime() + step * 60000);
      if (cursor > now) break;
      const part = stampParts(cursor);
      const plantPower = demoPlantPower(device.ucid, device.plant_capacity, device.plant_status, part.key, part.hour, part.minute);
      const power = Number((plantPower * share * (0.92 + rand() * 0.16)).toFixed(2));
      const producing = power > 0.05 && device.status !== "offline";
      const livePower = producing ? power : 0;
      if (producing) energy += livePower * (step / 60);
      const bell = part.hour >= 6 && part.hour <= 18 ? Math.sin(((part.hour - 6 + part.minute / 60) / 12) * Math.PI) : 0;
      const voltage = producing ? Number((238 + rand() * 4).toFixed(1)) : 0;
      const current = producing && voltage ? Number(((livePower * 1000) / (3 * voltage * 0.99)).toFixed(2)) : 0;
      const pvVoltage = Number((470 + rand() * 30).toFixed(2));
      const pvPower = producing ? livePower / 0.97 : 0;
      const pvCurrent = pvVoltage ? Number(((pvPower * 1000) / pvVoltage / mppt).toFixed(2)) : 0;
      const channels = Array.from({ length: mppt }, (_, index) => ({
        label: `PV${index + 1}`,
        v: Number((pvVoltage + (rand() - 0.5) * 8).toFixed(2)),
        a: producing ? pvCurrent : 0,
        kw: producing ? Number((pvPower / mppt).toFixed(2)) : 0,
      }));
      rows.push([
        device.id,
        part.at,
        livePower,
        Number(energy.toFixed(2)),
        Number(pvPower.toFixed(2)),
        voltage,
        producing ? Number((voltage + (rand() - 0.5)).toFixed(1)) : 0,
        producing ? Number((voltage + (rand() - 0.5)).toFixed(1)) : 0,
        current,
        Number((current * (0.98 + rand() * 0.04)).toFixed(2)),
        Number((current * (0.98 + rand() * 0.04)).toFixed(2)),
        producing ? Number((49.95 + rand() * 0.2).toFixed(2)) : 50,
        Number((24 + bell * 10 + rand()).toFixed(1)),
        producing ? "Generating" : (device.status === "offline" ? "AC Utility Fault" : "Standby"),
        JSON.stringify(channels),
      ]);
    }
    if (!rows.length) continue;
    await pool.query(
      `INSERT INTO telemetry
        (device_id, logged_at, power_kw, energy_kwh, dc_kw, r_v, s_v, t_v, r_a, s_a, t_a, frequency_hz, temp_c, status_label, channels)
       VALUES ?`,
      [rows],
    );
    await rebuildDemoDay(pool, device.plant_id, isoDate(now));
  }
}

async function syncDemoTelemetry(pool) {
  await extendDemoTelemetry(pool);
  await pool.query(
    `DELETE t FROM telemetry t
     JOIN devices d ON d.id = t.device_id
     WHERE t.logged_at > NOW() AND ${notImported("d")}`,
  );
  await pool.query(
    `DELETE r FROM readings r
     WHERE (r.reading_date > CURDATE()
        OR (r.reading_date = CURDATE() AND r.hour > HOUR(NOW())))
       AND NOT EXISTS (
         SELECT 1 FROM devices d WHERE d.plant_id = r.plant_id AND d.datalogger_sn LIKE 'DL%'
       )
       AND NOT EXISTS (
         SELECT 1 FROM plants p WHERE p.id = r.plant_id AND p.source_kind = 'sheet'
       )`,
  );

  const [days] = await pool.query(
    `SELECT DISTINCT d.plant_id AS plantId, DATE(t.logged_at) AS day
     FROM telemetry t
     JOIN devices d ON d.id = t.device_id
     WHERE ${notImported("d")}
       AND t.logged_at >= CURDATE() - INTERVAL 6 DAY
       AND t.logged_at <= NOW()`,
  );
  for (const row of days) {
    await rebuildDemoDay(pool, row.plantId, String(row.day).slice(0, 10));
  }

  const [devices] = await pool.query(
    `SELECT d.id FROM devices d WHERE ${notImported("d")}`,
  );
  for (const device of devices) {
    const [latest] = await pool.query(
      `SELECT power_kw, dc_kw, frequency_hz, temp_c, status_label
       FROM telemetry
       WHERE device_id = ? AND logged_at <= NOW()
       ORDER BY logged_at DESC LIMIT 1`,
      [device.id],
    );
    if (!latest[0]) continue;
    await pool.query(
      `UPDATE devices
       SET active_kw = ?,
           dc_kw = IF(? = 0, dc_kw, ?),
           frequency_hz = IF(? = 0, frequency_hz, ?),
           temp_c = IF(? = 0, temp_c, ?),
           comm_label = ?
       WHERE id = ?`,
      [
        latest[0].power_kw,
        latest[0].dc_kw, latest[0].dc_kw,
        latest[0].frequency_hz, latest[0].frequency_hz,
        latest[0].temp_c, latest[0].temp_c,
        latest[0].status_label,
        device.id,
      ],
    );
  }
}

async function rebuildDemoDay(pool, plantId, date) {
  const [rows] = await pool.query(
    `SELECT t.logged_at, ROUND(SUM(t.power_kw), 2) AS power_kw, ROUND(SUM(t.energy_kwh), 2) AS energy_kwh
     FROM telemetry t
     JOIN devices d ON d.id = t.device_id
     WHERE d.plant_id = ? AND t.logged_at >= ? AND t.logged_at < DATE_ADD(?, INTERVAL 1 DAY)
       AND t.logged_at <= NOW()
     GROUP BY t.logged_at
     ORDER BY t.logged_at`,
    [plantId, `${date} 00:00:00`, date],
  );
  await pool.query("DELETE FROM readings WHERE plant_id = ? AND reading_date = ?", [plantId, date]);
  const hours = new Map();
  let previous = 0;
  for (const row of rows) {
    const hour = Number(String(row.logged_at).slice(11, 13));
    const bucket = hours.get(hour) || { power: 0, count: 0, energy: 0 };
    bucket.power += Number(row.power_kw);
    bucket.count += 1;
    const energy = Number(row.energy_kwh);
    bucket.energy += Math.max(0, Number((energy - previous).toFixed(2)));
    previous = energy;
    hours.set(hour, bucket);
  }
  const readingRows = [...hours.entries()]
    .filter(([, bucket]) => bucket.power / bucket.count > 0.05 || bucket.energy > 0)
    .map(([hour, bucket]) => [
      plantId,
      date,
      hour,
      Number((bucket.power / bucket.count).toFixed(2)),
      Number(bucket.energy.toFixed(2)),
    ]);
  if (readingRows.length) {
    await pool.query(
      "INSERT INTO readings (plant_id, reading_date, hour, power_kw, energy_kwh) VALUES ?",
      [readingRows],
    );
  }
}

export async function ensurePortalDetails(pool) {
  const PLANT_COLUMNS = [
    ["location", "VARCHAR(200) NULL"],
    ["ca_number", "VARCHAR(40) NULL"],
    ["phase_label", "VARCHAR(80) NULL"],
    ["panels_count", "VARCHAR(20) NULL"],
    ["panel_watt", "VARCHAR(20) NULL"],
    ["mppt_layout", "VARCHAR(400) NULL"],
    ["string_count", "VARCHAR(40) NULL"],
    ["panels_per_string", "VARCHAR(20) NULL"],
    ["max_dc_voltage", "VARCHAR(20) NULL"],
    ["inverter_layout", "VARCHAR(400) NULL"],
    ["output_config", "VARCHAR(40) NULL"],
    ["state_name", "VARCHAR(40) NULL"],
    ["sheet_today_kwh", "DECIMAL(12,2) NULL"],
    ["sheet_total_text", "VARCHAR(40) NULL"],
    ["sheet_alerts", "INT NULL"],
    ["sheet_updated", "VARCHAR(40) NULL"],
    ["source_kind", "VARCHAR(20) NULL"],
  ];
  const [plantColumns] = await pool.query("SHOW COLUMNS FROM plants");
  const plantHave = new Set(plantColumns.map((column) => column.Field));
  for (const [name, definition] of PLANT_COLUMNS) {
    if (!plantHave.has(name)) {
      await pool.query(`ALTER TABLE plants ADD COLUMN ${name} ${definition}`);
    }
  }

  const [columns] = await pool.query("SHOW COLUMNS FROM devices");
  const have = new Set(columns.map((column) => column.Field));
  for (const [name, definition] of DEVICE_COLUMNS) {
    if (!have.has(name)) {
      await pool.query(`ALTER TABLE devices ADD COLUMN ${name} ${definition}`);
    }
  }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS device_channels (
      id INT AUTO_INCREMENT PRIMARY KEY,
      device_id INT NOT NULL,
      kind ENUM('pv', 'phase') NOT NULL,
      label VARCHAR(20) NOT NULL,
      voltage_v DECIMAL(8,2) NOT NULL DEFAULT 0,
      current_a DECIMAL(8,2) NOT NULL DEFAULT 0,
      power_kw DECIMAL(10,2) NOT NULL DEFAULT 0,
      frequency_hz DECIMAL(6,2) NULL,
      UNIQUE KEY uniq_channel (device_id, kind, label),
      CONSTRAINT fk_channels_device FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE CASCADE
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS telemetry (
      id INT AUTO_INCREMENT PRIMARY KEY,
      device_id INT NOT NULL,
      logged_at DATETIME NOT NULL,
      power_kw DECIMAL(10,2) NOT NULL,
      energy_kwh DECIMAL(12,2) NOT NULL,
      dc_kw DECIMAL(10,2) NOT NULL,
      r_v DECIMAL(8,2) NOT NULL,
      s_v DECIMAL(8,2) NOT NULL,
      t_v DECIMAL(8,2) NOT NULL,
      r_a DECIMAL(8,2) NOT NULL,
      s_a DECIMAL(8,2) NOT NULL,
      t_a DECIMAL(8,2) NOT NULL,
      frequency_hz DECIMAL(6,2) NOT NULL,
      temp_c DECIMAL(5,1) NOT NULL,
      status_label VARCHAR(60) NOT NULL,
      channels JSON NULL,
      INDEX idx_tel_device_time (device_id, logged_at),
      CONSTRAINT fk_tel_device FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE CASCADE
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS maintenance_logs (
      id INT AUTO_INCREMENT PRIMARY KEY,
      plant_id INT NOT NULL,
      from_date DATE NOT NULL,
      to_date DATE NOT NULL,
      reason ENUM('scheduled_maintenance', 'inverter_replacement', 'grid_shutdown', 'site_issue', 'weather', 'other') NOT NULL,
      note VARCHAR(500) NULL,
      logged_by INT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT fk_maint_plant FOREIGN KEY (plant_id) REFERENCES plants(id) ON DELETE CASCADE
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS import_logs (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NULL,
      kind ENUM('sites', 'generation', 'inverters') NOT NULL,
      file_name VARCHAR(180) NOT NULL,
      status ENUM('success', 'partial', 'failed') NOT NULL,
      uploaded INT NOT NULL DEFAULT 0,
      failed INT NOT NULL DEFAULT 0,
      message VARCHAR(500) NULL,
      errors JSON NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_import_logs_created (created_at)
    )
  `);

  const [plants] = await pool.query(
    `SELECT id, maintenance_state, maintenance_note, maintenance_from, maintenance_until
     FROM plants WHERE maintenance_state <> 'none'`,
  );
  for (const plant of plants) {
    const [logs] = await pool.query(
      "SELECT COUNT(*) AS count FROM maintenance_logs WHERE plant_id = ?",
      [plant.id],
    );
    if (Number(logs[0].count) === 0 && plant.maintenance_from && plant.maintenance_until) {
      await pool.query(
        `INSERT INTO maintenance_logs (plant_id, from_date, to_date, reason, note)
         VALUES (?, ?, ?, 'scheduled_maintenance', ?)`,
        [plant.id, plant.maintenance_from, plant.maintenance_until, plant.maintenance_note],
      );
    }
  }
}

async function plantReadings(pool, cache, plantId) {
  if (cache.has(plantId)) return cache.get(plantId);
  const [rows] = await pool.query(
    "SELECT reading_date, hour, power_kw FROM readings WHERE plant_id = ?",
    [plantId],
  );
  const map = new Map();
  for (const row of rows) {
    map.set(`${String(row.reading_date).slice(0, 10)}-${Number(row.hour)}`, Number(row.power_kw));
  }
  cache.set(plantId, map);
  return map;
}

async function fillDeviceProfile(pool, device) {
  const rand = randomFrom(hashString(device.device_code));
  const datalogger = String(1800000000 + (hashString(device.ucid) % 90000000));
  const [existingChannels] = await pool.query(
    "SELECT COUNT(*) AS count FROM device_channels WHERE device_id = ?",
    [device.id],
  );
  await pool.query(
    `UPDATE devices SET
       phase_system = '3W+N+PE',
       grid_standard = 'Local',
       input_mode = 'Input Independent Mode',
       datalogger_sn = ?,
       sim_number = '-',
       dsp2_version = 'V0.0.00',
       dsp_version = 'V1.0.00',
       arm_version = 'V1.0.00',
       firmware_version = 'Default',
       upgrade_flag = '0',
       frequency_hz = 50,
       power_factor = 0.99,
       dc_kw = 0,
       comm_label = ?
     WHERE id = ?`,
    [datalogger, device.status === "offline" ? "AC Utility Fault" : "Generating", device.id],
  );

  const channels = [];
  const mppt = Math.max(1, Number(device.mppt_count) || 2);
  for (let index = 1; index <= mppt; index += 1) {
    channels.push([device.id, "pv", `PV${index}`, Number((450 + rand() * 50).toFixed(2)), 0, 0, null]);
  }
  for (const label of ["R", "S", "T"]) {
    channels.push([device.id, "phase", label, 0, 0, 0, 50]);
  }
  if (Number(existingChannels[0].count) === 0) {
    await pool.query(
      `INSERT INTO device_channels (device_id, kind, label, voltage_v, current_a, power_kw, frequency_hz)
       VALUES ?`,
      [channels],
    );
  }
}

async function fillTelemetry(pool, device, readings) {
  const rand = randomFrom(hashString(`tel-${device.device_code}`));
  const share = Number(device.plant_capacity) > 0
    ? Number(device.capacity_kw) / Number(device.plant_capacity)
    : 1;
  const mppt = Math.max(1, Number(device.mppt_count) || 2);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const now = new Date();
  const rows = [];
  let latest = null;

  for (let dayOffset = 6; dayOffset >= 0; dayOffset -= 1) {
    const date = new Date(today);
    date.setDate(today.getDate() - dayOffset);
    const dateKey = isoDate(date);
    let dayEnergy = 0;
    const lastHour = dayOffset === 0 ? now.getHours() : 23;
    const lastMinute = dayOffset === 0 ? now.getMinutes() : 59;

    for (let hour = 0; hour <= lastHour; hour += 1) {
      const minuteStep = hour >= 6 && hour <= 18 ? 5 : 60;
      const plantPower = readings.get(`${dateKey}-${hour}`) || 0;
      for (let minute = 0; minute < 60; minute += minuteStep) {
        if (hour === lastHour && minute > lastMinute) break;
        const bell = hour >= 6 && hour <= 18 ? Math.sin(((hour - 6 + minute / 60) / 12) * Math.PI) : 0;
        const jitter = 0.92 + rand() * 0.16;
        const power = Number((plantPower * share * jitter).toFixed(2));
        const producing = power > 0.05;
        dayEnergy += producing ? power * (minuteStep / 60) : 0;
        const voltage = producing ? Number((238 + rand() * 4).toFixed(1)) : 0;
        const phaseCurrent = producing && voltage
          ? Number(((power * 1000) / (3 * voltage * 0.99)).toFixed(2))
          : 0;
        const pvVoltage = Number((470 + rand() * 30).toFixed(2));
        const pvPower = producing ? power / 0.97 : 0;
        const pvCurrent = pvVoltage ? Number(((pvPower * 1000) / pvVoltage / mppt).toFixed(2)) : 0;
        const pv = Array.from({ length: mppt }, (_, index) => ({
          label: `PV${index + 1}`,
          v: Number((pvVoltage + (rand() - 0.5) * 8).toFixed(2)),
          a: producing ? pvCurrent : 0,
          kw: producing ? Number((pvPower / mppt).toFixed(2)) : 0,
        }));
        const point = {
          at: `${dateKey} ${pad(hour)}:${pad(minute)}:00`,
          power,
          energy: Number(dayEnergy.toFixed(2)),
          dc: Number(pvPower.toFixed(2)),
          voltage,
          current: phaseCurrent,
          frequency: producing ? Number((49.95 + rand() * 0.2).toFixed(2)) : 50,
          temp: Number((24 + bell * 10 + rand()).toFixed(1)),
          status: producing ? "Generating" : (device.status === "offline" && dayOffset < 2 ? "AC Utility Fault" : "Standby"),
          pv,
        };
        rows.push([
          device.id,
          point.at,
          point.power,
          point.energy,
          point.dc,
          point.voltage,
          producing ? Number((point.voltage + (rand() - 0.5)).toFixed(1)) : 0,
          producing ? Number((point.voltage + (rand() - 0.5)).toFixed(1)) : 0,
          point.current,
          Number((point.current * (0.98 + rand() * 0.04)).toFixed(2)),
          Number((point.current * (0.98 + rand() * 0.04)).toFixed(2)),
          point.frequency,
          point.temp,
          point.status,
          JSON.stringify(point.pv),
        ]);
        latest = point;
      }
    }
  }

  for (let index = 0; index < rows.length; index += 800) {
    await pool.query(
      `INSERT INTO telemetry
        (device_id, logged_at, power_kw, energy_kwh, dc_kw, r_v, s_v, t_v, r_a, s_a, t_a, frequency_hz, temp_c, status_label, channels)
       VALUES ?`,
      [rows.slice(index, index + 800)],
    );
  }

  if (!latest) return;
  await pool.query(
    `UPDATE devices
     SET active_kw = ?, temp_c = ?, dc_kw = ?, frequency_hz = ?, power_factor = 0.99, comm_label = ?
     WHERE id = ?`,
    [latest.power, latest.temp, latest.dc, latest.frequency, latest.status, device.id],
  );

  for (const channel of latest.pv) {
    await pool.query(
      `UPDATE device_channels
       SET voltage_v = ?, current_a = ?, power_kw = ?
       WHERE device_id = ? AND kind = 'pv' AND label = ?`,
      [channel.v, channel.a, channel.kw, device.id, channel.label],
    );
  }
  const phases = [
    ["R", latest.voltage, latest.current],
    ["S", Number((latest.voltage * 1.002).toFixed(1)), Number((latest.current * 0.99).toFixed(2))],
    ["T", Number((latest.voltage * 0.998).toFixed(1)), Number((latest.current * 1.01).toFixed(2))],
  ];
  for (const [label, voltage, current] of phases) {
    await pool.query(
      `UPDATE device_channels
       SET voltage_v = ?, current_a = ?, power_kw = ?, frequency_hz = ?
       WHERE device_id = ? AND kind = 'phase' AND label = ?`,
      [voltage, current, Number((latest.power / 3).toFixed(2)), latest.frequency, device.id, label],
    );
  }
}

export { isoDate, syncDemoTelemetry };
