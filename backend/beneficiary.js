import { canonicalDistrict } from "./districts.js";
import { readWorkbook } from "./xlsx.js";

const BENEFICIARY_COLUMNS = [
  "Plant Unique ID (USC No)",
  "Ben_Details",
  "Location",
  "CA NUMBER",
  "District",
  "Capacity",
  "no of inv installed",
  "PHASE",
  "Panels_Count",
  "PanelWat",
  "MPPTS",
  "Strings",
  "Each String Panels",
  "Inverter Max Input DC Voltage",
  "Divice ID or Inverter No",
  "Datalogger_No",
  "Out_Config",
  "Date_Inst",
  "State",
  "DC Voltage",
  "DC Current",
  "DC Power",
  "AC V R",
  "AC V Y",
  "AC V B",
  "AC I R",
  "AC I Y",
  "AC I B",
  "Frequency",
  "Power Factor",
  "INV Temp",
  "SIM Number",
  "Firmware version",
  "DSP version",
  "DSP2 version",
  "ARM version",
];

function headerKey(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function columnIndex(headers, ...needles) {
  return findColumn(headers, needles);
}

function findColumn(headers, needles, exclude = []) {
  return headers.findIndex((header) => {
    if (exclude.some((word) => header.includes(word))) return false;
    return needles.some((needle) => header === needle || header.includes(needle));
  });
}

function optionalNumber(value) {
  const text = String(value ?? "").trim().replace(/,/g, "");
  if (!text) return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

function splitList(value) {
  return String(value || "").split(",").map((item) => item.trim()).filter(Boolean);
}

function kilowattList(value) {
  return [...String(value || "").matchAll(/(\d+(?:\.\d+)?)\s*kw/gi)].map((match) => Number(match[1]));
}

function excelDate(value) {
  const text = String(value ?? "").trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10);
  const slash = text.match(/^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/);
  if (slash) {
    const day = Number(slash[1]);
    const month = Number(slash[2]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${slash[3]}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    }
  }
  const named = text.match(/^(\d{1,2})\s+([A-Za-z]{3,})\s+(\d{4})$/);
  if (named) {
    const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
    const month = months.indexOf(named[2].slice(0, 3).toLowerCase());
    if (month >= 0) {
      return `${named[3]}-${String(month + 1).padStart(2, "0")}-${String(Number(named[1])).padStart(2, "0")}`;
    }
  }
  const serial = Number(text);
  if (!Number.isFinite(serial) || serial < 20000 || serial > 80000) return "";
  const whole = Math.floor(serial + 1e-6);
  return new Date(Date.UTC(1899, 11, 30) + whole * 86400000).toISOString().slice(0, 10);
}

function portalDay(iso) {
  const [year, month, day] = String(iso).slice(0, 10).split("-");
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  if (!year || !month || !day) return "";
  return `${Number(day)} ${months[Number(month) - 1]} ${year}`;
}

function clockLabel(hour, minute) {
  const suffix = hour >= 12 ? "pm" : "am";
  const shown = hour % 12 || 12;
  return `${shown}:${String(minute).padStart(2, "0")} ${suffix}`;
}

function sheetStamp(value) {
  const text = String(value ?? "").trim();
  if (!text) return "";
  if (/^\d+(\.\d+)?$/.test(text)) {
    const serial = Number(text);
    if (serial >= 20000 && serial <= 80000) {
      const whole = Math.floor(serial + 1e-6);
      const fraction = Math.max(0, serial - whole);
      const iso = new Date(Date.UTC(1899, 11, 30) + whole * 86400000).toISOString().slice(0, 10);
      const minutes = Math.round(fraction * 24 * 60);
      if (minutes <= 0) return portalDay(iso);
      const hour = Math.floor(minutes / 60) % 24;
      return `${portalDay(iso)}, ${clockLabel(hour, minutes % 60)}`;
    }
  }
  const iso = text.match(/^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}):(\d{2}))?/);
  if (iso) {
    const day = portalDay(iso[1]);
    if (!iso[2] || (iso[2] === "00" && iso[3] === "00")) return day;
    return `${day}, ${clockLabel(Number(iso[2]), Number(iso[3]))}`;
  }
  return text;
}

function mpptCount(value) {
  const text = String(value || "").trim();
  if (!/^\d+$/.test(text)) return 2;
  return Math.min(12, Math.max(1, Number(text)));
}

function parseBeneficiarySheet(rows) {
  const headerIndex = rows.findIndex((row) => row.some((cell) => /usc|ben_details|beneficiary/i.test(String(cell))));
  if (headerIndex < 0) throw new Error("The workbook needs the beneficiary header row.");
  const headers = rows[headerIndex].map(headerKey);
  const columns = {
    ucid: columnIndex(headers, "usc", "plant unique id", "ucid"),
    name: columnIndex(headers, "ben details", "beneficiary", "name"),
    location: columnIndex(headers, "location"),
    ca: columnIndex(headers, "ca number", "ca no"),
    district: columnIndex(headers, "district"),
    capacity: columnIndex(headers, "capacity"),
    inverters: columnIndex(headers, "no of inv", "inv installed"),
    phase: columnIndex(headers, "phase"),
    panels: columnIndex(headers, "panels count", "panel count"),
    watt: columnIndex(headers, "panelwat", "panel wat", "panel watt"),
    mppts: columnIndex(headers, "mppts", "mppt"),
    strings: columnIndex(headers, "strings"),
    perString: columnIndex(headers, "each string"),
    maxDc: findColumn(headers, ["max input", "inverter max"]),
    dcV: findColumn(headers, ["dc voltage", "dc v"], ["max"]),
    dcI: findColumn(headers, ["dc current", "dc i"], ["max"]),
    dcKw: findColumn(headers, ["dc power", "dc kw"], ["max"]),
    acVr: findColumn(headers, ["ac v r", "ac voltage r"]),
    acVy: findColumn(headers, ["ac v y", "ac voltage y"]),
    acVb: findColumn(headers, ["ac v b", "ac voltage b"]),
    acIr: findColumn(headers, ["ac i r", "ac current r"]),
    acIy: findColumn(headers, ["ac i y", "ac current y"]),
    acIb: findColumn(headers, ["ac i b", "ac current b"]),
    freq: findColumn(headers, ["frequency", "freq"]),
    powerFactor: findColumn(headers, ["power factor"]),
    temp: findColumn(headers, ["inv temp", "inverter temp", "temperature"]),
    sim: findColumn(headers, ["sim"]),
    firmware: findColumn(headers, ["firmware"]),
    dsp2: findColumn(headers, ["dsp2"]),
    dsp: findColumn(headers, ["dsp version", "dsp "], ["dsp2"]),
    arm: findColumn(headers, ["arm version", "arm"]),
    devices: columnIndex(headers, "divice", "device id", "inverter no"),
    loggers: columnIndex(headers, "datalogger"),
    output: columnIndex(headers, "out config"),
    installed: columnIndex(headers, "date inst", "commissioning", "commissioned"),
    state: columnIndex(headers, "state"),
  };
  if (columns.ucid < 0 || columns.name < 0 || columns.district < 0 || columns.capacity < 0) {
    throw new Error("USC number, beneficiary, district, and capacity columns are required.");
  }
  const cell = (row, index) => (index < 0 ? "" : String(row[index] ?? "").trim());
  return rows.slice(headerIndex + 1).map((row, offset) => {
    const layout = cell(row, columns.inverters);
    const deviceIds = splitList(cell(row, columns.devices));
    return {
      line: headerIndex + offset + 2,
      ucid: cell(row, columns.ucid),
      name: cell(row, columns.name),
      location: cell(row, columns.location),
      caNumber: cell(row, columns.ca),
      district: cell(row, columns.district),
      capacity: Number(String(cell(row, columns.capacity)).replace(/,/g, "")),
      inverterLayout: layout,
      phase: cell(row, columns.phase),
      panels: cell(row, columns.panels),
      panelWatt: cell(row, columns.watt),
      mppts: cell(row, columns.mppts),
      strings: cell(row, columns.strings),
      perString: cell(row, columns.perString),
      maxDc: cell(row, columns.maxDc),
      deviceIds,
      loggers: splitList(cell(row, columns.loggers)),
      sizes: kilowattList(layout),
      output: cell(row, columns.output),
      installed: excelDate(cell(row, columns.installed)),
      state: cell(row, columns.state) || "BIHAR",
      electrical: {
        dcV: optionalNumber(cell(row, columns.dcV)),
        dcI: optionalNumber(cell(row, columns.dcI)),
        dcKw: optionalNumber(cell(row, columns.dcKw)),
        acVr: optionalNumber(cell(row, columns.acVr)),
        acVy: optionalNumber(cell(row, columns.acVy)),
        acVb: optionalNumber(cell(row, columns.acVb)),
        acIr: optionalNumber(cell(row, columns.acIr)),
        acIy: optionalNumber(cell(row, columns.acIy)),
        acIb: optionalNumber(cell(row, columns.acIb)),
        freq: optionalNumber(cell(row, columns.freq)),
        powerFactor: optionalNumber(cell(row, columns.powerFactor)),
        temp: optionalNumber(cell(row, columns.temp)),
        sim: cell(row, columns.sim),
        firmware: cell(row, columns.firmware),
        dsp: cell(row, columns.dsp),
        dsp2: cell(row, columns.dsp2),
        arm: cell(row, columns.arm),
      },
    };
  }).filter((row) => row.ucid || row.name);
}

function parseBeneficiaryWorkbook(buffer) {
  return parseBeneficiarySheet(readWorkbook(buffer));
}

function devicePlan(row) {
  const count = Math.max(row.deviceIds.length, row.sizes.length, 1);
  const ids = row.deviceIds.length ? row.deviceIds : [`D${row.ucid}`];
  return ids.map((code, index) => {
    const sized = row.sizes.length === ids.length ? row.sizes[index] : 0;
    const capacity = sized || (ids.length === 1 ? row.capacity : Number((row.capacity / ids.length).toFixed(2)));
    return {
      code,
      logger: row.loggers[index] || "",
      capacity,
      mppt: mpptCount(row.mppts),
    };
  }).slice(0, count);
}

function districtOf(row) {
  return canonicalDistrict(row.district) || canonicalDistrict(row.location);
}

const DASHBOARD_COLUMNS = [
  "UCID", "Site Name", "LOCATION", "CA NUMBER", "District", "Capacity", "Status", "Commissioning date", "Today KWh", "Total KWh/MWh", "Alerts", "Last Update",
];

function parseDashboardWorkbook(buffer) {
  const rows = readWorkbook(buffer);
  const headerIndex = rows.findIndex((row) => {
    const keys = row.map(headerKey);
    return keys.some((key) => key === "ucid" || key.includes("usc") || key.includes("site name"));
  });
  if (headerIndex < 0) throw new Error("The site workbook needs a UCID column.");
  const headers = rows[headerIndex].map(headerKey);
  const columns = {
    ucid: findColumn(headers, ["ucid", "usc"]),
    name: findColumn(headers, ["site name", "name"]),
    location: findColumn(headers, ["location"]),
    caNumber: findColumn(headers, ["ca number", "ca no"]),
    district: findColumn(headers, ["district"]),
    capacity: findColumn(headers, ["capacity"]),
    status: findColumn(headers, ["status"]),
    commissioned: findColumn(headers, ["commissioning", "date inst", "installed"]),
    today: findColumn(headers, ["today kwh", "today"]),
    total: findColumn(headers, ["total kwh", "total"]),
    alerts: findColumn(headers, ["alerts"]),
    updated: findColumn(headers, ["last update", "updated"]),
  };
  if (columns.ucid < 0) throw new Error("The site workbook needs a UCID column.");
  const cell = (row, index) => (index < 0 ? "" : String(row[index] ?? "").trim());
  return rows.slice(headerIndex + 1).map((row, offset) => {
    const capacityText = cell(row, columns.capacity).replace(/kw/i, "").replace(/,/g, "").trim();
    const commissionedText = cell(row, columns.commissioned);
    const statusText = cell(row, columns.status);
    return {
      line: headerIndex + offset + 2,
      ucid: cell(row, columns.ucid),
      name: cell(row, columns.name),
      location: cell(row, columns.location),
      caNumber: cell(row, columns.caNumber),
      district: cell(row, columns.district),
      capacityText,
      capacity: capacityText === "" ? null : Number(capacityText),
      status: statusText ? (/off/i.test(statusText) ? "offline" : "online") : "",
      commissionedText,
      commissioned: commissionedText ? (excelDate(commissionedText) || null) : null,
      todayKwh: optionalNumber(cell(row, columns.today)),
      totalText: cell(row, columns.total),
      alerts: optionalNumber(cell(row, columns.alerts)),
      updated: sheetStamp(cell(row, columns.updated)),
      dashboard: true,
    };
  }).filter((row) => row.ucid || row.name);
}

export {
  BENEFICIARY_COLUMNS,
  DASHBOARD_COLUMNS,
  devicePlan,
  districtOf,
  parseBeneficiaryWorkbook,
  parseDashboardWorkbook,
  sheetStamp,
};
