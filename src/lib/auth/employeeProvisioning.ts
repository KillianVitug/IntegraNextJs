import { accountInsertTable } from "@/lib/auth/dtrAccessSchema";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  authAccounts,
  employees,
  employeesGeneralInfo,
  employeesOtherReferences,
} from "@/db/schema";
import { recordAdminAuditEvent } from "@/lib/admin";
import { normalizeEmail } from "@/lib/auth/crypto";
import { assignDefaultAccountGroupTx } from "@/lib/auth/group-sync";
import { revokeAccountArtifactsTx } from "@/lib/auth/server";
import {
  phase1Failure,
  phase1Success,
  type Phase1MutationResult,
} from "@/lib/phase1/mutationResult";

type ProvisioningDependencies = {
  database?: typeof db;
  clock?: () => Date;
};

export async function provisionEmployeeAccount(
  args: { employeeId: string; actorAccountId: string },
  dependencies: ProvisioningDependencies = {},
): Promise<
  Phase1MutationResult<{
    accountId: string;
    email: string;
    reissued: boolean;
  }>
> {
  const database = dependencies.database ?? db;
  const now = dependencies.clock?.() ?? new Date();
  const provisioned = await database.transaction(async (tx) => {
    await tx.execute(sql`
      select ${employees.id}
      from ${employees}
      where ${employees.id} = ${args.employeeId}
      for update
    `);
    const [employee] = await tx
      .select({
        employeeId: employees.id,
        email: employeesOtherReferences.email,
        confidentialityLevel: employeesGeneralInfo.confidentialityLevel,
        deletedAt: employees.deletedAt,
      })
      .from(employees)
      .leftJoin(
        employeesGeneralInfo,
        eq(employees.id, employeesGeneralInfo.employeeId),
      )
      .leftJoin(
        employeesOtherReferences,
        eq(employees.id, employeesOtherReferences.employeeId),
      )
      .where(eq(employees.id, args.employeeId))
      .limit(1);
    if (!employee || employee.deletedAt) {
      return phase1Failure("not-found", "Employee not found.");
    }
    if (employee.confidentialityLevel !== "Rank and File") {
      return phase1Failure(
        "validation",
        "Only Rank and File employees use employee login provisioning.",
      );
    }
    const email = employee.email ? normalizeEmail(employee.email) : null;
    if (!email) {
      return phase1Failure(
        "validation",
        "Add an employee email address before provisioning login access.",
      );
    }

    const existing = await tx.query.authAccounts.findFirst({
      columns: { canManageDtrCorrections: false },
      where: eq(authAccounts.employeeId, args.employeeId),
    });
    if (existing && ["Active", "Locked"].includes(existing.status)) {
      return phase1Failure(
        "conflict",
        "This employee already has an active or locked account.",
      );
    }
    const [saved] = existing
      ? await tx
          .update(authAccounts)
          .set({
            email,
            status: "PendingSetup",
            passwordHash: null,
            mustSetPassword: true,
            lastLoginAt: null,
            updatedAt: now,
          })
          .where(eq(authAccounts.id, existing.id))
          .returning({ id: authAccounts.id })
      : await tx
          .insert(accountInsertTable)
          .values({
            employeeId: args.employeeId,
            email,
            status: "PendingSetup",
            mustSetPassword: true,
            createdAt: now,
            updatedAt: now,
          })
          .returning({ id: accountInsertTable.id });
    await revokeAccountArtifactsTx(tx, saved.id, now);
    await assignDefaultAccountGroupTx(tx, saved.id, "Rank and File");
    await recordAdminAuditEvent({
      actorUserId: args.actorAccountId,
      entityType: "auth_account",
      entityId: saved.id,
      subjectEmployeeId: args.employeeId,
      action: existing ? "account.provisioning_reissued" : "account.provisioned",
      beforeSnapshot: existing
        ? { status: existing.status, email: existing.email }
        : null,
      afterSnapshot: { status: "PendingSetup", email },
      database: tx,
    });
    await recordAdminAuditEvent({
      actorUserId: args.actorAccountId,
      entityType: "auth_account",
      entityId: saved.id,
      subjectEmployeeId: args.employeeId,
      action: "account.sessions_revoked",
      metadata: { reason: existing ? "provisioning_reissued" : "account_provisioned" },
      database: tx,
    });
    return phase1Success({
      accountId: saved.id,
      email,
      reissued: Boolean(existing),
    });
  });
  return provisioned;
}
