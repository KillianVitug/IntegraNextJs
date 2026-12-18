import { expect, test, type Page, type TestInfo } from "@playwright/test";

const adminEmail = process.env.PLAYWRIGHT_ADMIN_EMAIL;
const adminPassword = process.env.PLAYWRIGHT_ADMIN_PASSWORD;
const payrollYear = process.env.PLAYWRIGHT_PAYROLL_YEAR ?? String(new Date().getFullYear());

const routes = [
  { slug: "estimate", path: "/payroll/provisional", heading: /^Payroll estimate$/i },
  { slug: "review-finalize", path: "/payroll", heading: /^Review & finalize payroll$/i },
  { slug: "reports-payslips", path: "/payroll/outputs", heading: /^Reports & payslips$/i },
  { slug: "detailed-reports", path: "/payroll/report", heading: /^Detailed payroll reports$/i },
  { slug: "earnings-deductions", path: "/payroll/account-code", heading: /^Add earnings or deductions$/i },
  { slug: "attendance-details", path: "/payroll/attendance-details", heading: /^Attendance details & totals$/i },
  { slug: "held-time", path: "/payroll/attendance-hold", heading: /^Held-time decisions$/i },
  { slug: "replace-payroll", path: "/payroll/manual", heading: /^Replace employee payroll$/i },
  { slug: "special-runs", path: "/payroll/special-run", heading: /^Special runs$/i },
  { slug: "payroll-setup", path: "/payroll/settings", heading: /^Payroll setup$/i },
  { slug: "account-code-definitions", path: "/constants/accountCode/form", heading: /^Account-code definitions$/i },
] as const;

async function login(page: Page) {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.locator("#login-email").fill(adminEmail ?? "");
  await page.locator("#login-password").fill(adminPassword ?? "");
  const loginForm = page.locator("form").filter({ has: page.locator("#login-email") });
  await Promise.all([
    page.waitForURL(/\/home(?:\?|$)/, { timeout: 30_000 }).catch(() => null),
    loginForm.getByRole("button", { name: /^Login$/ }).click(),
  ]);
  await expect(page).toHaveURL(/\/home(?:\?|$)/);
}

async function readPayrollContext(page: Page) {
  await page.goto(`/payroll?year=${payrollYear}`, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: /^Review & finalize payroll$/i })).toBeVisible();
  await page.waitForTimeout(250);
  const source = new URL(page.url());
  const context = new URLSearchParams();
  for (const key of ["year", "periodId", "group", "runId"]) {
    const value = source.searchParams.get(key);
    if (value) context.set(key, value);
  }
  if (!context.has("year")) context.set("year", payrollYear);
  return context;
}

async function checkWorkshopPage(page: Page, route: typeof routes[number], context: URLSearchParams, testInfo: TestInfo) {
  const query = context.toString();
  const separator = route.path.includes("?") ? "&" : "?";
  await page.goto(`${route.path}${query ? `${separator}${query}` : ""}`, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { level: 1, name: route.heading })).toBeVisible();
  // The existing global admin header uses a 750 ms entrance animation. Measure
  // the settled page instead of its intentional off-canvas starting frame.
  await page.waitForTimeout(900);

  const workshop = page.locator('[aria-label="Payroll workshop navigation"]');
  await expect(workshop).toBeVisible();
  const workflowLinks = workshop.locator('nav[aria-label="Main payroll workflow"] a');
  await expect(workflowLinks).toHaveCount(3);
  for (let index = 0; index < 3; index += 1) {
    const box = await workflowLinks.nth(index).boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  }

  const firstHeadingLevel = await page.locator("h1, h2, h3, h4, h5, h6").first().evaluate((heading) => heading.tagName);
  expect(firstHeadingLevel).toBe("H1");
  const overflow = await page.evaluate(() => ({
    documentWidth: document.documentElement.scrollWidth,
    viewportWidth: document.documentElement.clientWidth,
    elements: [...document.querySelectorAll<HTMLElement>("body *")]
      .map((element) => ({ element, rect: element.getBoundingClientRect() }))
      .filter(({ rect }) => rect.right > document.documentElement.clientWidth + 1 || rect.left < -1)
      .slice(0, 10)
      .map(({ element, rect }) => ({
        tag: element.tagName,
        className: element.className,
        text: element.innerText?.slice(0, 80),
        left: Math.round(rect.left),
        right: Math.round(rect.right),
        width: Math.round(rect.width),
      })),
  }));
  expect(overflow.documentWidth, JSON.stringify(overflow, null, 2)).toBeLessThanOrEqual(overflow.viewportWidth + 1);

  await page.screenshot({ path: testInfo.outputPath(`${route.slug}.png`), fullPage: true });
}

test.describe("payroll workshop UI", () => {
  test.skip(
    !adminEmail || !adminPassword,
    "Set PLAYWRIGHT_ADMIN_EMAIL and PLAYWRIGHT_ADMIN_PASSWORD to run the read-only payroll workshop review.",
  );

  test.describe("desktop automated review", () => {
    test.use({ viewport: { width: 1440, height: 900 } });

    test("all included pages use the guided workshop hierarchy", async ({ page }, testInfo) => {
      await login(page);
      const context = await readPayrollContext(page);
      for (const route of routes) await checkWorkshopPage(page, route, context, testInfo);
      await testInfo.attach("review-scope", {
        body: Buffer.from("Automated desktop browser review. Read-only navigation and layout assertions only; no payroll mutation action was triggered."),
        contentType: "text/plain",
      });
    });

    test("main workflow navigation retains payroll context and browser history", async ({ page }) => {
      await login(page);
      const context = await readPayrollContext(page);
      await page.goto(`/payroll/provisional?${context}`, { waitUntil: "domcontentloaded" });
      await page.getByRole("link", { name: /^2\. Review & finalize$/i }).click();
      await expect(page.getByRole("heading", { name: /^Review & finalize payroll$/i })).toBeVisible();
      const reviewUrl = new URL(page.url());
      for (const key of ["year", "periodId", "group", "runId"]) {
        if (context.get(key)) expect(reviewUrl.searchParams.get(key)).toBe(context.get(key));
      }
      await page.goBack({ waitUntil: "domcontentloaded" });
      await expect(page.getByRole("heading", { name: /^Payroll estimate$/i })).toBeVisible();
    });
  });

  test.describe("phone-emulated automated review", () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

    test("all included pages remain readable without page-level horizontal overflow", async ({ page }, testInfo) => {
      await login(page);
      const context = await readPayrollContext(page);
      for (const route of routes) await checkWorkshopPage(page, route, context, testInfo);
      await testInfo.attach("review-scope", {
        body: Buffer.from("Automated 390x844 viewport emulation. This is not a measured physical-phone or human journey. No payroll mutation action was triggered."),
        contentType: "text/plain",
      });
    });
  });
});
