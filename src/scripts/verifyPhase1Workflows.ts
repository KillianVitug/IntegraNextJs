import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { config as loadEnv } from "dotenv";
import { and, eq, inArray, isNull, like, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/neon-http";
import { migrate } from "drizzle-orm/neon-http/migrator";
import { neon } from "@neondatabase/serverless";
import type { PersonalProfileValues } from "../lib/profileChanges";

loadEnv({ path: ".env.local" });

function databaseIdentity(value: string) {
  const parsed = new URL(value);
  return `${parsed.protocol}//${parsed.hostname}:${parsed.port || "default"}${parsed.pathname}`;
}

function requireTestDatabaseUrl() {
  const testUrl = process.env.PHASE1_TEST_DATABASE_URL?.trim();
  assert.ok(testUrl, "PHASE1_TEST_DATABASE_URL is required.");
  const applicationUrl = process.env.DATABASE_URL?.trim();
  assert.notEqual(
    applicationUrl ? databaseIdentity(applicationUrl) : null,
    databaseIdentity(testUrl),
    "PHASE1_TEST_DATABASE_URL must not identify the DATABASE_URL database.",
  );
  return testUrl;
}

async function main() {
  const testUrl = requireTestDatabaseUrl();
  process.env.DATABASE_URL = testUrl;
  process.env.AUTH_TEMP_PASSWORD_REVEAL_KEY ??= randomBytes(32).toString("base64");
  await migrate(drizzle(neon(testUrl)), {
    migrationsFolder: "src/db/migrations",
  });

  const [{ db }, schema, provisioning, temporaryPassword, authServer, crypto, employeeInitialPassword, lifecycle, profileChanges, audit, readiness, fixturesModule] =
    await Promise.all([
      import("../db"),
      import("../db/schema"),
      import("../lib/auth/employeeProvisioning"),
      import("../lib/auth/temporaryPassword"),
      import("../lib/auth/server"),
      import("../lib/auth/crypto"),
      import("../lib/auth/employeeInitialPassword"),
      import("../lib/employmentLifecycle"),
      import("../lib/profileChanges"),
      import("../lib/admin"),
      import("../lib/queries/employeeReadiness"),
      import("../../tests/e2e/phase1-fixtures"),
    ]);

  const fixtures = await fixturesModule.seedPhase1Fixtures("workflow");
  const performancePrefix = `P1PERF${Date.now().toString(36)}`;
  const periodCode = `P1-${Date.now().toString(36)}`.slice(0, 20);

  try {
    const pending = fixtures.personas.pending;
    const baseTime = new Date("2026-10-13T00:00:00.000Z");
    let fallbackTemporaryPassword = "";
    assert.equal(
      employeeInitialPassword.deriveEmployeeInitialPassword({
        lastName: "Vitug",
        employeeNo: "00589",
      }),
      "vitug589",
    );
    assert.equal(
      employeeInitialPassword.deriveEmployeeInitialPassword({
        lastName: "De la Cruz",
        employeeNo: "EMP00589",
      }),
      "delacruz589",
    );
    assert.equal(
      employeeInitialPassword.deriveEmployeeInitialPassword({
        lastName: "Dela Peña",
        employeeNo: "00589",
      }),
      "delapena589",
    );
    assert.equal(
      employeeInitialPassword.deriveEmployeeInitialPassword({
        lastName: "O'Neil-Santos",
        employeeNo: "00589",
      }),
      "oneilsantos589",
    );

    const pendingLogin = await authServer.findAuthLoginAccountByEmail(pending.email);
    assert.ok(pendingLogin);
    const derivedInitialPassword =
      employeeInitialPassword.deriveEmployeeInitialPassword({
        lastName: pendingLogin.lastName,
        employeeNo: pendingLogin.employeeNo,
      });
    assert.equal(
      employeeInitialPassword.verifyEmployeeInitialPassword({
        password: derivedInitialPassword,
        lastName: pendingLogin.lastName,
        employeeNo: pendingLogin.employeeNo,
      }),
      true,
    );
    assert.equal(
      employeeInitialPassword.verifyEmployeeInitialPassword({
        password: `${derivedInitialPassword}-wrong`,
        lastName: pendingLogin.lastName,
        employeeNo: pendingLogin.employeeNo,
      }),
      false,
    );

    const setupToken = await authServer.createPasswordSetupToken(pending.accountId);
    const employeePermanentPassword = "Phase1-Employee-Permanent!";
    const passwordHash = await crypto.hashPassword(employeePermanentPassword);
    const activated = await authServer.completePasswordSetup({
      email: pending.email,
      rawToken: setupToken,
      passwordHash,
      now: new Date(baseTime.getTime() + 1_000),
    });
    assert.equal(activated.account?.id, pending.accountId);
    const activatedAccount = await db.query.authAccounts.findFirst({
      where: eq(schema.authAccounts.id, pending.accountId),
    });
    assert.equal(activatedAccount?.status, "Active");
    assert.equal(activatedAccount?.mustSetPassword, false);
    assert.equal(
      await crypto.verifyPassword(
        derivedInitialPassword,
        activatedAccount!.passwordHash!,
      ),
      false,
    );

    const throttle = fixtures.personas.throttle;
    const provisioned = await provisioning.provisionEmployeeAccount(
      {
        employeeId: throttle.employeeId,
        actorAccountId: fixtures.personas.hr.accountId,
      },
      {
        clock: () => baseTime,
      },
    );
    if (provisioned.status !== "success") assert.fail(provisioned.message);
    assert.equal(provisioned.data.reissued, true);
    const reprovisioned = await provisioning.provisionEmployeeAccount(
      {
        employeeId: throttle.employeeId,
        actorAccountId: fixtures.personas.hr.accountId,
      },
      {
        clock: () => new Date(baseTime.getTime() + 1_000),
      },
    );
    if (reprovisioned.status !== "success") {
      assert.fail(reprovisioned.message);
    }
    assert.equal(reprovisioned.data.reissued, true);
    const reprovisionedAccount = await db.query.authAccounts.findFirst({
      where: eq(schema.authAccounts.id, throttle.accountId),
    });
    assert.equal(reprovisionedAccount?.status, "PendingSetup");
    assert.equal(reprovisionedAccount?.passwordHash, null);
    const originalThrottleLogin = await authServer.findAuthLoginAccountByEmail(
      throttle.email,
    );
    assert.ok(originalThrottleLogin);
    const originalThrottlePassword =
      employeeInitialPassword.deriveEmployeeInitialPassword({
        lastName: originalThrottleLogin.lastName,
        employeeNo: originalThrottleLogin.employeeNo,
      });
    await authServer.createPasswordSetupToken(throttle.accountId);
    await db.transaction(async (tx) => {
      await tx
        .update(schema.employees)
        .set({ lastName: "Dela Peña" })
        .where(eq(schema.employees.id, throttle.employeeId));
      await authServer.revokePendingEmployeeSetupTx(tx, throttle.employeeId);
    });
    const updatedThrottleLogin = await authServer.findAuthLoginAccountByEmail(
      throttle.email,
    );
    assert.ok(updatedThrottleLogin);
    assert.equal(
      employeeInitialPassword.verifyEmployeeInitialPassword({
        password: originalThrottlePassword,
        lastName: updatedThrottleLogin.lastName,
        employeeNo: updatedThrottleLogin.employeeNo,
      }),
      false,
    );
    assert.equal(
      employeeInitialPassword.verifyEmployeeInitialPassword({
        password: employeeInitialPassword.deriveEmployeeInitialPassword({
          lastName: updatedThrottleLogin.lastName,
          employeeNo: updatedThrottleLogin.employeeNo,
        }),
        lastName: updatedThrottleLogin.lastName,
        employeeNo: updatedThrottleLogin.employeeNo,
      }),
      true,
    );
    const revokedSetupToken = await db.query.authPasswordSetupTokens.findFirst({
      where: eq(schema.authPasswordSetupTokens.accountId, throttle.accountId),
    });
    assert.equal(revokedSetupToken, undefined);
    const activeProvisioning = await provisioning.provisionEmployeeAccount(
      {
        employeeId: fixtures.personas.employee.employeeId,
        actorAccountId: fixtures.personas.hr.accountId,
      },
    );
    assert.equal(activeProvisioning.status, "conflict");
    const fallback = await temporaryPassword.resetAccountWithTemporaryPassword(
      {
        accountId: throttle.accountId,
        actorAccountId: fixtures.personas.system.accountId,
        purpose: "admin_reset",
      },
      {
        clock: () => new Date(baseTime.getTime() + 2_000),
        createPassword: () => "Phase1-Fallback-Password!",
      },
    );
    if (fallback.status !== "success") assert.fail(fallback.message);
    fallbackTemporaryPassword = fallback.data.temporaryPassword;
    const fallbackAccount = await db.query.authAccounts.findFirst({
      where: eq(schema.authAccounts.id, throttle.accountId),
    });
    assert.equal(fallbackAccount?.status, "Active");
    assert.equal(fallbackAccount?.mustSetPassword, true);
    assert.ok(fallbackAccount?.passwordHash);
    assert.equal(
      await crypto.verifyPassword(
        fallbackTemporaryPassword,
        fallbackAccount!.passwordHash!,
      ),
      true,
    );
    const encryptedFallback = await db.query.authTemporaryPasswordReveals.findFirst({
      where: eq(schema.authTemporaryPasswordReveals.accountId, throttle.accountId),
    });
    assert.ok(encryptedFallback);
    assert.equal(
      encryptedFallback.encryptedPassword.includes(fallbackTemporaryPassword),
      false,
    );

    const employeePersona = fixtures.personas.employee;
    const employeeProfile = await profileChanges.loadPersonalProfileRecord(
      employeePersona.employeeId,
    );
    assert.ok(employeeProfile);
    const employeeValues = profileChanges.personalProfileValues(employeeProfile);
    const forbiddenField = await profileChanges.submitProfileChangeRequest({
      employeeId: employeePersona.employeeId,
      requesterAccountId: employeePersona.accountId,
      proposedValues: {
        ...employeeValues,
        salary: "should-not-be-accepted",
      } as PersonalProfileValues,
    });
    assert.equal(forbiddenField.status, "validation");

    const cancellable = await profileChanges.submitProfileChangeRequest({
      employeeId: employeePersona.employeeId,
      requesterAccountId: employeePersona.accountId,
      proposedValues: {
        ...employeeValues,
        telephoneNo: "09170000001",
      },
    });
    if (cancellable.status !== "success") assert.fail(cancellable.message);
    const duplicatePending = await profileChanges.submitProfileChangeRequest({
      employeeId: employeePersona.employeeId,
      requesterAccountId: employeePersona.accountId,
      proposedValues: {
        ...employeeValues,
        telephoneNo: "09170000002",
      },
    });
    assert.equal(duplicatePending.status, "conflict");
    const hiddenOwnership = await profileChanges.cancelProfileChangeRequest({
      requestId: cancellable.data.requestId,
      employeeId: fixtures.personas.manager.employeeId,
      actorAccountId: fixtures.personas.manager.accountId,
    });
    assert.equal(hiddenOwnership.status, "not-found");
    const cancelled = await profileChanges.cancelProfileChangeRequest({
      requestId: cancellable.data.requestId,
      employeeId: employeePersona.employeeId,
      actorAccountId: employeePersona.accountId,
    });
    assert.equal(cancelled.status, "success");

    const denyRequest = await profileChanges.submitProfileChangeRequest({
      employeeId: employeePersona.employeeId,
      requesterAccountId: employeePersona.accountId,
      proposedValues: { ...employeeValues, civilStatus: "Married" },
    });
    if (denyRequest.status !== "success") assert.fail(denyRequest.message);
    const missingDenialReason = await profileChanges.reviewProfileChangeRequest({
      requestId: denyRequest.data.requestId,
      decision: "Denied",
      actorAccountId: fixtures.personas.hr.accountId,
    });
    assert.equal(missingDenialReason.status, "validation");
    const denied = await profileChanges.reviewProfileChangeRequest({
      requestId: denyRequest.data.requestId,
      decision: "Denied",
      reviewerNote: "Authoritative document was not supplied.",
      actorAccountId: fixtures.personas.hr.accountId,
    });
    assert.equal(denied.status, "success");

    const conflictRequest = await profileChanges.submitProfileChangeRequest({
      employeeId: employeePersona.employeeId,
      requesterAccountId: employeePersona.accountId,
      proposedValues: {
        ...employeeValues,
        address: "Employee proposed address",
      },
    });
    if (conflictRequest.status !== "success") assert.fail(conflictRequest.message);
    await db
      .update(schema.employeesOtherReferences)
      .set({ address: "HR intervening edit", updatedAt: new Date() })
      .where(eq(schema.employeesOtherReferences.employeeId, employeePersona.employeeId));
    const concurrentConflict = await profileChanges.reviewProfileChangeRequest({
      requestId: conflictRequest.data.requestId,
      decision: "Approved",
      actorAccountId: fixtures.personas.hr.accountId,
    });
    assert.equal(concurrentConflict.status, "conflict");
    const stillPendingConflict = await db.query.employeeProfileChangeRequests.findFirst({
      where: eq(schema.employeeProfileChangeRequests.id, conflictRequest.data.requestId),
    });
    assert.equal(stillPendingConflict?.status, "Pending");
    await profileChanges.reviewProfileChangeRequest({
      requestId: conflictRequest.data.requestId,
      decision: "Denied",
      reviewerNote: "A newer HR edit already exists.",
      actorAccountId: fixtures.personas.hr.accountId,
    });

    const refreshedProfile = await profileChanges.loadPersonalProfileRecord(
      employeePersona.employeeId,
    );
    assert.ok(refreshedProfile);
    const refreshedValues = profileChanges.personalProfileValues(refreshedProfile);
    const duplicateEmailRequest = await profileChanges.submitProfileChangeRequest({
      employeeId: employeePersona.employeeId,
      requesterAccountId: employeePersona.accountId,
      proposedValues: {
        ...refreshedValues,
        email: fixtures.personas.manager.email,
      },
    });
    if (duplicateEmailRequest.status !== "success") {
      assert.fail(duplicateEmailRequest.message);
    }
    const duplicateEmail = await profileChanges.reviewProfileChangeRequest({
      requestId: duplicateEmailRequest.data.requestId,
      decision: "Approved",
      actorAccountId: fixtures.personas.hr.accountId,
    });
    assert.equal(duplicateEmail.status, "conflict");
    await profileChanges.reviewProfileChangeRequest({
      requestId: duplicateEmailRequest.data.requestId,
      decision: "Denied",
      reviewerNote: "The email belongs to another account.",
      actorAccountId: fixtures.personas.hr.accountId,
    });

    const approvedEmail = `approved.${fixtures.prefix.toLowerCase()}@phase1.example.test`;
    await db.insert(schema.authSessions).values({
      accountId: employeePersona.accountId,
      sessionTokenHash: "b".repeat(64),
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    const approvalRequest = await profileChanges.submitProfileChangeRequest({
      employeeId: employeePersona.employeeId,
      requesterAccountId: employeePersona.accountId,
      proposedValues: { ...refreshedValues, email: approvedEmail },
    });
    if (approvalRequest.status !== "success") assert.fail(approvalRequest.message);
    const approved = await profileChanges.reviewProfileChangeRequest({
      requestId: approvalRequest.data.requestId,
      decision: "Approved",
      reviewerNote: "Verified by HR.",
      actorAccountId: fixtures.personas.hr.accountId,
    });
    assert.equal(approved.status, "success");
    const synchronizedAccount = await db.query.authAccounts.findFirst({
      where: eq(schema.authAccounts.id, employeePersona.accountId),
    });
    assert.equal(synchronizedAccount?.email, approvedEmail);
    const employeeLiveSession = await db.query.authSessions.findFirst({
      where: and(
        eq(schema.authSessions.accountId, employeePersona.accountId),
        isNull(schema.authSessions.revokedAt),
      ),
    });
    assert.equal(employeeLiveSession, undefined);
    const approvalAudit = await db.query.adminAuditEvents.findFirst({
      where: and(
        eq(schema.adminAuditEvents.entityId, approvalRequest.data.requestId),
        eq(schema.adminAuditEvents.action, "employee.profile_change_approved"),
      ),
    });
    assert.deepEqual(approvalAudit?.beforeSnapshot, { email: employeePersona.email });
    assert.deepEqual(approvalAudit?.afterSnapshot, { email: approvedEmail });

    await audit.recordAdminAuditEvent({
      actorUserId: pending.accountId,
      entityType: "phase1_secret_redaction",
      entityId: pending.accountId,
      subjectEmployeeId: pending.employeeId,
      action: "phase1.secret_redaction_checked",
      metadata: {
        password: "never-store-password",
        otp: "123456",
        setupToken: "never-store-token",
        safe: "visible",
      },
    });
    const redacted = await db.query.adminAuditEvents.findFirst({
      where: eq(schema.adminAuditEvents.action, "phase1.secret_redaction_checked"),
    });
    assert.deepEqual(redacted?.metadata, {
      password: "[REDACTED]",
      otp: "[REDACTED]",
      setupToken: "[REDACTED]",
      safe: "visible",
    });

    const now = new Date();
    const futureTransition = await lifecycle.scheduleEmploymentStatusTransition({
      employeeId: fixtures.personas.manager.employeeId,
      nextStatus: "Resigned",
      effectiveDate: "2099-12-31",
      reason: "Future transition cancellation verification",
      actorAccountId: fixtures.personas.hr.accountId,
    });
    if (futureTransition.status !== "success") {
      assert.fail(futureTransition.message);
    }
    assert.equal(futureTransition.data.applied, false);
    const cancelledTransition = await lifecycle.cancelEmploymentStatusTransition({
      eventId: futureTransition.data.eventId,
      cancellationReason: "The planned transition was withdrawn.",
      actorAccountId: fixtures.personas.hr.accountId,
    });
    assert.equal(cancelledTransition.status, "success");
    const cancelledEvent = await db.query.employeeEmploymentStatusEvents.findFirst({
      where: eq(
        schema.employeeEmploymentStatusEvents.id,
        futureTransition.data.eventId,
      ),
    });
    assert.equal(cancelledEvent?.state, "Cancelled");

    await db.insert(schema.authSessions).values({
      accountId: pending.accountId,
      sessionTokenHash: "a".repeat(64),
      expiresAt: new Date(now.getTime() + 86_400_000),
    });
    await db.insert(schema.authPasswordSetupTokens).values({
      accountId: pending.accountId,
      tokenHash: "c".repeat(64),
      expiresAt: new Date(now.getTime() + 86_400_000),
    });
    await db.insert(schema.authTemporaryPasswordReveals).values({
      accountId: pending.accountId,
      encryptedPassword: "encrypted-fixture",
      iv: "d".repeat(32),
      authTag: "e".repeat(32),
      purpose: "phase1_workflow",
      expiresAt: new Date(now.getTime() + 86_400_000),
    });
    const effectiveDate = lifecycle.manilaBusinessDate(now);
    const offboarding = await lifecycle.scheduleEmploymentStatusTransition({
      employeeId: pending.employeeId,
      nextStatus: "Resigned",
      effectiveDate,
      reason: "Phase 1 workflow verification",
      actorAccountId: fixtures.personas.hr.accountId,
    }, {
      clock: () => now,
    });
    if (offboarding.status !== "success") assert.fail(offboarding.message);
    assert.equal(offboarding.data.applied, true);
    const secondReconcile = await lifecycle.reconcileEmploymentStatusEvents({
      eventId: offboarding.data.eventId,
      now,
    });
    assert.equal(secondReconcile.applied, 0);
    const offboardingEvent = await db.query.employeeEmploymentStatusEvents.findFirst({
      where: eq(
        schema.employeeEmploymentStatusEvents.id,
        offboarding.data.eventId,
      ),
    });
    assert.equal(offboardingEvent?.state, "Applied");
    assert.equal(offboardingEvent?.requiresFinalPay, true);
    const disabled = await db.query.authAccounts.findFirst({
      where: eq(schema.authAccounts.id, pending.accountId),
    });
    assert.equal(disabled?.status, "Disabled");
    const liveSession = await db.query.authSessions.findFirst({
      where: and(
        eq(schema.authSessions.accountId, pending.accountId),
        isNull(schema.authSessions.revokedAt),
      ),
    });
    assert.equal(liveSession, undefined);
    const consumedSetupToken = await db.query.authPasswordSetupTokens.findFirst({
      where: and(
        eq(schema.authPasswordSetupTokens.accountId, pending.accountId),
        eq(schema.authPasswordSetupTokens.tokenHash, "c".repeat(64)),
      ),
    });
    assert.ok(consumedSetupToken?.usedAt);
    const invalidatedReveal = await db.query.authTemporaryPasswordReveals.findFirst({
      where: eq(schema.authTemporaryPasswordReveals.accountId, pending.accountId),
    });
    assert.ok(invalidatedReveal?.revealedAt);

    const rehire = await lifecycle.scheduleEmploymentStatusTransition({
      employeeId: pending.employeeId,
      nextStatus: "Regular",
      effectiveDate,
      reason: "Phase 1 rehire verification",
      actorAccountId: fixtures.personas.hr.accountId,
    }, {
      clock: () => now,
    });
    assert.equal(rehire.status, "success");
    const stillDisabled = await db.query.authAccounts.findFirst({
      where: eq(schema.authAccounts.id, pending.accountId),
    });
    assert.equal(stillDisabled?.status, "Disabled");

    await db.insert(schema.adminAuditEvents).values(
      Array.from({ length: 55 }, (_, index) => ({
        actorUserId: fixtures.personas.hr.accountId,
        entityType: "phase1_timeline_fixture",
        entityId: `${index}`,
        subjectEmployeeId: pending.employeeId,
        action: "phase1.timeline_fixture",
        metadata: { index },
        createdAt: new Date(now.getTime() + index),
      })),
    );
    const { listAccountAuditTimeline } = await import("../lib/queries/adminAudit");
    const firstPage = await listAccountAuditTimeline({
      accountId: pending.accountId,
      limit: 50,
    });
    assert.ok(firstPage);
    assert.equal(firstPage.data.length, 50);
    assert.ok(firstPage.nextCursor);
    const secondPage = await listAccountAuditTimeline({
      accountId: pending.accountId,
      cursor: firstPage.nextCursor!,
      limit: 50,
    });
    assert.ok(secondPage);
    assert.ok(secondPage.data.length > 0);
    assert.equal(
      secondPage.data.some((row) =>
        firstPage.data.some((firstRow) => firstRow.id === row.id),
      ),
      false,
    );

    const [period] = await db
      .insert(schema.payrollPeriods)
      .values({
        code: periodCode,
        payrollTerms: "Semi-Monthly",
        cycle: "A",
        year: 2026,
        month: 10,
        startDate: "2026-10-01",
        endDate: "2026-10-15",
        nominalPayDate: "2026-10-15",
        adjustedPayDate: "2026-10-15",
        status: "Open",
      })
      .returning({ id: schema.payrollPeriods.id });
    await db.execute(sql`
      insert into ${schema.employees}
        (${schema.employees.employeeNo}, ${schema.employees.firstName}, ${schema.employees.lastName})
      select
        ${performancePrefix} || '-' || lpad(series::text, 5, '0'),
        'Performance',
        'Fixture' || lpad(series::text, 5, '0')
      from generate_series(1, 10000) as series
    `);
    const readinessQueries: string[] = [];
    const dashboard = await readiness.getEmployeeReadinessDashboard(
      {
        periodId: period.id,
        search: performancePrefix,
        page: 1,
      },
      { onQuery: (name) => readinessQueries.push(name) },
    );
    assert.equal(dashboard.total, 10_000);
    assert.equal(dashboard.rows.length, 50);
    assert.equal(dashboard.truncated, false);
    assert.deepEqual(readinessQueries, [
      "readiness-periods",
      "employee-readiness-source",
    ]);
    const indexResult = await db.execute(sql`
      select indexname
      from pg_indexes
      where schemaname = current_schema()
        and indexname in (
          'idx_employees_readiness_page',
          'idx_general_info_readiness_filters',
          'idx_auth_accounts_status_created',
          'idx_employee_employment_status_due',
          'idx_admin_audit_employee_created'
        )
    `);
    const indexRows = (indexResult.rows ?? indexResult) as Array<{
      indexname: string;
    }>;
    assert.deepEqual(
      indexRows.map((row) => row.indexname).sort(),
      [
        "idx_admin_audit_employee_created",
        "idx_auth_accounts_status_created",
        "idx_employee_employment_status_due",
        "idx_employees_readiness_page",
        "idx_general_info_readiness_filters",
      ],
    );

    const performanceEmployees = await db
      .select({ id: schema.employees.id })
      .from(schema.employees)
      .where(like(schema.employees.employeeNo, `${performancePrefix}%`))
      .limit(201);
    await db.insert(schema.employeeEmploymentStatusEvents).values(
      performanceEmployees.map((employee) => ({
        employeeId: employee.id,
        previousStatus: "Regular" as const,
        nextStatus: "Resigned" as const,
        effectiveDate,
        reason: "Phase 1 bounded reconciliation fixture",
        requiresFinalPay: true,
      })),
    );
    const [concurrentBatchOne, concurrentBatchTwo] = await Promise.all([
      lifecycle.reconcileEmploymentStatusEvents({ limit: 200, now }),
      lifecycle.reconcileEmploymentStatusEvents({ limit: 200, now }),
    ]);
    assert.ok(concurrentBatchOne.applied <= 200);
    assert.ok(concurrentBatchTwo.applied <= 200);
    assert.equal(concurrentBatchOne.applied + concurrentBatchTwo.applied, 201);
    const emptyRerun = await lifecycle.reconcileEmploymentStatusEvents({
      limit: 200,
      now,
    });
    assert.equal(emptyRerun.applied, 0);

    const unsafeAuditText = JSON.stringify(
      await db
        .select({
          details: schema.adminAuditEvents.details,
          metadata: schema.adminAuditEvents.metadata,
          beforeSnapshot: schema.adminAuditEvents.beforeSnapshot,
          afterSnapshot: schema.adminAuditEvents.afterSnapshot,
        })
        .from(schema.adminAuditEvents)
        .where(
          inArray(schema.adminAuditEvents.subjectEmployeeId, [
            pending.employeeId,
            throttle.employeeId,
          ]),
        ),
    );
    for (const secret of [
      derivedInitialPassword,
      setupToken,
      fallbackTemporaryPassword,
      "never-store-password",
      "never-store-token",
    ]) {
      assert.equal(unsafeAuditText.includes(secret), false, `audit leaked ${secret}`);
    }

    console.log("Phase 1 database-backed workflow verification passed.");
  } finally {
    const performanceRows = await db
      .select({ id: schema.employees.id })
      .from(schema.employees)
      .where(like(schema.employees.employeeNo, `${performancePrefix}%`));
    if (performanceRows.length > 0) {
      await db
        .delete(schema.employees)
        .where(inArray(schema.employees.id, performanceRows.map((row) => row.id)));
    }
    await db
      .delete(schema.payrollPeriods)
      .where(eq(schema.payrollPeriods.code, periodCode));
    await fixturesModule.cleanupPhase1Fixtures(fixtures.prefix);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
