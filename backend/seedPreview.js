import { getPool } from "./db.js";

const SITES = [
  {
    name: "ITI PAKDIDAYAL",
    ucid: "78980000101",
    district: "East Champaran",
    capacity: 50,
    status: "online",
    location: "Pakdidayal, East Champaran",
    ca: "141309626592",
    total: "12.40 MWh",
    inverters: [
      ["2211065166", "DL1840141668", 25],
      ["2211065167", "DL1840141669", 25],
    ],
    alert: ["String underperformance", "MPPT 2 is below the expected yield.", "LOW", "open"],
  },
  {
    name: "BLOCK OFFICE GAYA",
    ucid: "78980000102",
    district: "GAYA",
    capacity: 20,
    status: "online",
    location: "Block Office, Gaya",
    ca: "100000000102",
    total: "4.80 MWh",
    inverters: [["2401999002", "DL1800000002", 20]],
    alert: null,
  },
  {
    name: "CIVIL COURT BHAGALPUR",
    ucid: "78980000103",
    district: "BHAGALPUR",
    capacity: 10,
    status: "offline",
    location: "Civil Court, Bhagalpur",
    ca: "100000000103",
    total: "1.10 MWh",
    inverters: [["2401999003", "DL1800000003", 10]],
    alert: ["Inverter communication lost", "No telemetry received from the inverter.", "HIGH", "open"],
  },
  {
    name: "POLYTECHNIC SHEOHAR",
    ucid: "78980000104",
    district: "Sheohar",
    capacity: 100,
    status: "online",
    location: "Government Polytechnic, Sheohar",
    ca: "100000000104",
    total: "28.60 MWh",
    inverters: [
      ["2401999004", "DL1800000004", 50],
      ["2401999005", "DL1800000005", 50],
    ],
    alert: ["DC bus voltage unbalance", "Internal DC bus voltage unbalance detected.", "MEDIUM", "closed"],
  },
  {
    name: "DISTRICT COURT PATNA",
    ucid: "78980000105",
    district: "Patna",
    capacity: 30,
    status: "online",
    location: "District Court, Patna",
    ca: "100000000105",
    total: "8.20 MWh",
    inverters: [["2401999006", "DL1800000006", 30]],
    alert: null,
  },
  {
    name: "HIGH SCHOOL MUZAFFARPUR",
    ucid: "78980000106",
    district: "Muzaffarpur",
    capacity: 15,
    status: "online",
    location: "Town High School, Muzaffarpur",
    ca: "100000000106",
    total: "3.60 MWh",
    inverters: [["2401999007", "DL1800000007", 15]],
    alert: null,
  },
];

function iso(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function pad(value) {
  return String(value).padStart(2, "0");
}

function shift(date, days) {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

function powerAt(capacity, status, hour, minute) {
  if (status === "offline" || hour < 6 || hour > 18 || (hour === 18 && minute > 30)) return 0;
  const x = hour + minute / 60;
  return Number((capacity * Math.sin(Math.max(0, Math.min(Math.PI, ((x - 6) / 12.5) * Math.PI))) * 0.72).toFixed(2));
}

const pool = await getPool();
const now = new Date();
now.setSeconds(0, 0);
const today = iso(now);
const stamp = `${today} ${pad(now.getHours())}:${pad(now.getMinutes())}`;

await pool.query("DELETE FROM plants WHERE ucid LIKE '789800001%'");

for (const site of SITES) {
  const [plant] = await pool.query(
    `INSERT INTO plants (
       name, ucid, district, capacity_kw, status, commissioned_on, inverter_count,
       location, ca_number, state_name, source_kind, sheet_total_text, sheet_alerts, sheet_updated
     ) VALUES (?, ?, ?, ?, ?, '2024-12-15', ?, ?, ?, 'BIHAR', 'sheet', ?, ?, ?)`,
    [
      site.name, site.ucid, site.district, site.capacity, site.status, site.inverters.length,
      site.location, site.ca, site.total, site.alert && site.alert[3] === "open" ? 1 : 0, stamp,
    ],
  );
  const plantId = plant.insertId;
  const deviceIds = [];

  for (const [serial, logger, kw] of site.inverters) {
    const [device] = await pool.query(
      `INSERT INTO devices (
         plant_id, device_code, serial_no, model, capacity_kw, status, active_kw, temp_c, mppt_count,
         datalogger_sn, phase_system, grid_standard, input_mode, sim_number,
         firmware_version, dsp_version, dsp2_version, arm_version, comm_label,
         frequency_hz, power_factor, dc_kw
       ) VALUES (?, ?, ?, 'SGTU-153', ?, ?, 0, 41.5, 2, ?, 'THREE PHASE', 'Local', 'Parallel', ?, 'V1.03', 'V2.10', 'V1.04', 'V3.21', 'Standby', 50.02, 0.99, 0)`,
      [plantId, serial, serial, kw, site.status, logger, `98${serial.slice(-8)}`],
    );
    deviceIds.push({ id: device.insertId, kw });
    const share = kw / 2;
    await pool.query(
      `INSERT INTO device_channels (device_id, kind, label, voltage_v, current_a, power_kw, frequency_hz) VALUES ?`,
      [[
        [device.insertId, "pv", "PV1", 620, Number((share / 0.62).toFixed(2)), share, null],
        [device.insertId, "pv", "PV2", 610, Number((share / 0.61).toFixed(2)), share, null],
        [device.insertId, "phase", "R", 239.2, 4.2, 0, 50.02],
        [device.insertId, "phase", "S", 240.1, 4.1, 0, 50.02],
        [device.insertId, "phase", "T", 238.6, 4.3, 0, 50.02],
      ]],
    );
  }

  if (site.alert) {
    const [title, description, severity, status] = site.alert;
    const opened = `${today} 08:15:00`;
    await pool.query(
      `INSERT INTO alerts (plant_id, device_id, title, description, severity, status, opened_at, closed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [plantId, deviceIds[0].id, title, description, severity, status, opened, status === "closed" ? `${today} 11:00:00` : null],
    );
  }

  const telemetry = [];
  const stamps = new Map();
  for (let day = 6; day >= 0; day -= 1) {
    const date = iso(shift(now, -day));
    const energy = new Array(deviceIds.length).fill(0);
    const previous = new Array(deviceIds.length).fill(0);
    for (let minutes = 6 * 60; minutes <= 18 * 60 + 30; minutes += 15) {
      const hour = Math.floor(minutes / 60);
      const minute = minutes % 60;
      if (date === today && new Date(`${date}T${pad(hour)}:${pad(minute)}:00`) > now) break;
      const at = `${date} ${pad(hour)}:${pad(minute)}:00`;
      let plantPower = 0;
      let plantEnergy = 0;
      deviceIds.forEach((device, index) => {
        const power = powerAt(device.kw, site.status, hour, minute);
        if (minutes > 6 * 60) energy[index] = Number((energy[index] + ((previous[index] + power) / 2) * 0.25).toFixed(2));
        previous[index] = power;
        plantPower += power;
        plantEnergy += energy[index];
        telemetry.push([
          device.id, at, power, energy[index], Number((power * 1.04).toFixed(2)),
          power > 0 ? 239.2 : 0, power > 0 ? 240.1 : 0, power > 0 ? 238.6 : 0,
          power > 0 ? 4.2 : 0, power > 0 ? 4.1 : 0, power > 0 ? 4.3 : 0,
          power > 0 ? 50.02 : 0, power > 0 ? 42.5 : 30,
          power > 0.05 ? "Generating" : "Standby", "[]",
        ]);
      });
      stamps.set(at, { date, hour, power: Number(plantPower.toFixed(2)), energy: Number(plantEnergy.toFixed(2)) });
    }
  }

  for (let index = 0; index < telemetry.length; index += 400) {
    await pool.query(
      `INSERT INTO telemetry
        (device_id, logged_at, power_kw, energy_kwh, dc_kw, r_v, s_v, t_v, r_a, s_a, t_a, frequency_hz, temp_c, status_label, channels)
       VALUES ?`,
      [telemetry.slice(index, index + 400)],
    );
  }

  const readingRows = [];
  let previousEnergy = 0;
  let currentKey = "";
  let hourPower = 0;
  let hourCount = 0;
  let hourEnergy = 0;
  const flushHour = () => {
    if (!currentKey || !hourCount) return;
    const [date, hour] = currentKey.split("|");
    const delta = Math.max(0, Number((hourEnergy - previousEnergy).toFixed(2)));
    previousEnergy = hourEnergy;
    readingRows.push([plantId, date, Number(hour), Number((hourPower / hourCount).toFixed(2)), delta]);
  };
  for (const sample of [...stamps.values()]) {
    const key = `${sample.date}|${sample.hour}`;
    if (key !== currentKey) {
      flushHour();
      if (!currentKey.startsWith(sample.date)) previousEnergy = 0;
      currentKey = key;
      hourPower = 0;
      hourCount = 0;
    }
    hourPower += sample.power;
    hourCount += 1;
    hourEnergy = sample.energy;
  }
  flushHour();
  if (readingRows.length) {
    await pool.query(
      "INSERT INTO readings (plant_id, reading_date, hour, power_kw, energy_kwh) VALUES ?",
      [readingRows],
    );
  }

  const last = telemetry.filter((row) => row[0] === deviceIds[0].id).at(-1);
  for (const device of deviceIds) {
    const sample = telemetry.filter((row) => row[0] === device.id).at(-1);
    await pool.query(
      "UPDATE devices SET active_kw = ?, dc_kw = ?, comm_label = ?, status = ? WHERE id = ?",
      [sample[2], sample[4], sample[13], site.status, device.id],
    );
  }
  const todayEnergy = deviceIds.reduce((sum, device) => {
    const sample = telemetry.filter((row) => row[0] === device.id && String(row[1]).startsWith(today)).at(-1);
    return sum + Number(sample?.[3] || 0);
  }, 0);
  await pool.query("UPDATE plants SET sheet_today_kwh = ? WHERE id = ?", [Number(todayEnergy.toFixed(2)), plantId]);
}

const [maintenancePlant] = await pool.query("SELECT id FROM plants WHERE ucid = '78980000101'");
const yesterday = iso(shift(now, -1));
await pool.query(
  `INSERT INTO maintenance_logs (plant_id, from_date, to_date, reason, note)
   VALUES (?, ?, ?, 'scheduled_maintenance', 'Sample window so this date shows zero generation.')`,
  [maintenancePlant[0].id, yesterday, yesterday],
);

const [count] = await pool.query("SELECT COUNT(*) AS sites FROM plants WHERE ucid LIKE '789800001%'");
console.log(`Seeded ${count[0].sites} preview sites`);
await pool.end();
