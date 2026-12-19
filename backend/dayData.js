import { readWorkbook } from "./xlsx.js";

function headerKey(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function parseTimeHeader(value) {
  const text = String(value ?? "").trim();
  const clock = text.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?$/i);
  if (clock) {
    let hour = Number(clock[1]);
    const minute = Number(clock[2]);
    if (clock[3]) {
      hour %= 12;
      if (clock[3].toUpperCase() === "PM") hour += 12;
    }
    if (hour > 23 || minute > 59) return "";
    return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
  }
  if (text === "") return "";
  const serial = Number(text);
  if (!Number.isFinite(serial) || serial < 0 || serial >= 1) return "";
  const minutes = Math.round(serial * 24 * 60) % (24 * 60);
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

function parseDateCell(value) {
  const text = String(value ?? "").trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10);
  const named = text.match(/^(\d{1,2})\s+([A-Za-z]{3,})\s+(\d{4})$/);
  if (named) {
    const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
    const month = months.indexOf(named[2].slice(0, 3).toLowerCase());
    if (month >= 0) {
      return `${named[3]}-${String(month + 1).padStart(2, "0")}-${String(Number(named[1])).padStart(2, "0")}`;
    }
  }
  const slash = text.match(/^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/);
  if (slash) {
    const day = Number(slash[1]);
    const month = Number(slash[2]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${slash[3]}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    }
  }
  const serial = Number(text);
  if (!Number.isFinite(serial) || serial < 20000 || serial > 80000) return "";
  const whole = Math.floor(serial + 1e-6);
  return new Date(Date.UTC(1899, 11, 30) + whole * 86400000).toISOString().slice(0, 10);
}

function cellNumber(value) {
  if (value == null || String(value).trim() === "") return null;
  const number = Number(String(value).replace(/,/g, ""));
  return Number.isFinite(number) ? number : null;
}

function withEnergy(samples, totalEnergy = null) {
  const ordered = [...samples].sort((left, right) => left.at.localeCompare(right.at));
  let energy = 0;
  for (let index = 0; index < ordered.length; index += 1) {
    if (index > 0) {
      const previous = Date.parse(ordered[index - 1].at.replace(" ", "T"));
      const current = Date.parse(ordered[index].at.replace(" ", "T"));
      const hours = (current - previous) / 3600000;
      if (hours > 0 && hours <= 6) {
        energy += ((ordered[index - 1].power + ordered[index].power) / 2) * hours;
      }
    }
    ordered[index].energy = Math.round(energy * 100) / 100;
    ordered[index].power = Math.round(ordered[index].power * 100) / 100;
  }
  if (totalEnergy == null || !ordered.length) return ordered;
  const declared = Math.round(totalEnergy * 100) / 100;
  const integrated = ordered[ordered.length - 1].energy;
  if (integrated > 0) {
    const factor = declared / integrated;
    for (const sample of ordered) sample.energy = Math.round(sample.energy * factor * 100) / 100;
  }
  ordered[ordered.length - 1].energy = declared;
  return ordered;
}

function generationTimes(stepMinutes = 15) {
  const labels = [];
  for (let minute = 6 * 60; minute <= 18 * 60 + 30; minute += stepMinutes) {
    labels.push(`${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`);
  }
  return labels;
}

function parseGenerationWorkbook(buffer) {
  const rows = readWorkbook(buffer);
  if (rows.some((row) => String(row[0] || "").trim().toLowerCase() === "s.no")) return null;
  const headerIndex = rows.findIndex((row) => {
    const keys = row.map(headerKey);
    const hasDate = keys.some((key) => key === "date" || key.endsWith(" date"));
    const times = row.filter((cell) => parseTimeHeader(cell)).length;
    return hasDate && times >= 1;
  });
  if (headerIndex < 0) {
    throw new Error("Use one row per date. Columns are USC No, Date, Total energy, then a time column every 15 minutes from 06:00 to 18:30.");
  }
  const header = rows[headerIndex];
  const keys = header.map(headerKey);
  if (keys.some((key) => key.includes("inverter serial") || key.includes("logger"))) {
    throw new Error("This is the inverter workbook. Use the Inverter generation import.");
  }
  const ucidIndex = keys.findIndex((key) => key === "ucid" || key.includes("usc"));
  const dateIndex = keys.findIndex((key) => key === "date" || key.endsWith(" date"));
  const totalIndex = keys.findIndex((key) => key === "total energy" || key.startsWith("total energy"));
  const times = header
    .map((cell, index) => ({ index, time: parseTimeHeader(cell) }))
    .filter((column) => column.time && column.index !== dateIndex && column.index !== ucidIndex);
  if (!times.length) {
    throw new Error("Add a column for each time of the day. The cell is the generation in kW.");
  }
  const days = [];
  rows.slice(headerIndex + 1).forEach((row, offset) => {
    const ucid = ucidIndex < 0 ? "" : String(row[ucidIndex] ?? "").trim();
    const date = parseDateCell(row[dateIndex]);
    if (!ucid && !date && row.every((cell) => String(cell ?? "").trim() === "")) return;
    const totalEnergy = totalIndex < 0 ? null : cellNumber(row[totalIndex]);
    const samples = [];
    for (const column of times) {
      const power = cellNumber(row[column.index]);
      if (power == null) continue;
      samples.push({ at: `${date} ${column.time}:00`, power });
    }
    days.push({
      line: headerIndex + offset + 2,
      ucid,
      date,
      totalEnergy,
      samples: date ? withEnergy(samples, totalEnergy) : [],
    });
  });
  if (!days.length) throw new Error("The workbook has no date rows.");
  return days;
}

const INVERTER_COLUMNS = [
  "UCID", "Inverter Serial No", "Logger Number", "Capacity", "Date", "Total energy",
  "06:00", "06:15", "06:30", "06:45", "07:00", "07:15", "07:30", "07:45",
  "08:00", "08:15", "08:30", "08:45", "09:00", "09:15", "09:30", "09:45",
  "10:00", "10:15", "10:30", "10:45", "11:00", "11:15", "11:30", "11:45",
  "12:00", "12:15", "12:30", "12:45", "13:00", "13:15", "13:30", "13:45",
  "14:00", "14:15", "14:30", "14:45", "15:00", "15:15", "15:30", "15:45",
  "16:00", "16:15", "16:30", "16:45", "17:00", "17:15", "17:30", "17:45",
  "18:00", "18:15", "18:30",
  "PV1", "PV2", "PV3", "PV4", "PV5", "PV6", "PV7", "PV8", "PV9", "PV10",
  "AC V R", "AC V Y", "AC V B", "AC I R", "AC I Y", "AC I B",
  "Frequency", "Power Factor", "INV Temp",
];

function parseInverterWorkbook(buffer) {
  const rows = readWorkbook(buffer);
  const headerIndex = rows.findIndex((row) => {
    const keys = row.map(headerKey);
    return keys.some((key) => key.includes("inverter serial")) && row.some((cell) => parseTimeHeader(cell));
  });
  if (headerIndex < 0) {
    throw new Error("Use the inverter workbook: UCID, inverter serial, logger, capacity, date, total energy, then 15-minute generation.");
  }
  const header = rows[headerIndex];
  const keys = header.map(headerKey);
  const find = (needles, exclude = []) => keys.findIndex((key) => {
    if (exclude.some((word) => key.includes(word))) return false;
    return needles.some((needle) => key === needle || key.includes(needle));
  });
  const columns = {
    ucid: find(["ucid", "usc"]),
    serial: find(["inverter serial", "serial"]),
    logger: find(["logger"]),
    capacity: find(["capacity"]),
    date: find(["date"]),
    total: find(["total energy"]),
    acVr: find(["ac v r"]),
    acVy: find(["ac v y"]),
    acVb: find(["ac v b"]),
    acIr: find(["ac i r"]),
    acIy: find(["ac i y"]),
    acIb: find(["ac i b"]),
    freq: find(["frequency", "freq"]),
    powerFactor: find(["power factor"]),
    temp: find(["inv temp", "inverter temp"]),
    dcPower: find(["dc power"]),
  };
  const pvFields = new Map();
  keys.forEach((key, index) => {
    const match = key.match(/^pv\s*(\d+)(?:\s+(v|a|kw))?$/);
    if (!match) return;
    const label = `PV${match[1]}`;
    const kind = match[2] === "v" ? "v" : match[2] === "a" ? "a" : "kw";
    const field = pvFields.get(label) || { label };
    field[kind] = index;
    pvFields.set(label, field);
  });
  const times = header
    .map((cell, index) => ({ index, time: parseTimeHeader(cell) }))
    .filter((column) => column.time);
  const cell = (row, index) => (index < 0 ? "" : String(row[index] ?? "").trim());
  const days = [];
  rows.slice(headerIndex + 1).forEach((row, offset) => {
    const ucid = cell(row, columns.ucid);
    const serial = cell(row, columns.serial);
    const date = parseDateCell(cell(row, columns.date));
    if (!ucid && !serial && !date && row.every((item) => String(item ?? "").trim() === "")) return;
    const totalEnergy = columns.total < 0 ? null : cellNumber(cell(row, columns.total));
    const samples = [];
    for (const column of times) {
      const power = cellNumber(row[column.index]);
      if (power == null || !date) continue;
      samples.push({ at: `${date} ${column.time}:00`, power });
    }
    const number = (index) => (index < 0 ? null : cellNumber(cell(row, index)));
    days.push({
      line: headerIndex + offset + 2,
      ucid,
      serial,
      logger: cell(row, columns.logger),
      capacity: Number(String(cell(row, columns.capacity)).replace(/kw/i, "").replace(/,/g, "").trim()),
      date,
      totalEnergy,
      samples: date ? withEnergy(samples, totalEnergy) : [],
      electrical: {
        acVr: number(columns.acVr),
        acVy: number(columns.acVy),
        acVb: number(columns.acVb),
        acIr: number(columns.acIr),
        acIy: number(columns.acIy),
        acIb: number(columns.acIb),
        freq: number(columns.freq),
        powerFactor: number(columns.powerFactor),
        temp: number(columns.temp),
        dcKw: number(columns.dcPower),
        pv: [...pvFields.values()].map((field) => {
          const voltage = field.v == null ? null : cellNumber(row[field.v]);
          const current = field.a == null ? null : cellNumber(row[field.a]);
          const stated = field.kw == null ? null : cellNumber(row[field.kw]);
          if (voltage == null && current == null && stated == null) return null;
          const kw = stated != null ? stated : (voltage != null && current != null ? (voltage * current) / 1000 : 0);
          return { label: field.label, v: voltage || 0, a: current || 0, kw };
        }).filter(Boolean),
      },
    });
  });
  if (!days.length) throw new Error("The inverter workbook has no data rows.");
  return days;
}

export { INVERTER_COLUMNS, generationTimes, parseGenerationWorkbook, parseInverterWorkbook };
