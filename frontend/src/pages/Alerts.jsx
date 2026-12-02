import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api, formatNumber, formatWhen, queryString } from "../api.js";
import { useAuth } from "../auth.js";
import { Icon } from "../icons.jsx";
import { AlertState, Banner, Empty, Modal, Pager, SeverityPill, Stats } from "../ui.jsx";

export default function Alerts() {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const plantId = params.get("plantId") || "";
  const deviceId = params.get("deviceId") || "";
  const [districts, setDistricts] = useState([]);
  const [plants, setPlants] = useState([]);
  const [district, setDistrict] = useState(user.role === "district" ? user.district : "all");
  const [status, setStatus] = useState("all");
  const [severity, setSeverity] = useState("all");
  const [draft, setDraft] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [summary, setSummary] = useState(null);
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);

  useEffect(() => {
    api("/api/meta").then((result) => setDistricts(result.districts)).catch((err) => setError(err.message));
    api("/api/plants/options").then((result) => setPlants(result.plants)).catch(() => {});
  }, []);

  useEffect(() => {
    api(`/api/alerts/summary${queryString({ district, plantId, deviceId })}`).then(setSummary).catch((err) => setError(err.message));
  }, [district, plantId, deviceId]);

  useEffect(() => {
    api(`/api/alerts${queryString({ district, status, severity, q: search, page, plantId, deviceId })}`)
      .then(setData)
      .catch((err) => setError(err.message));
  }, [district, status, severity, search, page, plantId, deviceId]);

  async function closeAlert(id) {
    await api(`/api/alerts/${id}`, { method: "PATCH", body: JSON.stringify({ status: "closed" }) });
    setData(null);
    const [nextSummary, nextData] = await Promise.all([
      api(`/api/alerts/summary${queryString({ district, plantId, deviceId })}`),
      api(`/api/alerts${queryString({ district, status, severity, q: search, page, plantId, deviceId })}`),
    ]);
    setSummary(nextSummary);
    setData(nextData);
  }

  return (
    <div className="page">
      <Banner
        title={user.role === "district" ? `${user.district} Alerts` : "All Bihar Districts Alerts & Events"}
        meta={summary ? `${formatNumber(summary.open)} open` : "Loading alerts"}
        action={user.role === "admin" ? <button type="button" className="primary" onClick={() => setOpen(true)}>Raise alert</button> : null}
      />
      {error ? <div className="form-error">{error}</div> : null}
      {plantId || deviceId ? (
        <div className="notice">
          Filtered to one {deviceId ? "inverter" : "site"}. <button type="button" onClick={() => { params.delete("plantId"); params.delete("deviceId"); setParams(params); setPage(1); }}>Clear</button>
        </div>
      ) : null}
      {plantId && data && data.total === 0 && Number(data.sheetAlerts) > 0 ? (
        <div className="notice">The site sheet lists {data.sheetAlerts} alerts. Individual alarms show here after they are raised.</div>
      ) : null}
      {summary ? (
        <Stats
          items={[
            { label: "Total alerts", value: formatNumber(summary.total), active: status === "all" && severity === "all", onClick: () => { setStatus("all"); setSeverity("all"); setPage(1); } },
            { label: "Active / open", value: formatNumber(summary.open), tone: "warn", active: status === "open" && severity === "all", onClick: () => { setStatus("open"); setSeverity("all"); setPage(1); } },
            { label: "Critical and high", value: formatNumber(summary.criticalHigh), tone: "bad", active: severity === "critical-high", onClick: () => { setSeverity("critical-high"); setStatus("open"); setPage(1); } },
            { label: "Resolved", value: formatNumber(summary.resolved), tone: "ok", active: status === "closed" && severity === "all", onClick: () => { setStatus("closed"); setSeverity("all"); setPage(1); } },
          ]}
        />
      ) : null}
      <form className="filters" onSubmit={(event) => { event.preventDefault(); setPage(1); setSearch(draft.trim()); }}>
        <label>
          District
          <select value={district} disabled={user.role === "district"} onChange={(event) => { setDistrict(event.target.value); setPage(1); }}>
            {user.role !== "district" ? <option value="all">All districts</option> : null}
            {districts.map((item) => <option key={item}>{item}</option>)}
          </select>
        </label>
        <label>
          Status
          <select value={status} onChange={(event) => { setStatus(event.target.value); setPage(1); }}>
            <option value="all">All statuses</option>
            <option value="open">Open</option>
            <option value="closed">Resolved</option>
          </select>
        </label>
        <label>
          Severity
          <select value={severity} onChange={(event) => { setSeverity(event.target.value); setPage(1); }}>
            <option value="all">All severities</option>
            <option value="critical-high">Critical and high</option>
            <option>CRITICAL</option>
            <option>HIGH</option>
            <option>MEDIUM</option>
            <option>LOW</option>
          </select>
        </label>
        <label className="grow">
          Search
          <input value={draft} placeholder="Search title, plant, device..." onChange={(event) => setDraft(event.target.value)} />
        </label>
        <button type="submit"><Icon name="search" size={14} /> Search</button>
      </form>
      <section className="panel">
        <h3>Site alarms and fault logs</h3>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Status</th>
                <th>Severity</th>
                <th>Alarm</th>
                <th>Description</th>
                <th>Device</th>
                <th>Plant</th>
                <th>District</th>
                <th>Opened</th>
                <th>Duration</th>
                {user.role === "admin" ? <th /> : null}
              </tr>
            </thead>
            <tbody>
              {data?.alerts?.map((alert) => (
                <tr key={alert.id}>
                  <td><AlertState status={alert.status} /></td>
                  <td><SeverityPill severity={alert.severity} /></td>
                  <td><strong>{alert.title}</strong></td>
                  <td className="muted">{alert.description}</td>
                  <td>
                    {alert.device_id ? (
                      <Link to={`/plants/${alert.plant_id}/devices/${alert.device_id}`}>{alert.device_code}</Link>
                    ) : "—"}
                  </td>
                  <td><Link to={`/plants/${alert.plant_id}`}>{alert.plant_name}</Link></td>
                  <td>{alert.district}</td>
                  <td>{formatWhen(alert.opened_at)}</td>
                  <td>{alert.duration}</td>
                  {user.role === "admin" ? (
                    <td>
                      {alert.status === "open" ? (
                        <button type="button" onClick={() => closeAlert(alert.id)}>Resolve</button>
                      ) : "—"}
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
          {data && data.alerts.length === 0 ? <Empty>No alerts match these filters.</Empty> : null}
        </div>
        <Pager page={data?.page || 1} pages={data?.pages || 1} onPage={setPage} />
      </section>
      {open ? (
        <RaiseAlert
          plants={plants}
          onClose={() => setOpen(false)}
          onDone={() => {
            setOpen(false);
            setPage(1);
            setStatus("open");
          }}
        />
      ) : null}
    </div>
  );
}

function RaiseAlert({ plants, onClose, onDone }) {
  const [plantId, setPlantId] = useState(plants[0]?.id || "");
  const [severity, setSeverity] = useState("HIGH");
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
        body: JSON.stringify({ plantId, severity, title, description }),
      });
      onDone();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Raise a site alert" onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <label>
          Site
          <select value={plantId} onChange={(event) => setPlantId(event.target.value)} required>
            {plants.map((plant) => (
              <option key={plant.id} value={plant.id}>{plant.name} · {plant.district}</option>
            ))}
          </select>
        </label>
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
          Title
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
