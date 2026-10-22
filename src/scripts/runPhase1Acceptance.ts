import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { config as loadEnv } from "dotenv";

loadEnv({ path: ".env.local" });

const EXISTING_PAYROLL_READINESS_CHECKS = [
  "verify:attendance-parser",
  "verify:leave-functionality",
  "verify:loan-functionality",
  "verify:salary-normalization",
  "verify:payroll-account-code-import",
  "verify:statutory-rate-import",
] as const;

function databaseIdentity(value: string) {
  const parsed = new URL(value);
  return `${parsed.protocol}//${parsed.hostname}:${parsed.port || "default"}${parsed.pathname}`;
}

function run(command: string, args: string[]) {
  const executable = process.platform === "win32" ? `${command}.cmd` : command;
  const result = spawnSync(executable, args, {
    cwd: process.cwd(),
    env: process.env,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} exited with ${result.status}.`);
  }
}

function requireAcceptanceEnvironment() {
  const testUrl = process.env.PHASE1_TEST_DATABASE_URL?.trim();
  assert.ok(testUrl, "PHASE1_TEST_DATABASE_URL is required.");
  const applicationUrl = process.env.DATABASE_URL?.trim();
  assert.notEqual(
    applicationUrl ? databaseIdentity(applicationUrl) : null,
    databaseIdentity(testUrl),
    "The Phase 1 test database must be isolated from DATABASE_URL.",
  );
  return testUrl;
}

function assertHrmsAuditHasNoSkips() {
  const report = JSON.parse(
    readFileSync("test-results/hrms-audit.json", "utf8"),
  ) as {
    summary?: { errors?: number };
    checks?: Array<{ name?: string; status?: string; details?: string }>;
  };
  assert.equal(report.summary?.errors ?? 0, 0, "HRMS audit contains errors.");
  const skipped = report.checks?.filter((check) => check.status === "skip") ?? [];
  assert.deepEqual(
    skipped,
    [],
    `HRMS audit skipped: ${skipped.map((check) => check.name).join(", ")}`,
  );
}

async function main() {
  const testUrl = requireAcceptanceEnvironment();
  process.env.DATABASE_URL = testUrl;
  run("npm", ["run", "lint"]);
  run("npm", ["run", "verify:phase1-foundation"]);
  for (const check of EXISTING_PAYROLL_READINESS_CHECKS) {
    run("npm", ["run", check]);
  }
  run("npm", ["run", "verify:phase1-workflows"]);
  run("npm", ["run", "build"]);
  run("npm", ["run", "e2e:phase1-foundation"]);

  const fixtureModule = await import("../../tests/e2e/phase1-fixtures");
  const fixtures = await fixtureModule.seedPhase1Fixtures("acceptance");
  process.env.PLAYWRIGHT_ADMIN_EMAIL = fixtures.personas.system.email;
  process.env.PLAYWRIGHT_ADMIN_PASSWORD = fixtures.personas.system.password;
  process.env.PLAYWRIGHT_EMPLOYEE_EMAIL = fixtures.personas.employee.email;
  process.env.PLAYWRIGHT_EMPLOYEE_PASSWORD = fixtures.personas.employee.password;
  process.env.PLAYWRIGHT_MANAGER_EMAIL = fixtures.personas.manager.email;
  process.env.PLAYWRIGHT_MANAGER_PASSWORD = fixtures.personas.manager.password;

  try {
    run("npm", ["run", "e2e:hrms-audit"]);
    assertHrmsAuditHasNoSkips();
    run("npm", ["run", "e2e:manager-legacy"]);
    run("git", ["diff", "--check"]);
    console.log("Phase 1 acceptance completed without skipped role scenarios.");
  } finally {
    await fixtureModule.cleanupPhase1Fixtures(fixtures.prefix);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
