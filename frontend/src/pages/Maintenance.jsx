import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api, formatDay, formatWhen } from "../api.js";
import { useAuth } from "../auth.js";
import { Empty } from "../ui.jsx";

const REASONS = [
  ["scheduled_maintenance", "Scheduled maintenance"],
  ["inverter_replacement", "Inverter replacement"],
  ["grid_shutdown", "Grid shutdown"],
  ["site_issue", "Site issue"],
  ["weather", "Weather"],
  ["other", "Other"],
];

export default function Maintenance() {
  const { id } = useParams();
  const { user } = useAuth();
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [from, setFrom] = useState(isoToday());
  const [until, setUntil] = useState(isoToday());
  const [reason, setReason] = useState("scheduled_maintenance");
  const [note, setNote] = useState("");
  const [state, setState] = useState("active");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  function load() {
    api(`/api/plants/${id}`).then(setData).catch((err) => setError(err.message));
  }

  useEffect(() => {
    load();
  }, [id]);

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await api(`/api/plants/${id}/maintenance`, {
        method: "POST",
        body: JSON.stringify({ state, reason, note, from, until }),
      });
      setNote("");
      setMessage(state === "none" ? "Maintenance cleared." : "Maintenance window recorded.");
      load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function removeLog(logId) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await api(`/api/plants/${id}/maintenance/${logId}`, { method: "DELETE" });
      setMessage("Maintenance window removed. Generation for those dates is shown again.");
      load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (!data && !error) return <div className="page"><div className="muted">Loading maintenance…</div></div>;
  const plant = data?.plant;
  const logs = data?.maintenanceLogs || [];

  return (
    <div className="page">
      <section className="hero">
        <div className="hero-copy">
          <h2>Maintenance and downtime</h2>
          <div className="hero-meta">
            {plant ? <span>{plant.name}</span> : null}
            {plant ? <span>{plant.district}</span> : null}
            <span>A maintenance window sets site and inverter generation to zero for every date in the range.</span>
          </div>
        </div>
        <div className="hero-actions">
          <Link className="navy-btn" to={`/plants/${id}`}>Plant overview</Link>
          <Link className="navy-btn" to={`/alerts?plantId=${id}`}>View alerts</Link>
          <Link className="navy-btn" to="/plants">All plants</Link>
        </div>
      </section>
      {error ? <div className="form-error">{error}</div> : null}
      {message ? <div className="notice">{message}</div> : null}
      <div className="info-grid">
        <section className="panel">
          <h3>Log maintenance window</h3>
          {user.role === "admin" ? (
            <form className="stack" onSubmit={submit} style={{ padding: "0 12px 16px" }}>
              <label>
                State
                <select value={state} onChange={(event) => setState(event.target.value)}>
                  <option value="active">Active now</option>
                  <option value="scheduled">Scheduled</option>
                  <option value="none">Clear current flag</option>
                </select>
              </label>
              <label>
                From date
                <input type="date" value={from} onChange={(event) => setFrom(event.target.value)} required={state !== "none"} />
              </label>
              <label>
                To date
                <input type="date" value={until} onChange={(event) => setUntil(event.target.value)} required={state !== "none"} />
              </label>
              <label>
                Operational reason
                <select value={reason} onChange={(event) => setReason(event.target.value)}>
                  {REASONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
              <label>
                Notes
                <textarea value={note} onChange={(event) => setNote(event.target.value)} placeholder="Work order, technician remarks, grid cut, or parts replaced" />
              </label>
              <button className="primary" type="submit" disabled={busy}>{busy ? "Saving…" : "Record maintenance window"}</button>
            </form>
          ) : (
            <p className="muted" style={{ padding: "0 12px 16px" }}>Only an admin can record a maintenance window.</p>
          )}
        </section>
        <section className="panel">
          <h3>Maintenance history</h3>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Window</th>
                  <th>Reason</th>
                  <th>Logged by</th>
                  <th>Notes</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {logs.map((log) => (
                  <tr key={log.id}>
                    <td>{formatDay(log.from_date)} – {formatDay(log.to_date)}</td>
                    <td>{REASONS.find(([value]) => value === log.reason)?.[1] || log.reason}</td>
                    <td>{log.logged_by_name || "—"}<div className="muted">{formatWhen(log.created_at)}</div></td>
                    <td>{log.note || "—"}</td>
                    <td>
                      {user.role === "admin" ? (
                        <button type="button" className="soft" onClick={() => removeLog(log.id)}>Remove</button>
                      ) : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {logs.length === 0 ? <Empty>No maintenance records for this plant.</Empty> : null}
          </div>
        </section>
      </div>
    </div>
  );
}

function isoToday() {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
