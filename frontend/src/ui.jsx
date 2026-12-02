import { Icon } from "./icons.jsx";

export function Banner({ title, meta, action }) {
  return (
    <section className="hero">
      <div className="hero-copy">
        <h2>{title}</h2>
        {meta ? <div className="hero-meta">{meta}</div> : null}
      </div>
      {action ? <div className="hero-actions">{action}</div> : null}
    </section>
  );
}

const statIcons = {
  total: "layers",
  ok: "check",
  bad: "cross",
  warn: "bell",
  clear: "leaf",
};

export function Stats({ items }) {
  return (
    <div className="stats">
      {items.map((item) => {
        const tone = item.tone || "total";
        return (
          <button
            key={item.label}
            type="button"
            className={`stat ${tone} ${item.active ? "active" : ""}`}
            onClick={item.onClick}
          >
            <span className="stat-ico"><Icon name={statIcons[tone]} size={20} /></span>
            <span>
              <em>{item.label}</em>
              <strong>{item.value}</strong>
            </span>
          </button>
        );
      })}
    </div>
  );
}

export function Pager({ page, pages, total, onPage }) {
  if (!pages) return null;
  return (
    <div className="pager">
      <span>{total ? `Showing page ${page} of ${pages}` : `Page ${page} of ${pages}`}</span>
      <div>
        <button type="button" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Previous page">‹</button>
        <strong>{page}</strong>
        <button type="button" disabled={page >= pages} onClick={() => onPage(page + 1)} aria-label="Next page">›</button>
      </div>
    </div>
  );
}

export function Modal({ title, children, onClose }) {
  return (
    <div className="modal-backdrop" onClick={onClose} role="presentation">
      <div className="modal" onClick={(event) => event.stopPropagation()} role="dialog" aria-modal="true">
        <header>
          <h3>{title}</h3>
          <button type="button" onClick={onClose}>Close</button>
        </header>
        {children}
      </div>
    </div>
  );
}

export function StatusPill({ status }) {
  const online = String(status).toLowerCase() === "online";
  return <span className={`pill ${online ? "ok" : "bad"}`}>{online ? "Online" : "Offline"}</span>;
}

export function SeverityPill({ severity }) {
  return <span className={`pill sev-${String(severity).toLowerCase()}`}>{severity}</span>;
}

export function AlertState({ status }) {
  const open = status === "open";
  return <span className={`pill ${open ? "live" : "resolved"}`}>{open ? "Active" : "Resolved"}</span>;
}

export function Empty({ children }) {
  return <div className="empty">{children}</div>;
}

export function PowerCurve({ points, unit, secondaryName = "DC kW" }) {
  const width = 980;
  const height = 320;
  const padL = 54;
  const padR = 18;
  const padT = 18;
  const padB = 36;
  const values = points.map((point) => point.value);
  const secondary = points.some((point) => point.secondary != null);
  const peak = Math.max(...values, ...(secondary ? points.map((point) => point.secondary || 0) : []), 0);
  const peakIndex = values.indexOf(Math.max(...values, 0));
  const producing = values.filter((value) => value > 0);
  const average = producing.length ? producing.reduce((sum, value) => sum + value, 0) / producing.length : 0;
  const total = values.reduce((sum, value) => sum + value, 0);
  const niceMax = Math.max(1, Math.ceil((peak * 1.15) * 2) / 2);
  const coords = points.map((point, index) => {
    const x = padL + (points.length <= 1 ? 0 : (index / (points.length - 1)) * (width - padL - padR));
    const y = padT + (1 - point.value / niceMax) * (height - padT - padB);
    return [x, y];
  });
  const line = monotonePath(coords);
  const secondaryCoords = secondary
    ? points.map((point, index) => {
      const x = padL + (points.length <= 1 ? 0 : (index / (points.length - 1)) * (width - padL - padR));
      const y = padT + (1 - (point.secondary || 0) / niceMax) * (height - padT - padB);
      return [x, y];
    })
    : [];
  const secondaryLine = monotonePath(secondaryCoords);
  const area = coords.length
    ? `${line} L ${coords[coords.length - 1][0]} ${height - padB} L ${coords[0][0]} ${height - padB} Z`
    : "";
  const ticks = 5;
  const labelEvery = Math.max(1, Math.ceil(points.length / 8));

  return (
    <div className="chart-card">
      <div className="chart-stats">
        <span className="chip peak">Peak <b>{Math.max(...values, 0).toFixed(2)} {unit}</b></span>
        <span className="chip avg">Average <b>{average.toFixed(2)} {unit}</b></span>
        {points.length <= 40 ? (
          <span className="chip sum">{unit === "kW" ? "Day energy" : "Total"} <b>{total.toFixed(1)} {unit === "kW" ? "kWh" : unit}</b></span>
        ) : null}
        {secondary ? <span className="chip dc">{secondaryName}</span> : null}
      </div>
      <svg className="curve" viewBox={`0 0 ${width} ${height}`} role="img">
        <defs>
          <linearGradient id="powerFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#2563eb" stopOpacity="0.38" />
            <stop offset="70%" stopColor="#38bdf8" stopOpacity="0.08" />
            <stop offset="100%" stopColor="#38bdf8" stopOpacity="0" />
          </linearGradient>
        </defs>
        {Array.from({ length: ticks + 1 }, (_, index) => {
          const value = (niceMax / ticks) * (ticks - index);
          const y = padT + (index / ticks) * (height - padT - padB);
          return (
            <g key={value}>
              <line x1={padL} x2={width - padR} y1={y} y2={y} className="grid" />
              <text x={padL - 10} y={y + 4} textAnchor="end">{value.toFixed(value >= 10 ? 0 : 2)}</text>
            </g>
          );
        })}
        {points.map((point, index) => (
          index % labelEvery === 0 ? (
            <text key={`${point.label}-${index}`} x={coords[index][0]} y={height - 10} textAnchor="middle">
              {point.label.length <= 2 ? `${point.label}:00` : point.label}
            </text>
          ) : null
        ))}
        <path d={area} className="area" />
        <path d={line} className="line" />
        {secondaryLine ? <path d={secondaryLine} className="line dc" /> : null}
        {peak > 0 && coords[peakIndex] ? (
          <g>
            <line x1={coords[peakIndex][0]} x2={coords[peakIndex][0]} y1={coords[peakIndex][1]} y2={height - padB} className="peak-line" />
            <circle cx={coords[peakIndex][0]} cy={coords[peakIndex][1]} r="5" className="peak-dot" />
          </g>
        ) : null}
        <text x={16} y={height / 2} className="unit" transform={`rotate(-90 16 ${height / 2})`}>
          {unit === "kW" ? "Solar power kW" : "Energy kWh"}
        </text>
      </svg>
    </div>
  );
}

export function EnergyBars({ rows }) {
  const max = Math.max(...rows.map((row) => Number(row.energyKwh) || 0), 1);
  const series = [...rows].reverse();
  return (
    <div className="energy-bars" aria-hidden="true">
      {series.map((row) => {
        const value = Number(row.energyKwh) || 0;
        const height = Math.max(4, (value / max) * 100);
        return (
          <div key={row.date} className="energy-col" title={`${row.date}: ${value} kWh`}>
            <span style={{ height: `${height}%` }} />
          </div>
        );
      })}
    </div>
  );
}

function monotonePath(points) {
  const count = points.length;
  if (!count) return "";
  if (count === 1) return `M ${points[0][0]} ${points[0][1]}`;
  const deltaX = [];
  const slope = [];
  for (let index = 0; index < count - 1; index += 1) {
    deltaX[index] = points[index + 1][0] - points[index][0] || 1;
    slope[index] = (points[index + 1][1] - points[index][1]) / deltaX[index];
  }
  const tangent = [slope[0]];
  for (let index = 1; index < count - 1; index += 1) {
    tangent[index] = slope[index - 1] * slope[index] <= 0 ? 0 : (slope[index - 1] + slope[index]) / 2;
  }
  tangent[count - 1] = slope[count - 2];
  for (let index = 0; index < count - 1; index += 1) {
    if (Math.abs(slope[index]) < 1e-6) {
      tangent[index] = 0;
      tangent[index + 1] = 0;
    } else {
      const a = tangent[index] / slope[index];
      const b = tangent[index + 1] / slope[index];
      const hypot = a * a + b * b;
      if (hypot > 9) {
        const scale = 3 / Math.sqrt(hypot);
        tangent[index] = scale * a * slope[index];
        tangent[index + 1] = scale * b * slope[index];
      }
    }
  }
  let path = `M ${points[0][0]} ${points[0][1]}`;
  for (let index = 0; index < count - 1; index += 1) {
    const control1x = points[index][0] + deltaX[index] / 3;
    const control1y = points[index][1] + (tangent[index] * deltaX[index]) / 3;
    const control2x = points[index + 1][0] - deltaX[index] / 3;
    const control2y = points[index + 1][1] - (tangent[index + 1] * deltaX[index]) / 3;
    path += ` C ${control1x} ${control1y}, ${control2x} ${control2y}, ${points[index + 1][0]} ${points[index + 1][1]}`;
  }
  return path;
}
