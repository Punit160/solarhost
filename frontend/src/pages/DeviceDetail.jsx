import { useEffect, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { api, downloadFile, formatNumber, queryString } from "../api.js";
import { useAuth } from "../auth.js";
import { Icon } from "../icons.jsx";
import { AnalyticsChart, areaSeries } from "../charts.jsx";
import { Empty, StatusPill } from "../ui.jsx";

function shown(live, stored) {
  const value = Number(live);
  if (live == null || !Number.isFinite(value) || value === 0) return stored;
  return live;
}

const METRICS = [
  { id: "ac", label: "AC data" },
  { id: "dcv", label: "DC voltage" },
  { id: "dca", label: "DC current" },
  { id: "power", label: "DC & AC power" },
];

export default function DeviceDetail() {
  const { id, deviceId } = useParams();
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") || "details";
  const [date, setDate] = useState(isoToday());
  const [detail, setDetail] = useState(null);
  const [history, setHistory] = useState(null);
  const [alerts, setAlerts] = useState(null);
  const [range, setRange] = useState("day");
  const [metric, setMetric] = useState("ac");
  const [error, setError] = useState("");

  useEffect(() => {
    api(`/api/devices/${deviceId}${queryString({ date })}`)
      .then(setDetail)
      .catch((err) => setError(err.message));
  }, [deviceId, date]);

  useEffect(() => {
    if (tab !== "history") return;
    api(`/api/devices/${deviceId}/history${queryString({ date, range, metric })}`)
      .then(setHistory)
      .catch((err) => setError(err.message));
  }, [tab, deviceId, date, range, metric]);

  useEffect(() => {
    if (tab !== "alerts") return;
    api(`/api/alerts${queryString({ deviceId, pageSize: 50 })}`)
      .then(setAlerts)
      .catch((err) => setError(err.message));
  }, [tab, deviceId]);

  if (error) return <div className="page"><div className="form-error">{error}</div></div>;
  if (!detail) return <div className="page"><div className="muted">Loading inverter…</div></div>;

  const { device, channels, latest, series, openAlerts, onMaintenance } = detail;
  const pv = channels.filter((channel) => channel.kind === "pv");
  const phases = channels.filter((channel) => channel.kind === "phase");
  const unit = metric === "dcv" ? "V" : metric === "dca" ? "A" : "kW";

  function openTab(next) {
    const search = new URLSearchParams(params);
    if (next === "details") search.delete("tab");
    else search.set("tab", next);
    setParams(search);
  }

  return (
    <div className="page">
      <section className="hero">
        <div className="hero-copy">
          <h2>
            Inverter: {device.device_code}
            <StatusPill status={device.status} />
          </h2>
          <div className="hero-meta">
            <span>{device.plant_name}</span>
            <span>{device.district}</span>
            <span>UCID: {device.ucid}</span>
            {latest ? <span>System time: {String(latest.logged_at).replace("T", " ")}</span> : null}
          </div>
        </div>
        <div className="hero-actions">
          <Link className="navy-btn" to="/plants">Plants</Link>
          <Link className="navy-btn" to={`/plants/${id}`}>{device.plant_name}</Link>
        </div>
      </section>

      <div className="seg">
        <button type="button" className={tab === "details" ? "on" : ""} onClick={() => openTab("details")}>Details</button>
        <button type="button" className={tab === "history" ? "on" : ""} onClick={() => openTab("history")}>Historical data</button>
        <button type="button" className={tab === "alerts" ? "on" : ""} onClick={() => openTab("alerts")}>Alerts {openAlerts}</button>
      </div>

      {tab === "details" ? (
        <>
          <div className="info-grid">
            <section className="panel">
              <h3>Basic information</h3>
              <div className="facts">
                <div><span>SN (serial number)</span><strong>{device.serial_no}</strong></div>
                <div><span>Inverter type</span><strong>{device.model}</strong></div>
                <div><span>Three-phase system</span><strong>{device.phase_system || "3W+N+PE"}</strong></div>
                <div><span>Rated capacity</span><strong>{formatNumber(device.capacity_kw, 1)} kW</strong></div>
                <div><span>Grid standard</span><strong>{device.grid_standard || "Local"}</strong></div>
                <div><span>Input mode</span><strong>{device.input_mode || "—"}</strong></div>
                <div><span>Datalogger serial no</span><strong>{device.datalogger_sn || "—"}</strong></div>
                <div><span>SIM number</span><strong>{device.sim_number || "—"}</strong></div>
                <div><span>Connected plant</span><strong>{device.plant_name} ({device.district})</strong></div>
              </div>
            </section>
            <section className="panel">
              <h3>Version information</h3>
              <div className="facts">
                <div><span>DSP2 version</span><strong>{device.dsp2_version || "—"}</strong></div>
                <div><span>DSP version</span><strong>{device.dsp_version || "—"}</strong></div>
                <div><span>ARM version</span><strong>{device.arm_version || "—"}</strong></div>
                <div><span>Firmware version</span><strong>{device.firmware_version || "—"}</strong></div>
                <div><span>Upgrade flag</span><strong>{device.upgrade_flag || "0"}</strong></div>
                <div><span>Device status</span><strong>{device.comm_label || device.status}</strong></div>
              </div>
            </section>
          </div>

          {user.role === "admin" && onMaintenance ? (
            <div className="notice">This inverter is on maintenance for this date. Generation for the day is 0.</div>
          ) : null}
          <section className="panel">
            <div className="panel-title">
              <h3><Icon name="reports" size={16} /> PV power production curve</h3>
              <div className="toolbar">
                <button type="button" className="soft" onClick={() => setDate(shiftIso(-1, date))}>Previous day</button>
                <input type="date" value={date} onChange={(event) => setDate(event.target.value)} />
              </div>
            </div>
            <AnalyticsChart
              spec={{
                type: "area",
                series: [
                  ...areaSeries("AC Active Power (kW)", series || []),
                  ...areaSeries("DC Total Power (kW)", series || [], "secondary"),
                ],
                colors: ["#0284c7", "#10b981"],
                yTitle: "Power in kW",
                unit: "kW",
              }}
            />
          </section>

          <section className="panel">
            <h3>Live electrical telemetry and channel monitoring</h3>
            <div className="live-row">
              <span>Active AC: {formatNumber(shown(latest?.power_kw, device.active_kw), 2)} kW</span>
              <span>Total DC: {formatNumber(shown(latest?.dc_kw, device.dc_kw), 2)} kW</span>
              <span>Freq: {formatNumber(shown(latest?.frequency_hz, device.frequency_hz), 2)} Hz</span>
              <span>PF: {formatNumber(device.power_factor || 0.99, 2)}</span>
              <span>Temp: {formatNumber(shown(latest?.temp_c, device.temp_c), 1)}°C</span>
            </div>
            <h3>DC inputs (MPPT string channels)</h3>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr><th>Channel</th><th>Voltage (V)</th><th>Current (A)</th><th>DC power (kW)</th></tr>
                </thead>
                <tbody>
                  {pv.map((channel) => (
                    <tr key={channel.label}>
                      <td>{channel.label}</td>
                      <td>{formatNumber(channel.voltage_v, 2)} V</td>
                      <td>{formatNumber(channel.current_a, 2)} A</td>
                      <td className="kw">{formatNumber(channel.power_kw, 2)} kW</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {pv.length === 0 ? <Empty>No MPPT channels recorded.</Empty> : null}
            </div>
            <h3>AC grid output (three-phase)</h3>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr><th>Phase</th><th>Voltage (V)</th><th>Current (A)</th><th>Frequency (Hz)</th></tr>
                </thead>
                <tbody>
                  {phases.map((channel) => (
                    <tr key={channel.label}>
                      <td>{channel.label} phase</td>
                      <td>{formatNumber(channel.voltage_v, 2)} V</td>
                      <td>{formatNumber(channel.current_a, 2)} A</td>
                      <td>{formatNumber(channel.frequency_hz, 2)} Hz</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      ) : null}

      {tab === "history" ? (
        <>
        {user.role === "admin" && history?.onMaintenance ? (
          <div className="notice">This date is a maintenance day. Inverter generation is 0.</div>
        ) : null}
        <section className="panel">
          <div className="panel-title">
            <h3>Historical data {history && range === "day" ? `(${history.dayReport?.rows?.length || 0})` : ""}</h3>
            <div className="toolbar">
              {range === "day" && history?.dayReport ? (
                <button type="button" className="soft" onClick={() => downloadFile(`/api/devices/${deviceId}/day-data?date=${date}`, history.dayReport.filename)}>
                  Excel
                </button>
              ) : null}
              <div className="seg">
                {["day", "week", "month", "year"].map((item) => (
                  <button key={item} type="button" className={range === item ? "on" : ""} onClick={() => setRange(item)}>
                    {item[0].toUpperCase() + item.slice(1)}
                  </button>
                ))}
              </div>
              <div className="seg">
                {METRICS.map((item) => (
                  <button key={item.id} type="button" className={metric === item.id ? "on" : ""} onClick={() => setMetric(item.id)}>
                    {item.label}
                  </button>
                ))}
              </div>
              <button type="button" className="soft" onClick={() => setDate(shiftIso(-1, date))}>Previous</button>
              <input type="date" value={date} onChange={(event) => setDate(event.target.value)} />
              <button type="button" className="soft" onClick={() => setDate(shiftIso(1, date))}>Next</button>
            </div>
          </div>
          {history ? (
            <AnalyticsChart
              spec={history.axis === "datetime" && history.chartSeries?.length ? {
                type: "line",
                axis: "datetime",
                curve: "straight",
                series: history.chartSeries,
                colors: history.colors,
                yAxes: history.yAxes,
              } : history.chartSeries?.length ? {
                type: "area",
                series: history.chartSeries,
                colors: ["#0284c7", "#10b981", "#f59e0b", "#8b5cf6", "#ef4444"],
                yTitle: metric === "dcv" ? "DC voltage" : metric === "dca" ? "DC current" : "Power",
                unit,
              } : {
                type: "bar",
                series: [{ name: metric === "dcv" ? "DC voltage" : metric === "dca" ? "DC current" : "AC power", data: history.points.map((point) => point.value) }],
                categories: history.points.map((point) => point.label),
                colors: ["#0284c7"],
                yTitle: metric === "dcv" ? "DC voltage" : metric === "dca" ? "DC current" : "Power",
                unit,
              }}
            />
          ) : <p className="muted">Loading history…</p>}
          {range === "day" || range === "week" ? null : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Active power</th>
                  <th>AC energy</th>
                  <th>DC power</th>
                  <th>Temp</th>
                  <th>Samples</th>
                </tr>
              </thead>
              <tbody>
                {history?.rows?.map((row) => (
                  <tr key={row.time}>
                    <td>{row.time}</td>
                    <td className="kw">{formatNumber(row.powerKw, 2)} kW</td>
                    <td className="kwh">{formatNumber(row.energyKwh, 2)} kWh</td>
                    <td>{formatNumber(row.dcKw, 2)} kW</td>
                    <td className="temp">{formatNumber(row.tempC, 1)}°C</td>
                    <td>{row.samples}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {history && history.rows.length === 0 ? <Empty>No telemetry in this range.</Empty> : null}
          </div>
          )}
        </section>
        </>
      ) : null}

      {tab === "alerts" ? (
        <section className="panel">
          <h3>Inverter alerts</h3>
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>Status</th><th>Severity</th><th>Alarm</th><th>Description</th><th>Opened</th><th>Duration</th></tr>
              </thead>
              <tbody>
                {alerts?.alerts?.map((alert) => (
                  <tr key={alert.id}>
                    <td>{alert.status}</td>
                    <td>{alert.severity}</td>
                    <td>{alert.title}</td>
                    <td>{alert.description}</td>
                    <td>{alert.opened_at}</td>
                    <td>{alert.duration}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {alerts && alerts.alerts.length === 0 ? <Empty>No alerts for this inverter.</Empty> : null}
          </div>
        </section>
      ) : null}
    </div>
  );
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
