import { expect, test, type Browser, type Page } from "@playwright/test";
import { and, desc, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import {
  adminAuditEvents,
  authAccounts,
  authSessions,
  employeeEmploymentStatusEvents,
  employeeProfileChangeRequests,
  employeesOtherReferences,
} from "@/db/schema";
import { reconcileEmploymentStatusEvents } from "@/lib/employmentLifecycle";
import { verifyPassword } from "@/lib/auth/crypto";
import {
  cleanupPhase1Fixtures,
  seedPhase1Fixtures,
  type Phase1Fixtures,
  type Phase1Persona,
} from "./phase1-fixtures";

test.describe.configure({ mode: "serial" });

let fixtures: Phase1Fixtures;

async function login(page: Page, persona: Phase1Persona) {
  await page.goto("/");
  await page.locator("#login-email").fill(persona.email);
  await page.locator("#login-password").fill(persona.password);
  await page.getByRole("button", { name: "Login", exact: true }).click();
  await expect(page).not.toHaveURL(/\?loginError=/);
}

async function withPersonaPage(
  browser: Browser,
  persona: Phase1Persona,
  callback: (page: Page) => Promise<void>,
) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await login(page, persona);
    await callback(page);
  } finally {
    await context.close();
  }
}

test.beforeAll(async ({}, workerInfo) => {
  fixtures = await seedPhase1Fixtures(workerInfo.project.name);
});

test.afterAll(async () => {
  if (fixtures) await cleanupPhase1Fixtures(fixtures.prefix);
});

test("activates a pending employee with the derived initial password", async ({
  page,
}) => {
  const pending = fixtures.personas.pending;
  const permanentPassword = "Six123";
  await page.goto("/");
  await page.locator("#login-email").fill(pending.email);
  await page.locator("#login-password").fill(`${pending.password}-wrong`);
  await page.getByRole("button", { name: "Login", exact: true }).click();
  await expect(page.getByText("Invalid email or password.")).toBeVisible();

  await page.locator("#login-password").fill(pending.password);
  await page.getByRole("button", { name: "Login", exact: true }).click();
  await expect(page.getByText("Set permanent password")).toBeVisible();
  await expect(page.locator("#new-password")).toHaveAttribute("minlength", "6");
  await page.locator("#new-password").fill("12345");
  await page.locator("#confirm-password").fill("12345");
  await page.getByRole("button", { name: "Save password and continue" }).click();
  await expect(page.getByText("Set permanent password")).toBeVisible();

  await page.locator("#new-password").fill(permanentPassword);
  await page.locator("#confirm-password").fill(permanentPassword);
  await page.getByRole("button", { name: "Save password and continue" }).click();
  await expect(page).toHaveURL(/\/employeeHome(?:\?|$)/);

  const account = await db.query.authAccounts.findFirst({
    where: eq(authAccounts.id, pending.accountId),
  });
  expect(account?.status).toBe("Active");
  expect(account?.mustSetPassword).toBe(false);
  expect(await verifyPassword(permanentPassword, account!.passwordHash!)).toBe(true);
  expect(await verifyPassword(pending.password, account!.passwordHash!)).toBe(false);
});

test("enforces the Phase 1 role and API permission matrix", async ({
  browser,
  request,
}) => {
  const anonymousApi = await request.get(
    `/api/employees/${fixtures.personas.employee.employeeId}/SalaryRateHistory`,
  );
  expect(anonymousApi.status()).toBe(401);

  await withPersonaPage(browser, fixtures.personas.employee, async (page) => {
    await expect(page).toHaveURL(/\/employeeHome(?:\?|$)/);
    const forbiddenApi = await page.request.get(
      `/api/employees/${fixtures.personas.employee.employeeId}/SalaryRateHistory`,
    );
    expect(forbiddenApi.status()).toBe(403);
    const hiddenOwnedResource = await page.request.get(
      "/api/employee-profile-files/00000000-0000-0000-0000-000000000001",
    );
    expect(hiddenOwnedResource.status()).toBe(404);
    await page.goto("/employeeReadiness");
    await expect(page).not.toHaveURL(/\/employeeReadiness/);
  });

  await withPersonaPage(browser, fixtures.personas.manager, async (page) => {
    await expect(page).toHaveURL(/\/managerHome(?:\?|$)/);
    await page.goto("/employeeReadiness");
    await expect(page).not.toHaveURL(/\/employeeReadiness/);
  });

  await withPersonaPage(browser, fixtures.personas.hr, async (page) => {
    await expect(page).toHaveURL(/\/home(?:\?|$)/);
    await page.goto("/employeeReadiness");
    await expect(page.getByRole("heading", { name: "Employee Readiness" })).toBeVisible();
    await page.goto("/access-management");
    await expect(page).not.toHaveURL(/\/access-management/);
  });

  await withPersonaPage(browser, fixtures.personas.system, async (page) => {
    await expect(page).toHaveURL(/\/home(?:\?|$)/);
    await page.goto("/access-management");
    await expect(page.getByRole("heading", { name: "Access Management" })).toBeVisible();
  });
});

test("approves a profile email change atomically and revokes the employee session", async ({
  browser,
}) => {
  const employeeContext = await browser.newContext();
  const employeePage = await employeeContext.newPage();
  await login(employeePage, fixtures.personas.employee);
  await employeePage.goto("/employeeProfile/requests");
  const changedEmail = `updated.${fixtures.prefix.toLowerCase()}@phase1.example.test`;
  await employeePage.locator("#email").fill(changedEmail);
  await employeePage.locator("#requestReason").fill("Phase 1 acceptance test");
  await employeePage.getByRole("button", { name: "Submit request" }).click();
  await expect(employeePage.getByText("Pending", { exact: true })).toBeVisible();

  await withPersonaPage(browser, fixtures.personas.hr, async (page) => {
    await page.goto("/employeeMaster/profile-change-requests");
    const requestCard = page.locator("article").filter({ hasText: "Phase1employee" });
    await expect(requestCard).toBeVisible();
    await requestCard.getByRole("button", { name: "Approve" }).click();
    await expect(requestCard).not.toBeVisible();
  });

  const request = await db.query.employeeProfileChangeRequests.findFirst({
    where: eq(
      employeeProfileChangeRequests.employeeId,
      fixtures.personas.employee.employeeId,
    ),
    orderBy: [desc(employeeProfileChangeRequests.createdAt)],
  });
  expect(request?.status).toBe("Approved");
  const references = await db.query.employeesOtherReferences.findFirst({
    where: eq(
      employeesOtherReferences.employeeId,
      fixtures.personas.employee.employeeId,
    ),
  });
  expect(references?.email).toBe(changedEmail);
  const activeSession = await db.query.authSessions.findFirst({
    where: and(
      eq(authSessions.accountId, fixtures.personas.employee.accountId),
      isNull(authSessions.revokedAt),
    ),
  });
  expect(activeSession).toBeUndefined();
  await employeePage.reload();
  await expect(employeePage).toHaveURL(/\/$/);
  await employeeContext.close();
});

test("applies offboarding once and exposes disablement in the lifecycle timeline", async () => {
  const pending = fixtures.personas.pending;
  const effectiveDate = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const [event] = await db
    .insert(employeeEmploymentStatusEvents)
    .values({
      employeeId: pending.employeeId,
      previousStatus: "Regular",
      nextStatus: "Resigned",
      effectiveDate,
      reason: "Phase 1 acceptance offboarding",
      requiresFinalPay: true,
      initiatedByAccountId: fixtures.personas.hr.accountId,
    })
    .returning();

  const first = await reconcileEmploymentStatusEvents({ eventId: event.id });
  const second = await reconcileEmploymentStatusEvents({ eventId: event.id });
  expect(first.applied).toBe(1);
  expect(second.applied).toBe(0);

  const account = await db.query.authAccounts.findFirst({
    where: eq(authAccounts.id, pending.accountId),
  });
  expect(account?.status).toBe("Disabled");
  const disableAudit = await db.query.adminAuditEvents.findFirst({
    where: and(
      eq(adminAuditEvents.entityId, pending.accountId),
      eq(adminAuditEvents.action, "account.disabled_for_offboarding"),
    ),
  });
  expect(disableAudit?.subjectEmployeeId).toBe(pending.employeeId);
});
