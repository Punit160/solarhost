const TOKEN_KEY = "breda_token";
const USER_KEY = "breda_user";

export function getStoredUser() {
  try {
    return JSON.parse(localStorage.getItem(USER_KEY) || "null");
  } catch {
    return null;
  }
}

export function saveSession(token, user) {
  localStorage.setItem(TOKEN_KEY, token);
  localStorage.setItem(USER_KEY, JSON.stringify(user));
}

export function clearSession() {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
}

export async function downloadFile(path, filename) {
  const token = localStorage.getItem(TOKEN_KEY);
  const response = await fetch(path, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!response.ok) throw new Error("Download failed");
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function uploadFailure(xhr, data) {
  if (data?.message) return data.message;
  const text = String(xhr.responseText || "");
  if (xhr.status === 413 || /entity too large|request entity too large/i.test(text)) {
    return "This workbook is too large. Split it by month and upload each file.";
  }
  if (xhr.status === 502 || xhr.status === 504) {
    return "The portal timed out while saving this workbook. Split it by month and upload again.";
  }
  if (!xhr.status) return "The upload did not reach the portal. Check that the server is running.";
  return `Upload failed (${xhr.status}).`;
}

export function uploadJson(path, body, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", path);
    xhr.setRequestHeader("Content-Type", "application/json");
    const token = localStorage.getItem(TOKEN_KEY);
    if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable) return;
      onProgress?.(Math.min(99, Math.round((event.loaded / event.total) * 100)), "upload");
    };
    xhr.upload.onload = () => onProgress?.(100, "save");
    xhr.onload = () => {
      let data = {};
      try {
        data = JSON.parse(xhr.responseText || "{}");
      } catch {
        data = {};
      }
      if (xhr.status === 401 && !path.startsWith("/api/auth/login")) {
        clearSession();
        if (window.location.pathname !== "/login") window.location.assign("/login");
      }
      if (xhr.status >= 400) {
        const error = new Error(uploadFailure(xhr, data));
        error.details = Array.isArray(data.errors) ? data.errors : [];
        error.data = data;
        reject(error);
        return;
      }
      resolve(data);
    };
    xhr.onerror = () => reject(new Error("Upload failed. Check the connection and try again."));
    xhr.send(JSON.stringify(body));
  });
}

export async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body && !(options.body instanceof FormData) && !headers["Content-Type"]) {
    headers["Content-Type"] = "application/json";
  }
  const token = localStorage.getItem(TOKEN_KEY);
  if (token) headers.Authorization = `Bearer ${token}`;

  const response = await fetch(path, { ...options, headers });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401 && !path.startsWith("/api/auth/login")) {
    clearSession();
    if (window.location.pathname !== "/login") window.location.assign("/login");
  }
  if (!response.ok) throw new Error(data.message || "Request failed");
  return data;
}

export function roleLabel(role) {
  if (role === "admin") return "Admin";
  if (role === "bredaadmin") return "Statewide view";
  return "District view";
}

export function formatNumber(value, digits = 0) {
  return Number(value || 0).toLocaleString("en-IN", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export function formatDay(value) {
  if (!value) return "—";
  const [year, month, day] = String(value).slice(0, 10).split("-");
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  if (!year || !month || !day) return String(value);
  return `${day} ${months[Number(month) - 1]} ${year}`;
}

export function formatSheetStamp(value) {
  const text = String(value ?? "").trim();
  if (!text) return "—";
  if (/^\d+(\.\d+)?$/.test(text)) {
    const serial = Number(text);
    if (serial >= 20000 && serial <= 80000) {
      const whole = Math.floor(serial + 1e-6);
      const fraction = Math.max(0, serial - whole);
      const iso = new Date(Date.UTC(1899, 11, 30) + whole * 86400000).toISOString().slice(0, 10);
      const day = formatDay(iso).replace(/^0/, "");
      const minutes = Math.round(fraction * 24 * 60);
      if (minutes <= 0) return day;
      const hour = Math.floor(minutes / 60) % 24;
      const suffix = hour >= 12 ? "pm" : "am";
      const shown = hour % 12 || 12;
      return `${day}, ${shown}:${String(minutes % 60).padStart(2, "0")} ${suffix}`;
    }
  }
  return text;
}

export function formatWhen(value) {
  if (!value) return "—";
  const text = String(value).trim();
  const hasZone = /[zZ]|[+-]\d{2}:?\d{2}$/.test(text);
  const date = new Date(hasZone ? text.replace(" ", "T") : `${text.replace(" ", "T")}+05:30`);
  if (Number.isNaN(date.getTime())) return formatDay(value);
  return date.toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function queryString(params) {
  const search = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== "" && value !== "all") {
      search.set(key, value);
    }
  });
  const text = search.toString();
  return text ? `?${text}` : "";
}
