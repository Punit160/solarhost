import { useEffect, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { api, downloadFile, formatDay, formatNumber, formatWhen, queryString } from "../api.js";
import { useAuth } from "../auth.js";
import { Icon } from "../icons.jsx";
import { AnalyticsChart, areaSeries, barSeries } from "../charts.jsx";
import { AlertState, Empty, EnergyBars, Modal, SeverityPill, StatusPill } from "../ui.jsx";

export default function PlantDetail() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const { user } = useAuth();
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [mode, setMode] = useState("");
  const [range, setRange] = useState("day");
  const [date, setDate] = useState(validIso(params.get("date")) || isoToday());
  const [from, setFrom] = useState(shiftIso(-29));
  const [to, setTo] = useState(isoToday());

  function load() {
    setError("");
    api(`/api/plants/${id}${queryString({ date, range, from, to })}`)
      .then(setData)
      .catch((err) => setError(err.message));
  }

  useEffect(() => {
    load();
  }, [id, date, range, from, to]);

  if (error) return <div className="page"><div className="form-error">{error}</div></div>;
  if (!data) return <div className="page"><div className="muted">Loading plant…</div></div>;

  const { plant, devices, alerts, kpis, series, years, daywise, generation, alertTotal, dayReports = [], latestDate, onMaintenance } = data;
  const openAlerts = alerts.filter((alert) => alert.status === "open").length;
  const alertBadge = openAlerts || Number(plant.sheet_alerts || 0);
  const onlineDevices = devices.filter((device) => device.status === "online").length;
  const curvePoints = series || [];

  return (
    <div className="page">
      <section className="hero">
        <div className="hero-copy">
          <h2>
            {plant.name}
            <span className="cap-badge">{formatNumber(plant.capacity_kw, 2)} kW</span>
            <StatusPill status={plant.status} />
          </h2>
          <div className="hero-meta">
            <span>UCID: {plant.ucid}</span>
            <span>{plant.district}</span>
            <span>{plant.inverter_count} Inverter{Number(plant.inverter_count) === 1 ? "" : "s"}</span>
            <span>Commissioning date: {plant.commissioned_on ? formatDay(plant.commissioned_on) : "—"}</span>
          </div>
        </div>
        <div className="hero-actions">
          <a className="navy-btn" href="#daywise">Daywise report</a>
          <Link className="navy-btn" to={`/alerts?plantId=${plant.id}`}>Alerts ({alertBadge})</Link>
          {user.role === "admin" ? (
            <Link className="navy-btn" to={`/plants/${plant.id}/maintenance`}>Maintenance</Link>
          ) : null}
          {user.role === "admin" ? (
            <button type="button" className="navy-btn" onClick={() => setMode("alert")}>Raise alert</button>
          ) : null}
          <Link className="navy-btn" to="/plants">All plants</Link>
        </div>
      </section>

      {user.role === "admin" && onMaintenance ? (
        <div className="notice">
          This site is on maintenance for {formatDay(date)}. Site and inverter generation for this day is 0.
        </div>
      ) : Number(kpis.dayKwh) === 0 && latestDate && latestDate < date ? (
        <div className="notice">
          No generation on {formatDay(date)}. Last day with data is {formatDay(latestDate)}.
          {" "}
          <button type="button" onClick={() => setDate(latestDate)}>Open that day</button>
        </div>
      ) : null}

      {user.role === "admin" && plant.maintenance_state && plant.maintenance_state !== "none" ? (
        <div className="notice">
          Maintenance {plant.maintenance_state}
          {plant.maintenance_from ? ` from ${formatDay(plant.maintenance_from)}` : ""}
          {plant.maintenance_until ? ` until ${formatDay(plant.maintenance_until)}` : ""}.
          {plant.maintenance_note ? ` ${plant.maintenance_note}` : ""}
        </div>
      ) : null}

      {plant.ca_number || plant.location || plant.panels_count ? (
        <section className="panel">
          <h3>Beneficiary details</h3>
          <div className="info-grid">
            <div className="facts">
              <div><span>Beneficiary</span><strong>{plant.name}</strong></div>
              <div><span>Location</span><strong>{plant.location || "—"}</strong></div>
              <div><span>CA number</span><strong>{plant.ca_number || "—"}</strong></div>
              <div><span>USC number</span><strong>{plant.ucid}</strong></div>
              <div><span>District</span><strong>{plant.district}</strong></div>
              <div><span>State</span><strong>{plant.state_name || "—"}</strong></div>
              <div><span>Commissioning date</span><strong>{plant.commissioned_on ? formatDay(plant.commissioned_on) : "—"}</strong></div>
            </div>
            <div className="facts">
              <div><span>Capacity</span><strong>{formatNumber(plant.capacity_kw, 2)} kW</strong></div>
              <div><span>Inverters installed</span><strong>{plant.inverter_layout || plant.inverter_count}</strong></div>
              <div><span>Phase</span><strong>{plant.phase_label || "—"}</strong></div>
              <div><span>Panels</span><strong>{plant.panels_count || "—"} × {plant.panel_watt || "—"} W</strong></div>
              <div><span>MPPTs</span><strong>{plant.mppt_layout || "—"}</strong></div>
              <div><span>Strings</span><strong>{plant.string_count || "—"}</strong></div>
              <div><span>Panels per string</span><strong>{plant.panels_per_string || "—"}</strong></div>
              <div><span>Max DC voltage</span><strong>{plant.max_dc_voltage ? `${plant.max_dc_voltage} V` : "—"}</strong></div>
              <div><span>Output</span><strong>{plant.output_config || "—"}</strong></div>
            </div>
          </div>
        </section>
      ) : null}

      <div className="kpis">
        <Kpi tone="blue" icon="bolt" label="Total energy produced" value={energyText(kpis.totalKwh)} />
        <Kpi tone="green" icon="calendar" label={`Year energy (${kpis.year})`} value={energyText(kpis.yearKwh)} />
        <Kpi tone="amber" icon="calendar" label={`Month energy (${kpis.month})`} value={`${formatNumber(kpis.monthKwh, 2)} kWh`} />
        <Kpi
          tone="red"
          icon="bolt"
          label={date === isoToday() ? "Today energy" : `Day energy (${formatDay(date)})`}
          value={`${formatNumber(kpis.dayKwh, 2)} kWh`}
        />
        <Kpi tone="violet" icon="bolt" label={date === isoToday() ? "Current active power" : `Active power (${formatDay(date)})`} value={`${formatNumber(kpis.activeKw, 2)} kW`} />
        <Kpi tone="green" icon="leaf" label="CO₂ avoided" value={`${formatNumber(kpis.co2Kg)} kg`} />
      </div>

      <section className="panel">
        <div className="panel-title">
          <h3><Icon name="devices" size={16} /> Device hierarchy and inverters ({devices.length})</h3>
          <div className="chip-row">
            <span className="online-count">● {onlineDevices} Online</span>
            <span className="offline-count">● {devices.length - onlineDevices} Offline</span>
          </div>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Device ID</th>
                <th>Model / type</th>
                <th>Capacity</th>
                <th>Communication</th>
                <th>{date === isoToday() ? "Active power" : "Day power"}</th>
                <th>{date === isoToday() ? "Today energy" : "Day energy"}</th>
                <th>Temp</th>
                <th>MPPT</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {devices.map((device) => (
                <tr key={device.id}>
                  <td>
                    <Link className="plant-link" to={`/plants/${plant.id}/devices/${device.id}`}><strong>{device.device_code}</strong></Link>
                    <div className="muted">SN: {device.serial_no}{device.datalogger_sn ? ` · Logger ${device.datalogger_sn}` : ""}</div>
                  </td>
                  <td>{device.model}<div className="muted">{device.phase_system || "3W+N+PE"}</div></td>
                  <td>{formatNumber(device.capacity_kw, 2)} kW</td>
                  <td>
                    <StatusPill status={device.status} />
                    <div className="muted">{device.comm_label || "—"}</div>
                  </td>
                  <td className="kw">{formatNumber(device.active_kw, 2)} kW</td>
                  <td className="kwh">{formatNumber(device.today_kwh, 2)} kWh</td>
                  <td className="temp">{formatNumber(device.temp_c, 1)}°C</td>
                  <td><span className="mppt">{device.mppt_count} MPPTs</span></td>
                  <td className="tabs">
                    <Link to={`/plants/${plant.id}/devices/${device.id}`}>Info</Link>
                    <Link to={`/plants/${plant.id}/devices/${device.id}?tab=history`}>History</Link>
                    <Link to={`/alerts?deviceId=${device.id}`}>Alerts</Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {devices.length === 0 ? <Empty>No inverters imported for this site.</Empty> : null}
        </div>
      </section>

      <section className="panel" id="curve">
        <div className="panel-title">
          <h3><Icon name="reports" size={16} /> Generation and power curve <span className="muted">{range === "day" ? "· plant AC power" : range === "month" ? "· daily generation" : range === "year" ? "· monthly generation" : "· yearly generation"}</span></h3>
          <div className="toolbar">
            <div className="seg">
              {["day", "month", "year", "lifetime"].map((item) => (
                <button key={item} type="button" className={range === item ? "on" : ""} onClick={() => setRange(item)}>
                  {item[0].toUpperCase() + item.slice(1)}
                </button>
              ))}
            </div>
            <button type="button" className="soft" onClick={() => setDate(shiftIso(-1, date))}>Previous day</button>
            <input type="date" value={date} onChange={(event) => setDate(event.target.value)} />
            <button type="button" className="soft" onClick={() => setDate(isoToday())}>Today</button>
            <select
              value={date.slice(0, 4)}
              onChange={(event) => {
                setDate(`${event.target.value}-01-01`);
                setRange("year");
              }}
            >
              {(years?.length ? years : [Number(date.slice(0, 4))]).map((year) => (
                <option key={year}>{year}</option>
              ))}
            </select>
            <button type="button" className="soft" onClick={() => exportSeries(plant.name, curvePoints, range)}>Export</button>
            {range === "day" ? dayReports.map((report) => (
              <button
                key={report.deviceId}
                type="button"
                className="soft"
                onClick={() => downloadFile(`/api/devices/${report.deviceId}/day-data?date=${date}`, report.filename)}
              >
                Excel
              </button>
            )) : null}
          </div>
        </div>
        <AnalyticsChart
          spec={range === "day" ? {
            type: "area",
            series: areaSeries("Power", curvePoints),
            colors: ["#0284c7"],
            yTitle: "Solar power in kW",
            unit: "kW",
          } : {
            type: "bar",
            series: barSeries(
              range === "month" ? "Daily generation (kWh)" : range === "year" ? "Monthly generation (kWh)" : "Yearly generation (kWh)",
              curvePoints,
            ),
            categories: curvePoints.map((point) => point.label),
            colors: [range === "year" ? "#0284c7" : "#10b981"],
            yTitle: "Generation",
            unit: "kWh",
            onSelect: (index, label) => {
              let point = curvePoints[index];
              if (label != null && (!point || String(point.label) !== String(label))) {
                point = curvePoints.find((item) => String(item.label) === String(label)) || point;
              }
              if (!point) return;
              if (range === "month") {
                const day = String(point.key || point.label).padStart(2, "0");
                setDate(`${date.slice(0, 7)}-${day}`);
                setRange("day");
              } else if (range === "year") {
                const month = String(point.key || "").padStart(2, "0");
                if (month === "00") return;
                setDate(`${date.slice(0, 4)}-${month}-01`);
                setRange("month");
              } else if (range === "lifetime") {
                const year = String(point.key || point.label);
                if (!/^\d{4}$/.test(year)) return;
                setDate(`${year}-01-01`);
                setRange("year");
              }
              document.getElementById("curve")?.scrollIntoView({ block: "start" });
            },
          }}
        />
      </section>

      <section className="panel">
        <div className="panel-title">
          <h3><Icon name="alerts" size={16} /> Plant faults and alerts log</h3>
          <Link to={`/alerts?plantId=${plant.id}`}>View all alerts ({alertTotal || alerts.length}) →</Link>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Status</th>
                <th>Severity</th>
                <th>Alarm</th>
                <th>Device</th>
                <th>Opened</th>
                <th>Duration</th>
              </tr>
            </thead>
            <tbody>
              {alerts.map((alert) => (
                <tr key={alert.id}>
                  <td><AlertState status={alert.status} /></td>
                  <td><SeverityPill severity={alert.severity} /></td>
                  <td>
                    <strong>{alert.title}</strong>
                    <div className="muted">{alert.description}</div>
                  </td>
                  <td>{alert.device_code || "—"}</td>
                  <td>{formatWhen(alert.opened_at)}</td>
                  <td>{alert.duration}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {alerts.length === 0 ? (
            <Empty>
              {Number(plant.sheet_alerts)
                ? `The site sheet lists ${plant.sheet_alerts} alerts. Individual alarms show here after they are raised.`
                : "No alerts on this site."}
            </Empty>
          ) : null}
        </div>
      </section>

      <section className="panel" id="daywise">
        <div className="panel-title">
          <h3>Daywise generation</h3>
          <span className="muted">{formatDay(from)} to {formatDay(to)}</span>
        </div>
        {generation ? (
          <div className="chip-row" style={{ padding: "0 12px 8px" }}>
            <span className="chip sum">Total <b>{formatNumber(generation.totalKwh, 2)} kWh</b></span>
            <span className="chip avg">Average / day <b>{formatNumber(generation.avgKwh, 2)} kWh</b></span>
            <span className="chip peak">Peak day <b>{formatNumber(generation.peakKwh, 2)} kWh</b></span>
            <span className="chip">{generation.days} days</span>
            <span className="chip dc">CO₂ <b>{formatNumber(generation.co2Kg, 2)} kg</b></span>
          </div>
        ) : null}
        <form className="filters" onSubmit={(event) => event.preventDefault()}>
          <button type="button" className="soft" onClick={() => { setFrom(shiftIso(-6)); setTo(isoToday()); }}>Last 7 days</button>
          <button type="button" className="soft" onClick={() => { setFrom(shiftIso(-29)); setTo(isoToday()); }}>Last 30 days</button>
          <label>From<input type="date" value={from} onChange={(event) => setFrom(event.target.value)} /></label>
          <label>To<input type="date" value={to} onChange={(event) => setTo(event.target.value)} /></label>
        </form>
        <EnergyBars rows={daywise} />
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>Day energy</th>
                <th>Total energy</th>
                <th>Day CO₂</th>
                <th>Total CO₂</th>
                <th>Sun hours</th>
              </tr>
            </thead>
            <tbody>
              {daywise.map((day) => (
                <tr key={day.date}>
                  <td><button type="button" className="soft" onClick={() => { setDate(String(day.date).slice(0, 10)); setRange("day"); document.getElementById("curve")?.scrollIntoView({ block: "start" }); }}>{formatDay(day.date)}</button></td>
                  <td className="kwh">{formatNumber(day.energyKwh, 2)} kWh</td>
                  <td>{formatNumber(day.totalKwh, 2)} kWh</td>
                  <td>{formatNumber(day.dayCo2, 2)} kg</td>
                  <td>{formatNumber(day.totalCo2, 2)} kg</td>
                  <td className="hrs">{formatNumber(day.sunHours, 1)} h</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {mode === "alert" ? (
        <AlertModal
          plant={plant}
          onClose={() => setMode("")}
          onDone={() => { setMode(""); load(); }}
        />
      ) : null}
    </div>
  );
}

function energyText(kwh) {
  const value = Number(kwh || 0);
  if (value >= 1000) return `${formatNumber(value / 1000, 2)} MWh`;
  return `${formatNumber(value, 2)} kWh`;
}

function validIso(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value || "") ? value : "";
}

function isoToday() {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function shiftIso(days, from = isoToday()) {
  const date = new Date(`${from}T00:00:00`);
  date.setDate(date.getDate() + days);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function Kpi({ tone, icon, label, value }) {
  const parts = String(value).split(" ");
  const unit = parts.length > 1 ? parts.pop() : "";
  return (
    <article className={`kpi ${tone}`}>
      <span className="kpi-ico"><Icon name={icon} size={18} stroke={2.2} /></span>
      <strong>{parts.join(" ")}{unit ? <small>{unit}</small> : null}</strong>
      <span className="kpi-label">{label}</span>
    </article>
  );
}

function exportSeries(name, points, range) {
  const lines = ["Label,Value", ...points.map((point) => `${point.label},${point.value}`)];
  const blob = new Blob([lines.join("\n")], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${name}-${range}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

function AlertModal({ plant, onClose, onDone }) {
  const [severity, setSeverity] = useState("MEDIUM");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("/api/alerts", {
        method: "POST",
        body: JSON.stringify({ plantId: plant.id, severity, title, description }),
      });
      onDone();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={`Raise alert · ${plant.name}`} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <label>
          Severity
          <select value={severity} onChange={(event) => setSeverity(event.target.value)}>
            <option>LOW</option>
            <option>MEDIUM</option>
            <option>HIGH</option>
            <option>CRITICAL</option>
          </select>
        </label>
        <label>
          Alarm title
          <input value={title} onChange={(event) => setTitle(event.target.value)} required />
        </label>
        <label>
          Description
          <textarea value={description} onChange={(event) => setDescription(event.target.value)} required />
        </label>
        {error ? <div className="form-error">{error}</div> : null}
        <button className="primary" type="submit" disabled={busy}>{busy ? "Saving…" : "Save alert"}</button>
      </form>
    </Modal>
  );
}

