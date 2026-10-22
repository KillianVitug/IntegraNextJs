import { and, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  authAccounts,
  authTemporaryPasswordReveals,
} from "@/db/schema";
import { recordAdminAuditEvent } from "@/lib/admin";
import { authConfig, getTempPasswordRevealKey } from "@/lib/auth/config";
import {
  createTemporaryPassword,
  encryptSecret,
  hashPassword,
} from "@/lib/auth/crypto";
import { revokeAccountArtifactsTx } from "@/lib/auth/server";
import {
  phase1Failure,
  phase1Success,
  type Phase1MutationResult,
} from "@/lib/phase1/mutationResult";

type TemporaryPasswordPurpose = "admin_reset";

type TemporaryPasswordDependencies = {
  database?: typeof db;
  clock?: () => Date;
  createPassword?: () => string;
};

function addDays(date: Date, days: number) {
  return new Date(date.getTime() + days * 24 * 60 * 60_000);
}

export async function resetAccountWithTemporaryPassword(
  args: {
    accountId: string;
    actorAccountId: string;
    purpose: TemporaryPasswordPurpose;
  },
  dependencies: TemporaryPasswordDependencies = {},
): Promise<Phase1MutationResult<{ accountId: string; temporaryPassword: string }>> {
  const database = dependencies.database ?? db;
  const now = dependencies.clock?.() ?? new Date();
  const temporaryPassword =
    dependencies.createPassword?.() ?? createTemporaryPassword();
  const passwordHash = await hashPassword(temporaryPassword);
  const encrypted = encryptSecret(temporaryPassword, getTempPasswordRevealKey());

  return database.transaction(async (tx) => {
    await tx.execute(sql`
      select ${authAccounts.id}
      from ${authAccounts}
      where ${authAccounts.id} = ${args.accountId}
      for update
    `);
    const account = await tx.query.authAccounts.findFirst({
      where: eq(authAccounts.id, args.accountId),
      columns: { id: true, employeeId: true, status: true },
    });
    if (!account) return phase1Failure("not-found", "Account not found.");

    await tx
      .update(authTemporaryPasswordReveals)
      .set({ revealedAt: now })
      .where(
        and(
          eq(authTemporaryPasswordReveals.accountId, args.accountId),
          isNull(authTemporaryPasswordReveals.revealedAt),
        ),
      );
    await tx.insert(authTemporaryPasswordReveals).values({
      accountId: args.accountId,
      encryptedPassword: encrypted.encryptedValue,
      iv: encrypted.iv,
      authTag: encrypted.authTag,
      purpose: args.purpose,
      expiresAt: addDays(now, authConfig.tempPasswordRevealTtlDays),
      revealedAt: now,
    });
    await tx
      .update(authAccounts)
      .set({
        passwordHash,
        status: "Active",
        mustSetPassword: true,
        lastLoginAt: null,
        updatedAt: now,
      })
      .where(eq(authAccounts.id, args.accountId));
    await revokeAccountArtifactsTx(tx, args.accountId, now);
    await recordAdminAuditEvent({
      actorUserId: args.actorAccountId,
      entityType: "auth_account",
      entityId: args.accountId,
      subjectEmployeeId: account.employeeId,
      action: "account.sessions_revoked",
      metadata: { reason: "temporary_password_reset" },
      database: tx,
    });
    await recordAdminAuditEvent({
      actorUserId: args.actorAccountId,
      entityType: "auth_account",
      entityId: args.accountId,
      subjectEmployeeId: account.employeeId,
      action: "account_password_reset",
      beforeSnapshot: { status: account.status },
      afterSnapshot: { status: "Active", mustSetPassword: true },
      metadata: { method: "encrypted_one_time_temporary_password" },
      database: tx,
    });
    return phase1Success({ accountId: args.accountId, temporaryPassword });
  });
}
