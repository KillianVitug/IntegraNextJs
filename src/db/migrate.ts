import { neonConfig, Pool } from "@neondatabase/serverless";
import { config } from "dotenv";
import ws from "ws";
import { migrateRelease } from "./releaseMigrations.mjs";

async function main() {
  config({ path: ".env.local" });
  if (!process.env.DATABASE_URL) throw new Error("Missing DATABASE_URL");
  neonConfig.webSocketConstructor = ws;
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const count = await migrateRelease({
        query: (sql: string, params?: unknown[]) => client.query(sql, params),
        exec: (sql: string) => client.query(sql),
      }, process.argv.find(arg => arg.startsWith("--reviewed-through="))?.split("=")[1]);
      await client.query("COMMIT");
      console.log("Migrations applied", count);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

main().catch(error => {
  console.error("Migration stopped", error.code ?? error.message);
  process.exitCode = 1;
});
