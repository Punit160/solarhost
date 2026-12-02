import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api, formatDay, formatNumber, queryString } from "../api.js";
import { useAuth } from "../auth.js";
import { Banner, Empty } from "../ui.jsx";

function dayOffset(days) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

export default function Reports() {
  const { user } = useAuth();
  const [districts, setDistricts] = useState([]);
  const [district, setDistrict] = useState(user.role === "district" ? user.district : "all");
  const [from, setFrom] = useState(dayOffset(-29));
  const [to, setTo] = useState(dayOffset(0));
  const [report, setReport] = useState(null);
  const [matrix, setMatrix] = useState(null);
  const [plants, setPlants] = useState([]);
  const [picked, setPicked] = useState([]);
  const [view, setView] = useState("summary");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api("/api/meta").then((result) => setDistricts(result.districts)).catch((err) => setError(err.message));
    api("/api/plants/options").then((result) => setPlants(result.plants)).catch(() => {});
  }, []);

  async function load(event) {
    event?.preventDefault();
    setBusy(true);
    setError("");
    try {
      setReport(await api(`/api/reports/generation${queryString({ from, to, district })}`));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function loadDaywise(event) {
    event?.preventDefault();
    setBusy(true);
    setError("");
    try {
      setMatrix(await api(`/api/reports/daywise${queryString({ from, to, district, plants: picked.join(",") })}`));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  function exportCsv() {
    if (!report) return;
    const lines = [
      "Plant,UCID,District,Capacity kW,Energy kWh,Sun hours,Specific yield",
      ...report.rows.map((row) => [
        `"${row.name.replaceAll('"', '""')}"`,
        row.ucid,
        row.district,
        row.capacity_kw,
        row.energyKwh,
        row.sunHours,
        row.specificYield,
      ].join(",")),
    ];
    const blob = new Blob([lines.join("\n")], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `generation-${from}-to-${to}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="page">
      <Banner
        title="Generation reports"
        meta={report ? `${formatNumber(report.totalEnergy, 2)} kWh across ${formatNumber(report.sites)} sites` : "Choose a date range"}
        action={(
          <div className="toolbar">
            <div className="seg">
              <button type="button" className={view === "summary" ? "on" : ""} onClick={() => setView("summary")}>Site totals</button>
              <button type="button" className={view === "daywise" ? "on" : ""} onClick={() => { setView("daywise"); if (!matrix) loadDaywise(); }}>Day-wise</button>
            </div>
            <button type="button" className="navy-btn" onClick={exportCsv} disabled={!report || view !== "summary"}>Export CSV</button>
          </div>
        )}
      />
      <form className="filters" onSubmit={view === "daywise" ? loadDaywise : load}>
        <label>
          From
          <input type="date" value={from} onChange={(event) => setFrom(event.target.value)} required />
        </label>
        <label>
          To
          <input type="date" value={to} onChange={(event) => setTo(event.target.value)} required />
        </label>
        <label>
          District
          <select value={district} disabled={user.role === "district"} onChange={(event) => setDistrict(event.target.value)}>
            {user.role !== "district" ? <option value="all">All districts</option> : null}
            {districts.map((item) => <option key={item}>{item}</option>)}
          </select>
        </label>
        {view === "daywise" ? (
          <label>
            Sites
            <select
              className="plant-select"
              multiple
              value={picked}
              onChange={(event) => setPicked([...event.target.selectedOptions].map((option) => option.value))}
            >
              {plants.map((plant) => (
                <option key={plant.id} value={plant.id}>{plant.name}</option>
              ))}
            </select>
          </label>
        ) : null}
        <button className="primary" type="submit" disabled={busy}>{busy ? "Loading…" : view === "daywise" ? "View day-wise" : "Run report"}</button>
      </form>
      {error ? <div className="form-error">{error}</div> : null}
      {view === "daywise" ? (
        <section className="panel">
          <h3>All plants day-wise generation {picked.length ? "· selected sites" : "· all sites"}</h3>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Plant / site</th>
                  <th>District</th>
                  <th>Capacity (kW)</th>
                  {matrix?.dates?.map((day) => <th key={day}>{formatDay(day).slice(0, 6)}</th>)}
                  <th>Total kWh</th>
                </tr>
              </thead>
              <tbody>
                {matrix?.rows?.map((row) => (
                  <tr key={row.id}>
                    <td>
                      <Link to={`/plants/${row.id}`} className="plant-link">{row.name}</Link>
                      <div className="muted">UCID: {row.ucid}</div>
                    </td>
                    <td>{row.district}</td>
                    <td>{formatNumber(row.capacityKw, 1)}</td>
                    {matrix.dates.map((day) => (
                      <td key={day} className="kwh">{formatNumber(row.days[day] || 0, 2)}</td>
                    ))}
                    <td className="kwh">{formatNumber(row.total, 2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {matrix && matrix.rows.length === 0 ? <Empty>No sites in this report.</Empty> : null}
          </div>
        </section>
      ) : null}
      {view === "summary" ? <section className="panel">
        <h3>Energy by site</h3>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Plant</th>
                <th>District</th>
                <th>Capacity</th>
                <th>Energy</th>
                <th>Sun hours</th>
                <th>Specific yield</th>
              </tr>
            </thead>
            <tbody>
              {report?.rows?.map((row) => (
                <tr key={row.id}>
                  <td>
                    <Link to={`/plants/${row.id}`} className="plant-link">{row.name}</Link>
                    <div className="muted">UCID: {row.ucid}</div>
                  </td>
                  <td>{row.district}</td>
                  <td>{formatNumber(row.capacity_kw, 1)} kW</td>
                  <td className="kwh">{formatNumber(row.energyKwh, 2)} kWh</td>
                  <td className="hrs">{row.sunHours} h</td>
                  <td className="kw">{formatNumber(row.specificYield, 2)} kWh/kW</td>
                </tr>
              ))}
            </tbody>
          </table>
          {report && report.rows.length === 0 ? <Empty>No generation in this range.</Empty> : null}
        </div>
      </section> : null}
    </div>
  );
}
