import ApexCharts from "apexcharts";
import { useEffect, useRef } from "react";

const PALETTE = ["#0284c7", "#10b981", "#f59e0b", "#8b5cf6", "#ef4444", "#06b6d4"];

function clockLabel(value) {
  const total = Math.round(Number(value) * 60);
  const hour = Math.floor(total / 60);
  const minute = total % 60;
  if (hour < 0 || hour > 24) return "";
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function buildOptions(spec) {
  const bar = spec.type === "bar";
  const digits = spec.digits ?? 2;
  const unit = spec.unit || "";
  return {
    chart: {
      type: bar ? "bar" : spec.type === "line" ? "line" : "area",
      height: 360,
      fontFamily: "Inter, Segoe UI, sans-serif",
      toolbar: {
        show: true,
        tools: { download: true, zoom: !bar, zoomin: !bar, zoomout: !bar, pan: !bar, reset: true },
      },
      animations: { enabled: false },
    },
    series: spec.series,
    colors: spec.colors || PALETTE,
    markers: { size: 0, hover: { size: 4 } },
    stroke: {
      curve: spec.curve || "straight",
      width: bar ? 0 : 2.5,
      lineCap: "round",
      dashArray: (spec.series || []).map((item) => item.dash || 0),
    },
    fill: bar
      ? { opacity: 1 }
      : spec.axis === "datetime"
        ? { type: "solid", opacity: (spec.series || []).map((item, index) => (index === 0 ? 0.22 : 0)) }
        : {
          type: "gradient",
          gradient: { shadeIntensity: 0, opacityFrom: 0.9, opacityTo: 0.45, stops: [0, 100] },
        },
    dataLabels: { enabled: false },
    plotOptions: bar ? { bar: { borderRadius: 4, columnWidth: spec.series[0]?.data?.length > 20 ? "70%" : "46%" } } : {},
    xaxis: bar
      ? {
        categories: spec.categories,
        labels: {
          rotate: (spec.categories || []).length > 16 ? -45 : 0,
          style: { fontSize: "10px", colors: "#475569", fontWeight: 600 },
        },
      }
      : spec.axis === "datetime"
        ? {
          type: "datetime",
          labels: {
            datetimeUTC: false,
            format: "dd MMM HH:mm",
            style: { fontSize: "10px", colors: "#475569", fontWeight: 600 },
          },
          tooltip: { enabled: false },
        }
        : {
          type: "numeric",
          min: 0,
          max: 24,
          tickAmount: 12,
          labels: {
            formatter: (value) => {
              const hour = Math.round(value);
              if (hour < 0 || hour > 24) return "";
              return `${String(hour).padStart(2, "0")}:00`;
            },
            style: { fontSize: "10px", colors: "#475569", fontWeight: 600 },
          },
          tooltip: { enabled: false },
        },
    yaxis: spec.yAxes?.length
      ? spec.series.map((item, index) => {
        const axis = spec.yAxes[item.yAxis || 0] || spec.yAxes[0];
        const first = spec.series.findIndex((series) => (series.yAxis || 0) === (item.yAxis || 0)) === index;
        return {
          seriesName: item.name,
          opposite: Boolean(axis.opposite),
          show: first,
          min: 0,
          forceNiceScale: true,
          title: first ? { text: axis.title, style: { fontSize: "11px", color: "#64748b", fontWeight: 600 } } : undefined,
          labels: {
            formatter: (value) => Number(value || 0).toFixed(axis.digits ?? 0),
            style: { fontSize: "11px", colors: "#64748b" },
          },
        };
      })
      : {
        min: 0,
        title: { text: spec.yTitle, style: { fontSize: "11px", color: "#64748b", fontWeight: 600 } },
        labels: {
          formatter: (value) => `${Number(value || 0).toFixed(digits)}${unit ? ` ${unit}` : ""}`,
          style: { fontSize: "11px", colors: "#64748b" },
        },
      },
    tooltip: {
      shared: true,
      intersect: false,
      x: {
        formatter: (value) => (bar
          ? value
          : spec.axis === "datetime"
            ? new Date(value).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })
            : clockLabel(value)),
      },
      y: {
        formatter: (value) => (spec.axis === "datetime"
          ? Number(value || 0).toFixed(2)
          : `${Number(value || 0).toFixed(digits)}${unit ? ` ${unit}` : ""}`),
      },
    },
    legend: {
      show: spec.series.length > 1,
      position: spec.axis === "datetime" ? "bottom" : "top",
      horizontalAlign: "center",
      fontWeight: 600,
      fontSize: "12px",
    },
    grid: { borderColor: "#e7eef3", strokeDashArray: 4 },
  };
}

function clickedPointIndex(event, config) {
  const bar = event?.target?.closest?.(".apexcharts-bar-area, .apexcharts-marker");
  const fromBar = Number(bar?.getAttribute("j"));
  if (Number.isInteger(fromBar) && fromBar >= 0) return fromBar;
  const fromConfig = Number(config?.dataPointIndex);
  if (Number.isInteger(fromConfig) && fromConfig >= 0) return fromConfig;
  return -1;
}

export function AnalyticsChart({ spec }) {
  const host = useRef(null);
  const specRef = useRef(spec);
  specRef.current = spec;
  const signature = JSON.stringify({
    type: spec?.type,
    axis: spec?.axis,
    title: spec?.yTitle,
    categories: spec?.categories,
    series: spec?.series,
  });

  useEffect(() => {
    const parent = host.current;
    if (!parent || !specRef.current?.series?.length) return undefined;
    const el = document.createElement("div");
    parent.replaceChildren(el);
    const options = buildOptions(specRef.current);
    options.chart.events = {
      dataPointSelection(event, _chart, config) {
        const current = specRef.current;
        const index = clickedPointIndex(event, config);
        if (!current?.onSelect || index < 0) return;
        current.onSelect(index, current.categories?.[index]);
      },
    };
    const chart = new ApexCharts(el, options);
    chart.render();
    return () => {
      chart.destroy();
      el.remove();
    };
  }, [signature]);

  if (!spec?.series?.some((item) => item.data?.length)) {
    return <p className="muted" style={{ padding: "12px" }}>No points in this range.</p>;
  }
  return <div className="analytics-chart" ref={host} />;
}

export function areaSeries(name, points, field = "value") {
  return [{
    name,
    data: (points || []).map((point) => [Number(point.x ?? point.label), Number(point[field] || 0)]),
  }];
}

export function barSeries(name, points) {
  return [{ name, data: (points || []).map((point) => Number(point.value || 0)) }];
}
