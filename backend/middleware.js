import jwt from "jsonwebtoken";
import { getPool } from "./db.js";

export function publicUser(user) {
  return {
    id: user.id,
    username: user.username,
    fullName: user.full_name ?? user.fullName,
    role: user.role,
    district: user.district,
  };
}

export async function requireAuth(req, res, next) {
  try {
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    if (!token) return res.status(401).json({ message: "Sign in required" });

    const payload = jwt.verify(token, process.env.JWT_SECRET || "breda-rms-dev-secret");
    const pool = await getPool();
    const [rows] = await pool.query(
      "SELECT id, username, full_name, role, district FROM users WHERE id = ?",
      [payload.id],
    );
    if (!rows[0]) return res.status(401).json({ message: "Sign in required" });

    req.user = publicUser(rows[0]);
    next();
  } catch {
    res.status(401).json({ message: "Session expired. Sign in again." });
  }
}

export function requireAdmin(req, res, next) {
  if (req.user?.role !== "admin") {
    return res.status(403).json({ message: "Only admin can do this" });
  }
  next();
}

export function scopeParts(user, district) {
  const parts = [];
  const params = [];
  if (user.role === "district") {
    parts.push("p.district = ?");
    params.push(user.district);
  } else if (district && district !== "all") {
    parts.push("p.district = ?");
    params.push(district);
  }
  return { parts, params };
}
