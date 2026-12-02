import { useState } from "react";
import { Link } from "react-router-dom";
import { api, downloadFile } from "../api.js";
import { Icon } from "../icons.jsx";
import { Banner } from "../ui.jsx";

const DAY_FIELDS = ["USC No", "Date", "Total energy", "06:00", "06:15", "…", "18:30"];
const SITE_FIELDS = ["UCID", "Site Name", "Location", "CA number", "District", "Capacity", "Status", "Today KWh", "Total KWh/MWh", "Alerts", "Last Update"];
const INVERTER_FIELDS = ["UCID", "Inverter serial", "Logger", "Capacity", "Date", "Total energy", "06:00–18:30", "PV kW or PV V/A", "DC power", "AC V R/Y/B", "AC I R/Y/B", "Frequency", "Power factor", "INV temp"];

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
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");

  async function submitExcel(event) {
    event.preventDefault();
    if (!excelFile) return;
    setBusy("excel");
    setError("");
    try {
      setResult(await api("/api/import/day-data", {
        method: "POST",
        body: JSON.stringify({ fileBase64: await fileBase64(excelFile) }),
      }));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy("");
    }
  }

  async function submitSites(event) {
    event.preventDefault();
    if (!siteFile) return;
    setBusy("sites");
    setError("");
    try {
      setResult(await api("/api/import/plants", {
        method: "POST",
        body: JSON.stringify({ fileBase64: await fileBase64(siteFile) }),
      }));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy("");
    }
  }

  async function submitInverters(event) {
    event.preventDefault();
    if (!inverterFile) return;
    setBusy("inverters");
    setError("");
    try {
      setResult(await api("/api/import/inverters", {
        method: "POST",
        body: JSON.stringify({ fileBase64: await fileBase64(inverterFile) }),
      }));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="page">
      <Banner
        title="Import"
        meta="Admin only. Use the reference file for each upload so the columns match the portal."
      />
      {error ? <div className="form-error">{error}</div> : null}
      {result?.samples ? (
        <div className="import-ok">
          Imported {result.days || 1} {(result.days || 1) === 1 ? "day" : "days"}
          {result.name ? ` for ${result.name}` : ""}. {result.samples} readings, {result.energyKwh} kWh.
          {result.plantId ? (
            <>
              {" "}
              <Link to={`/plants/${result.plantId}?date=${result.date || ""}`}>Open plant</Link>
            </>
          ) : null}
          {result.errors?.length ? ` ${result.errors.length} rows failed. ${result.errors[0].message}` : ""}
        </div>
      ) : null}
      {result && !result.samples ? (
        <div className="import-ok">
          Created {result.created}, updated {result.updated}.
          {result.errors?.length ? ` ${result.errors.length} rows failed. ${result.errors[0].message}` : ""}
        </div>
      ) : null}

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
          <footer>
            <button
              type="button"
              className="soft"
              onClick={() => downloadFile("/api/import/day-template", "all-site-generation.xlsx")}
            >
              Reference template
            </button>
            <button className="primary" type="submit" disabled={busy !== "" || !excelFile}>
              {busy === "excel" ? "Importing…" : "Import Excel"}
            </button>
          </footer>
        </form>

        <form className="import-card" onSubmit={submitSites}>
          <header>
            <span className="import-ico csv"><Icon name="sites" size={20} /></span>
            <div>
              <h3>Site details</h3>
              <p>One row is one site. A matching UCID is updated. A new UCID is added. Today energy on the directory uses this figure until generation is imported.</p>
            </div>
            <em>.xlsx</em>
          </header>
          <div className="col-list">
            {SITE_FIELDS.map((field) => <span key={field}>{field}</span>)}
          </div>
          <label className={siteFile ? "dropzone has-file" : "dropzone"}>
            <Icon name="sites" size={22} />
            <strong>{siteFile ? siteFile.name : "Choose the site details workbook"}</strong>
            <span>{siteFile ? "Ready to import" : "UCID, site name, district, and capacity are required"}</span>
            <input
              type="file"
              accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              onChange={(event) => {
                setSiteFile(event.target.files?.[0] || null);
                setResult(null);
              }}
            />
          </label>
          <footer>
            <button
              type="button"
              className="soft"
              onClick={() => downloadFile("/api/import/template", "site-wise-details.xlsx")}
            >
              Reference template
            </button>
            <button className="primary" type="submit" disabled={busy !== "" || !siteFile}>
              {busy === "sites" ? "Importing…" : "Import sites"}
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
          <footer>
            <button
              type="button"
              className="soft"
              onClick={() => downloadFile("/api/import/inverter-template", "inverterwise-data.xlsx")}
            >
              Reference template
            </button>
            <button className="primary" type="submit" disabled={busy !== "" || !inverterFile}>
              {busy === "inverters" ? "Importing…" : "Import inverters"}
            </button>
          </footer>
        </form>
      </div>
    </div>
  );
}
