import { defineConfig, devices } from "@playwright/test";
import { requirePhase1TestDatabaseUrl } from "./tests/e2e/phase1-test-env";

const testDatabaseUrl = requirePhase1TestDatabaseUrl();
process.env.DATABASE_URL = testDatabaseUrl;

const baseURL = "http://127.0.0.1:3101";

export default defineConfig({
  testDir: "./tests/e2e",
  testMatch: "phase1-foundation.spec.ts",
  globalSetup: "./tests/e2e/phase1-global-setup.ts",
  fullyParallel: false,
  workers: 1,
  timeout: 180_000,
  expect: { timeout: 15_000 },
  outputDir: "test-results/phase1-playwright-artifacts",
  reporter: [
    ["list"],
    ["html", { outputFolder: "playwright-report/phase1", open: "never" }],
  ],
  use: {
    baseURL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "firefox", use: { ...devices["Desktop Firefox"] } },
  ],
  webServer: {
    command: "npm run start -- -p 3101",
    url: baseURL,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      ...process.env,
      DATABASE_URL: testDatabaseUrl,
      APP_BASE_URL: baseURL,
      AUTH_TEMP_PASSWORD_REVEAL_KEY:
        "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=",
      EMPLOYMENT_RECONCILE_SECRET: "phase1-local-reconcile-secret",
    },
  },
});
