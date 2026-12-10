import { Fragment, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api, downloadFile, formatWhen, uploadJson } from "../api.js";
import { Icon } from "../icons.jsx";
import { Banner } from "../ui.jsx";

const DAY_FIELDS = ["USC No", "Date", "Total energy", "06:00", "06:15", "…", "18:30"];
const SITE_FIELDS = ["UCID", "Site Name", "Location", "CA number", "District", "Capacity", "Status", "Commissioning date", "Today KWh", "Total KWh/MWh", "Alerts", "Last Update"];
const INVERTER_FIELDS = ["UCID", "Inverter serial", "Logger", "Capacity", "Date", "Total energy", "06:00–18:30", "PV kW or PV V/A", "DC power", "AC V R/Y/B", "AC I R/Y/B", "Frequency", "Power factor", "INV temp"];
const KIND_LABEL = { sites: "Site details", generation: "Site generation", inverters: "Inverter generation" };

function ImportProgress({ progress, phase }) {
  const label = phase === "save" ? "Saving rows…" : `Uploading ${progress}%`;
  return (
    <div className="import-progress" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}>
      <div className="import-progress-track">
        <span style={{ width: `${phase === "save" ? 100 : progress}%` }} />
      </div>
      <strong>{label}</strong>
    </div>
  );
}

function ErrorList({ rows }) {
  if (!rows?.length) return null;
  return (
    <ul className="import-errors">
      {rows.map((row, index) => (
        <li key={`${row.line || "file"}-${index}`}>
          {row.message}
        </li>
      ))}
    </ul>
  );
}

function fileBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
    reader.onerror = () => reject(new Error("Could not read the file"));
    reader.readAsDataURL(file);
  });
}

export default function Import() {
  const [excelFile, setExcelFile] = useState(null);
  const [siteFile, setSiteFile] = useState(null);
  const [inverterFile, setInverterFile] = useState(null);
  const [result, setResult] = useState(null);
  const [errorRows, setErrorRows] = useState([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [progress, setProgress] = useState(0);
  const [phase, setPhase] = useState("upload");
  const [logs, setLogs] = useState([]);
  const [openLog, setOpenLog] = useState(null);

  function loadLogs() {
    api("/api/import/logs").then((data) => setLogs(data.logs || [])).catch(() => {});
  }

  useEffect(() => {
    loadLogs();
  }, []);

  async function runImport(kind, file, path) {
    setBusy(kind);
    setProgress(0);
    setPhase("upload");
    setError("");
    setErrorRows([]);
    setResult(null);
    try {
      const encoded = await fileBase64(file);
      const data = await uploadJson(path, { fileName: file.name, fileBase64: encoded }, (percent, nextPhase) => {
        setProgress(percent);
        setPhase(nextPhase);
      });
      setResult(data);
      setErrorRows(data.errors || []);
      if (data.status === "failed") setError(data.message);
    } catch (err) {
      setError(err.message);
      setErrorRows(err.details || []);
      if (err.data?.uploaded != null) setResult(err.data);
    } finally {
      setBusy("");
      loadLogs();
    }
  }

  function submitExcel(event) {
    event.preventDefault();
    if (excelFile) runImport("generation", excelFile, "/api/import/day-data");
  }

  function submitSites(event) {
    event.preventDefault();
    if (siteFile) runImport("sites", siteFile, "/api/import/plants");
  }

  function submitInverters(event) {
    event.preventDefault();
    if (inverterFile) runImport("inverters", inverterFile, "/api/import/inverters");
  }

  return (
    <div className="page">
      <Banner
        title="Import"
        meta="Admin only. Use the reference file for each upload so the columns match the portal."
      />
      {result && result.status !== "failed" ? (
        <div className={result.status === "partial" ? "import-warn" : "import-ok"}>
          <strong>{result.uploaded} uploaded</strong>
          {result.failed ? <strong>{result.failed} failed</strong> : null}
          <span>
            {result.failed && result.message
              ? result.message
              : result.kind === "sites"
                ? `${result.created || 0} new, ${result.updated || 0} updated.`
                : `${result.days || result.uploaded} ${((result.days || result.uploaded) === 1) ? "row" : "rows"}${result.samples ? `, ${result.samples} readings` : ""}${result.energyKwh != null ? `, ${result.energyKwh} kWh` : ""}.`}
            {!result.failed && result.name ? ` ${result.name}.` : ""}
            {!result.failed && result.notice ? ` ${result.notice}` : ""}
          </span>
          {result.plantId ? <Link to={`/plants/${result.plantId}?date=${result.date || ""}`}>Open plant</Link> : null}
        </div>
      ) : null}
      {error ? <div className="form-error" role="alert">{error}</div> : null}
      <ErrorList rows={errorRows} />

      <div className="import-grid">
        <form className="import-card" onSubmit={submitExcel}>
          <header>
            <span className="import-ico excel"><Icon name="import" size={20} /></span>
            <div>
              <h3>Site generation</h3>
              <p>One row is one site on one date. Total energy is the kWh for the whole day. The time columns are generation in kW every 15 minutes from 06:00 to 18:30.</p>
            </div>
            <em>.xlsx</em>
          </header>
          <div className="col-list">
            {DAY_FIELDS.map((field) => <span key={field}>{field}</span>)}
          </div>
          <label className={excelFile ? "dropzone has-file" : "dropzone"}>
            <Icon name="import" size={22} />
            <strong>{excelFile ? excelFile.name : "Choose the generation workbook"}</strong>
            <span>{excelFile ? "Ready to import" : "USC number, date, total energy, then every 15 minutes"}</span>
            <input
              type="file"
              accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              onChange={(event) => {
                setExcelFile(event.target.files?.[0] || null);
                setResult(null);
              }}
            />
          </label>
          {busy === "generation" ? <ImportProgress progress={progress} phase={phase} /> : null}
          <footer>
            <button
              type="button"
              className="soft"
              onClick={() => downloadFile("/api/import/day-template", "all-site-generation.xlsx")}
            >
              Reference template
            </button>
            <button className="primary" type="submit" disabled={busy !== "" || !excelFile}>
              {busy === "generation" ? (phase === "save" ? "Saving…" : `Uploading ${progress}%`) : "Import Excel"}
            </button>
          </footer>
        </form>

        <form className="import-card" onSubmit={submitSites}>
          <header>
            <span className="import-ico csv"><Icon name="sites" size={20} /></span>
            <div>
              <h3>Site details</h3>
              <p>One row is one site. A matching UCID updates only the columns that have a value. Blank cells keep the current site. A new UCID needs a site name, district, and capacity.</p>
            </div>
            <em>.xlsx</em>
          </header>
          <div className="col-list">
            {SITE_FIELDS.map((field) => <span key={field}>{field}</span>)}
          </div>
          <label className={siteFile ? "dropzone has-file" : "dropzone"}>
            <Icon name="sites" size={22} />
            <strong>{siteFile ? siteFile.name : "Choose the site details workbook"}</strong>
            <span>{siteFile ? "Ready to import" : "UCID matches an existing site and updates the filled columns"}</span>
            <input
              type="file"
              accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              onChange={(event) => {
                setSiteFile(event.target.files?.[0] || null);
                setResult(null);
              }}
            />
          </label>
          {busy === "sites" ? <ImportProgress progress={progress} phase={phase} /> : null}
          <footer>
            <button
              type="button"
              className="soft"
              onClick={() => downloadFile("/api/import/template", "site-wise-details.xlsx")}
            >
              Reference template
            </button>
            <button className="primary" type="submit" disabled={busy !== "" || !siteFile}>
              {busy === "sites" ? (phase === "save" ? "Saving…" : `Uploading ${progress}%`) : "Import sites"}
            </button>
          </footer>
        </form>

        <form className="import-card" onSubmit={submitInverters}>
          <header>
            <span className="import-ico excel"><Icon name="devices" size={20} /></span>
            <div>
              <h3>Inverter generation</h3>
              <p>One row is one inverter on one date. The site must already be imported. The site total becomes the sum of its inverters.</p>
            </div>
            <em>.xlsx</em>
          </header>
          <div className="col-list">
            {INVERTER_FIELDS.map((field) => <span key={field}>{field}</span>)}
          </div>
          <label className={inverterFile ? "dropzone has-file" : "dropzone"}>
            <Icon name="devices" size={22} />
            <strong>{inverterFile ? inverterFile.name : "Choose the inverter workbook"}</strong>
            <span>{inverterFile ? "Ready to import" : "UCID, serial, date, then generation every 15 minutes"}</span>
            <input
              type="file"
              accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              onChange={(event) => {
                setInverterFile(event.target.files?.[0] || null);
                setResult(null);
              }}
            />
          </label>
          {busy === "inverters" ? <ImportProgress progress={progress} phase={phase} /> : null}
          <footer>
            <button
              type="button"
              className="soft"
              onClick={() => downloadFile("/api/import/inverter-template", "inverterwise-data.xlsx")}
            >
              Reference template
            </button>
            <button className="primary" type="submit" disabled={busy !== "" || !inverterFile}>
              {busy === "inverters" ? (phase === "save" ? "Saving…" : `Uploading ${progress}%`) : "Import inverters"}
            </button>
          </footer>
        </form>
      </div>

      <section className="panel import-log">
        <h3>Upload log</h3>
        {logs.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>When</th>
                  <th>File</th>
                  <th>Type</th>
                  <th>Uploaded</th>
                  <th>Failed</th>
                  <th>Result</th>
                </tr>
              </thead>
              <tbody>
                {logs.map((log) => (
                  <Fragment key={log.id}>
                    <tr>
                      <td>{formatWhen(log.createdAt)}</td>
                      <td>
                        <strong>{log.fileName}</strong>
                        <div className="muted">{log.user}</div>
                      </td>
                      <td>{KIND_LABEL[log.kind] || log.kind}</td>
                      <td>{log.uploaded}</td>
                      <td>{log.failed}</td>
                      <td>
                        <button type="button" className="soft" onClick={() => setOpenLog(openLog === log.id ? null : log.id)}>
                          {log.status === "success" ? "Success" : log.status === "partial" ? "Partial" : "Failed"}
                        </button>
                      </td>
                    </tr>
                    {openLog === log.id ? (
                      <tr key={`${log.id}-detail`}>
                        <td colSpan={6}>
                          <p>{log.message}</p>
                          <ErrorList rows={log.errors} />
                          {!log.errors?.length ? <p className="muted">No row errors.</p> : null}
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="empty">No uploads yet.</p>}
      </section>
    </div>
  );
}
