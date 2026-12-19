import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api, formatDay, formatNumber, formatSheetStamp, queryString } from "../api.js";
import { useAuth } from "../auth.js";
import { Icon } from "../icons.jsx";
import { Banner, Empty, Pager, Stats, StatusPill } from "../ui.jsx";

export default function Plants() {
  const { user } = useAuth();
  const [districts, setDistricts] = useState([]);
  const [district, setDistrict] = useState(user.role === "district" ? user.district : "all");
  const [status, setStatus] = useState("all");
  const [draft, setDraft] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [summary, setSummary] = useState(null);
  const [data, setData] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    api("/api/meta").then((result) => setDistricts(result.districts)).catch((err) => setError(err.message));
  }, []);

  useEffect(() => {
    api(`/api/plants/summary${queryString({ district })}`)
      .then(setSummary)
      .catch((err) => setError(err.message));
  }, [district]);

  useEffect(() => {
    setData(null);
    api(`/api/plants${queryString({ district, status, q: search, page })}`)
      .then(setData)
      .catch((err) => setError(err.message));
  }, [district, status, search, page]);

  const title = user.role === "district"
    ? `${user.district} Monitoring`
    : district !== "all"
      ? `${district} Monitoring`
      : "All Bihar Districts Monitoring";

  return (
    <div className="page">
      <Banner
        title={title}
        meta={summary ? (
          <>
            <span>{user.role === "district" ? user.district : "All Bihar Districts"}</span>
            <span>Capacity: {formatNumber(summary.capacityKw, 1)} kW</span>
            <span>{formatNumber(summary.total)} Sites</span>
          </>
        ) : "Loading sites"}
        action={(
          <>
            <Link className="navy-btn" to="/devices">Devices</Link>
            <Link className="navy-btn" to="/alerts">Alerts</Link>
            <Link className="navy-btn" to="/reports">Reports</Link>
          </>
        )}
      />
      {error ? <div className="form-error">{error}</div> : null}
      {summary ? (
        <Stats
          items={[
            { label: "Total plants", value: formatNumber(summary.total), active: status === "all", onClick: () => { setStatus("all"); setPage(1); } },
            { label: "Online", value: formatNumber(summary.online), tone: "ok", active: status === "online", onClick: () => { setStatus("online"); setPage(1); } },
            { label: "Offline", value: formatNumber(summary.offline), tone: "bad", active: status === "offline", onClick: () => { setStatus("offline"); setPage(1); } },
            { label: "Active alerts", value: formatNumber(summary.activeAlerts), tone: "warn", active: status === "alerts", onClick: () => { setStatus("alerts"); setPage(1); } },
            { label: "No alerts", value: formatNumber(summary.noAlerts), tone: "clear", active: status === "no-alerts", onClick: () => { setStatus("no-alerts"); setPage(1); } },
          ]}
        />
      ) : null}
      <form
        className="filters"
        onSubmit={(event) => {
          event.preventDefault();
          setPage(1);
          setSearch(draft.trim());
        }}
      >
        <label>
          District
          <select
            value={district}
            disabled={user.role === "district"}
            onChange={(event) => {
              setDistrict(event.target.value);
              setPage(1);
            }}
          >
            {user.role !== "district" ? <option value="all">All districts</option> : null}
            {districts.map((item) => <option key={item}>{item}</option>)}
          </select>
        </label>
        <label>
          Status
          <select value={status} onChange={(event) => { setStatus(event.target.value); setPage(1); }}>
            <option value="all">All statuses</option>
            <option value="online">Online</option>
            <option value="offline">Offline</option>
            <option value="alerts">Active alerts</option>
            <option value="no-alerts">No alerts</option>
          </select>
        </label>
        <label className="grow">
          Search
          <input value={draft} placeholder="Search by name, UCID..." onChange={(event) => setDraft(event.target.value)} />
        </label>
        <button type="submit"><Icon name="search" size={14} /> Search</button>
      </form>

      <section className="panel">
        <div className="panel-title">
          <h3>Sites directory and live status</h3>
          {data ? <span className="muted">Showing {data.plants.length} of {data.total} sites</span> : null}
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Plant / site name and details</th>
                <th>District</th>
                <th>Capacity</th>
                <th>Commissioning date</th>
                <th>Status</th>
                <th>Today kWh</th>
                <th>Total</th>
                <th>Last update</th>
                <th>Sun hrs</th>
                <th>Alerts</th>
              </tr>
            </thead>
            <tbody>
              {data?.plants?.map((plant) => (
                <tr key={plant.id}>
                  <td>
                    <div className="identity">
                      <span className="thumb" />
                      <div>
                        <Link to={`/plants/${plant.id}`} className="plant-link">{plant.name}</Link>
                        <div className="muted">
                          UCID: {plant.ucid}
                          {plant.location ? ` · ${plant.location}` : ""}
                          {plant.ca_number ? ` · CA ${plant.ca_number}` : ""}
                          {` · ${plant.inverter_count} Inv`}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td>{plant.district}</td>
                  <td className="kw">{formatNumber(plant.capacity_kw, 1)} kW</td>
                  <td>{plant.commissioned_on ? formatDay(plant.commissioned_on) : "—"}</td>
                  <td><StatusPill status={plant.status} /></td>
                  <td className="kwh">{formatNumber(plant.today_kwh, 2)} kWh</td>
                  <td>{plant.sheet_total_text || "—"}</td>
                  <td>{formatSheetStamp(plant.sheet_updated)}</td>
                  <td className="hrs">{formatNumber(plant.sun_hours, 1)} h</td>
                  <td>
                    <Link className={Number(plant.open_alerts) || Number(plant.sheet_alerts) ? "flag hot" : "flag clear"} to={`/alerts?plantId=${plant.id}`}>
                      {Number(plant.open_alerts) || Number(plant.sheet_alerts)
                        ? `▲ ${Number(plant.open_alerts) || Number(plant.sheet_alerts)}`
                        : "✓ 0"}
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {data && data.plants.length === 0 ? <Empty>No sites match these filters.</Empty> : null}
        </div>
        <Pager page={data?.page || 1} pages={data?.pages || 1} total={data?.total} onPage={setPage} />
      </section>
    </div>
  );
}
