import bcrypt from "bcryptjs";
import { getPool } from "./db.js";
import { ensurePortalDetails } from "./portalData.js";

export async function initDatabase() {
  const pool = await getPool();

  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id INT AUTO_INCREMENT PRIMARY KEY,
      username VARCHAR(60) NOT NULL UNIQUE,
      password_hash VARCHAR(255) NOT NULL,
      full_name VARCHAR(120) NOT NULL,
      role ENUM('admin', 'bredaadmin', 'district') NOT NULL,
      district VARCHAR(80) NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS plants (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(180) NOT NULL,
      ucid VARCHAR(40) NOT NULL UNIQUE,
      district VARCHAR(80) NOT NULL,
      capacity_kw DECIMAL(10,2) NOT NULL,
      status ENUM('online', 'offline') NOT NULL DEFAULT 'online',
      commissioned_on DATE NULL,
      inverter_count INT NOT NULL DEFAULT 1,
      maintenance_state ENUM('none', 'scheduled', 'active') NOT NULL DEFAULT 'none',
      maintenance_note VARCHAR(500) NULL,
      maintenance_from DATE NULL,
      maintenance_until DATE NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_plants_district (district),
      INDEX idx_plants_status (status)
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS devices (
      id INT AUTO_INCREMENT PRIMARY KEY,
      plant_id INT NOT NULL,
      device_code VARCHAR(40) NOT NULL UNIQUE,
      serial_no VARCHAR(40) NOT NULL,
      model VARCHAR(80) NOT NULL,
      capacity_kw DECIMAL(10,2) NOT NULL,
      status ENUM('online', 'offline') NOT NULL DEFAULT 'online',
      active_kw DECIMAL(10,2) NOT NULL DEFAULT 0,
      temp_c DECIMAL(5,1) NOT NULL DEFAULT 0,
      mppt_count INT NOT NULL DEFAULT 2,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT fk_devices_plant FOREIGN KEY (plant_id) REFERENCES plants(id) ON DELETE CASCADE,
      INDEX idx_devices_plant (plant_id)
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS alerts (
      id INT AUTO_INCREMENT PRIMARY KEY,
      plant_id INT NOT NULL,
      device_id INT NULL,
      title VARCHAR(180) NOT NULL,
      description VARCHAR(500) NOT NULL,
      severity ENUM('CRITICAL', 'HIGH', 'MEDIUM', 'LOW') NOT NULL,
      status ENUM('open', 'closed') NOT NULL DEFAULT 'open',
      opened_at DATETIME NOT NULL,
      closed_at DATETIME NULL,
      created_by INT NULL,
      CONSTRAINT fk_alerts_plant FOREIGN KEY (plant_id) REFERENCES plants(id) ON DELETE CASCADE,
      CONSTRAINT fk_alerts_device FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE SET NULL,
      INDEX idx_alerts_plant (plant_id),
      INDEX idx_alerts_status (status)
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS readings (
      id INT AUTO_INCREMENT PRIMARY KEY,
      plant_id INT NOT NULL,
      reading_date DATE NOT NULL,
      hour TINYINT NOT NULL,
      power_kw DECIMAL(10,2) NOT NULL,
      energy_kwh DECIMAL(10,2) NOT NULL,
      CONSTRAINT fk_readings_plant FOREIGN KEY (plant_id) REFERENCES plants(id) ON DELETE CASCADE,
      UNIQUE KEY uniq_reading (plant_id, reading_date, hour)
    )
  `);

  const [existing] = await pool.query("SELECT COUNT(*) AS count FROM users");
  if (existing[0].count > 0) {
    await ensurePortalDetails(pool);
    return;
  }

  const accounts = [
    ["admin", "Admin@123", "System Admin", "admin", null],
    ["bredaadmin", "Breda@123", "Statewide Viewer", "bredaadmin", null],
    ["bhagalpur", "District@123", "Bhagalpur Viewer", "district", "BHAGALPUR"],
    ["gaya", "District@123", "Gaya Viewer", "district", "GAYA"],
  ];

  for (const [username, password, fullName, role, district] of accounts) {
    const passwordHash = await bcrypt.hash(password, 10);
    await pool.query(
      "INSERT INTO users (username, password_hash, full_name, role, district) VALUES (?, ?, ?, ?, ?)",
      [username, passwordHash, fullName, role, district],
    );
  }

  await ensurePortalDetails(pool);
}

