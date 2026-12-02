import { useEffect, useState } from "react";
import { api, formatNumber, queryString } from "../api.js";
import { useAuth } from "../auth.js";
import { Link } from "react-router-dom";
import { Icon } from "../icons.jsx";
import { Banner, Empty, Pager, Stats, StatusPill } from "../ui.jsx";

export default function Devices() {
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
    api(`/api/devices/summary${queryString({ district })}`).then(setSummary).catch((err) => setError(err.message));
  }, [district]);

  useEffect(() => {
    api(`/api/devices${queryString({ district, status, q: search, page })}`)
      .then(setData)
      .catch((err) => setError(err.message));
  }, [district, status, search, page]);

  const title = user.role === "district" ? `${user.district} Devices` : "All Bihar Districts Devices & Inverters";

  return (
    <div className="page">
      <Banner
        title={title}
        meta={summary ? (
          <>
            <span>{user.role === "district" ? user.district : "All Bihar Districts"}</span>
            <span>{formatNumber(summary.total)} inverters</span>
          </>
        ) : "Loading devices"}
        action={(
          <>
            <Link className="navy-btn" to="/plants">Plants view</Link>
            <Link className="navy-btn" to="/alerts">View alerts</Link>
          </>
        )}
      />
      {error ? <div className="form-error">{error}</div> : null}
      {summary ? (
        <Stats
          items={[
            { label: "Total devices", value: formatNumber(summary.total), active: status === "all", onClick: () => { setStatus("all"); setPage(1); } },
            { label: "Online", value: formatNumber(summary.online), tone: "ok", active: status === "online", onClick: () => { setStatus("online"); setPage(1); } },
            { label: "Offline", value: formatNumber(summary.offline), tone: "bad", active: status === "offline", onClick: () => { setStatus("offline"); setPage(1); } },
            { label: "Active alerts", value: formatNumber(summary.activeAlerts), tone: "warn", active: status === "alerts", onClick: () => { setStatus("alerts"); setPage(1); } },
            { label: "No alerts", value: formatNumber(summary.noAlerts), tone: "clear", active: status === "no-alerts", onClick: () => { setStatus("no-alerts"); setPage(1); } },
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
            <option value="online">Online</option>
            <option value="offline">Offline</option>
            <option value="alerts">Active alerts</option>
            <option value="no-alerts">No alerts</option>
          </select>
        </label>
        <label className="grow">
          Search
          <input value={draft} placeholder="Search device ID, serial, plant, UCID..." onChange={(event) => setDraft(event.target.value)} />
        </label>
        <button type="submit"><Icon name="search" size={14} /> Search</button>
      </form>
      <section className="panel">
        <h3>Devices and inverters directory</h3>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Device ID and model</th>
                <th>Connected site</th>
                <th>District</th>
                <th>Capacity</th>
                <th>Status</th>
                <th>Live kW</th>
                <th>Today energy</th>
                <th>Temp</th>
                <th>Alerts</th>
              </tr>
            </thead>
            <tbody>
              {data?.devices?.map((device) => (
                <tr key={device.id}>
                  <td>
                    <div className="identity">
                      <span className="device-mark"><Icon name="devices" size={16} /></span>
                      <div>
                        <Link className="plant-link" to={`/plants/${device.plant_id}/devices/${device.id}`}>{device.device_code}</Link>
                        <div className="muted">{device.mppt_count} MPPT · {device.model}</div>
                        <div className="muted">SN: {device.serial_no}</div>
                      </div>
                    </div>
                  </td>
                  <td>
                    <Link className="plant-link" to={`/plants/${device.plant_id}`}>{device.plant_name}</Link>
                    <div className="muted">UCID: {device.ucid}</div>
                  </td>
                  <td>{device.district}</td>
                  <td className="kw">{formatNumber(device.capacity_kw, 1)} kW</td>
                  <td><StatusPill status={device.status} /></td>
                  <td className="kw">{formatNumber(device.active_kw, 2)} kW</td>
                  <td className="kwh">{formatNumber(device.today_kwh, 2)} kWh</td>
                  <td className="temp">{formatNumber(device.temp_c, 1)}°C</td>
                  <td className={Number(device.open_alerts) ? "flag hot" : "flag clear"}>{Number(device.open_alerts) ? `▲ ${device.open_alerts}` : "✓ 0"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {data && data.devices.length === 0 ? <Empty>No devices match these filters.</Empty> : null}
        </div>
        <Pager page={data?.page || 1} pages={data?.pages || 1} total={data?.total} onPage={setPage} />
      </section>
    </div>
  );
}
