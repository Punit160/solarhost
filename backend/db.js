import mysql from "mysql2/promise";

export const dbConfig = {
  host: process.env.DB_HOST || "127.0.0.1",
  port: Number(process.env.DB_PORT) || 3306,
  user: process.env.DB_USER || "root",
  password: process.env.DB_PASSWORD || "",
  database: process.env.DB_NAME || "bredageneration",
  waitForConnections: true,
  connectionLimit: 10,
  dateStrings: true,
};

let pool;

export async function getPool() {
  if (pool) return pool;

  const connection = await mysql.createConnection({
    host: dbConfig.host,
    port: dbConfig.port,
    user: dbConfig.user,
    password: dbConfig.password,
  });
  await connection.query(
    `CREATE DATABASE IF NOT EXISTS \`${dbConfig.database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
  );
  await connection.end();

  pool = mysql.createPool({ ...dbConfig, timezone: "+05:30" });
  const seen = new WeakSet();
  const open = pool.getConnection.bind(pool);
  const withIndiaTime = async (connection) => {
    if (!seen.has(connection)) {
      await connection.query("SET time_zone = '+05:30'");
      seen.add(connection);
    }
    return connection;
  };
  pool.getConnection = async () => withIndiaTime(await open());
  pool.query = async (sql, values) => {
    const connection = await pool.getConnection();
    try {
      return await connection.query(sql, values);
    } finally {
      connection.release();
    }
  };
  return pool;
}
