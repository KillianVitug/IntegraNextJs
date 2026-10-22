import { neon } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-http";
import { migrate } from "drizzle-orm/neon-http/migrator";
import { requirePhase1TestDatabaseUrl } from "./phase1-test-env";

export default async function phase1GlobalSetup() {
  const testUrl = requirePhase1TestDatabaseUrl();
  process.env.DATABASE_URL = testUrl;

  const database = drizzle(neon(testUrl));
  await migrate(database, { migrationsFolder: "src/db/migrations" });
}
