import { config as loadEnv } from "dotenv";

loadEnv({ path: ".env.local" });

function databaseIdentity(value: string) {
  const parsed = new URL(value);
  return `${parsed.protocol}//${parsed.hostname}:${parsed.port || "default"}${parsed.pathname}`;
}

export function requirePhase1TestDatabaseUrl() {
  const testUrl = process.env.PHASE1_TEST_DATABASE_URL?.trim();
  if (!testUrl) {
    throw new Error(
      "PHASE1_TEST_DATABASE_URL is required for Phase 1 workflow acceptance.",
    );
  }

  const applicationUrl = process.env.DATABASE_URL?.trim();
  if (
    applicationUrl &&
    databaseIdentity(applicationUrl) === databaseIdentity(testUrl)
  ) {
    throw new Error(
      "PHASE1_TEST_DATABASE_URL must identify a different database from DATABASE_URL.",
    );
  }

  return testUrl;
}
