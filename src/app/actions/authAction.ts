"use server";

import { hasDtrAccessColumn } from "@/lib/auth/dtrAccessSchema";
import { revalidatePath } from "next/cache";
import { redirect, unstable_rethrow } from "next/navigation";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z, ZodError } from "zod";
import { db } from "@/db";
import {
  authAccountPermissionGroups,
  authAccounts,
  authPermissionGroups,
  authSessions,
  employees,
  employeesGeneralInfo,
} from "@/db/schema";
import {
  hashPassword,
  verifyPassword,
} from "@/lib/auth/crypto";
import type { AuthActionState } from "@/lib/auth/action-state";
import {
  completePasswordSetup,
  createPasswordSetupToken,
  createSession,
  findAuthAccountByEmail,
  findAuthLoginAccountByEmail,
  getRoleForAccount,
  getRedirectForRole,
  logout,
  requirePermission,
  revokeAccountArtifactsTx,
  setManagerDepartmentsTx,
  setAccountGroupsTx,
} from "@/lib/auth/server";
import { recordAdminAuditEvent } from "@/lib/admin";
import {
  AUTH_GROUP_KEYS,
  AUTH_PERMISSIONS,
  type AuthGroupKey,
  isAuthGroupKey,
} from "@/lib/auth/permissions";
import { upsertAdminAccountWithTemporaryPassword } from "@/lib/auth/bootstrap";
import { provisionEmployeeAccount } from "@/lib/auth/employeeProvisioning";
import { requirePhase1Success } from "@/lib/phase1/mutationResult";
import { resetAccountWithTemporaryPassword } from "@/lib/auth/temporaryPassword";
import { verifyEmployeeInitialPassword } from "@/lib/auth/employeeInitialPassword";

type DbExecutor = Pick<typeof db, "select" | "insert" | "update" | "delete">;

const provisionEmployeeLoginSchema = z.object({
  employeeId: z.string().uuid(),
});

const resetAccountPasswordSchema = z.object({
  accountId: z.string().uuid(),
});

const setPasswordSchema = z
  .object({
    email: z.string().trim().email("Enter a valid email address."),
    setupToken: z.string().trim().min(10, "The setup token is invalid."),
    password: z.string(),
    confirmPassword: z.string(),
  })
  .refine((values) => values.password === values.confirmPassword, {
    path: ["confirmPassword"],
    message: "The passwords do not match.",
  });

const passwordLoginSchema = z.object({
  email: z.string().trim().email("Enter a valid email address."),
  password: z.string().min(1, "Enter your password."),
});

const adminAccountSchema = z
  .object({
    email: z.string().trim().email("Enter a valid email address."),
    groupKey: z.enum(["SYSTEM_ADMIN", "HR_ADMIN", "MANAGER"]),
    canManageDtrCorrections: z.enum(["on","off"]).default("off"),
    departmentIds: z.array(z.coerce.number().int().positive()).default([]),
    firstName: z.string().trim(),
    lastName: z.string().trim(),
    tempPassword: z
      .string()
      .min(5, "Use at least 5 characters for the temporary password."),
    confirmTempPassword: z.string(),
  })
  .refine((values) => values.tempPassword === values.confirmTempPassword, {
    path: ["confirmTempPassword"],
    message: "The temporary passwords do not match.",
  });

const forgotPasswordSchema = z.object({
  email: z.string().trim().email("Enter a valid email address."),
});

const accountIdSchema = z.object({
  accountId: z.string().uuid(),
});

const accountGroupSchema = z.object({
  accountId: z.string().uuid(),
  groupKey: z.enum(["SYSTEM_ADMIN", "HR_ADMIN", "MANAGER", "EMPLOYEE"]),
  canManageDtrCorrections: z.enum(["on","off"]).default("off"),
  departmentIds: z.array(z.coerce.number().int().positive()).default([]),
});

const accountStatusSchema = z.object({
  accountId: z.string().uuid(),
  status: z.enum(["Active", "Locked", "Disabled"]),
});

function formDataToValues(formData: FormData) {
  return Object.fromEntries(formData.entries());
}

function buildValidationState(error: ZodError): AuthActionState {
  return {
    status: "error",
    message: "Check the highlighted fields and try again.",
    fieldErrors: error.flatten().fieldErrors,
  };
}

function getConfidentialityForAdminGroup(
  groupKey: "SYSTEM_ADMIN" | "HR_ADMIN" | "MANAGER",
) {
  return groupKey === AUTH_GROUP_KEYS.SYSTEM_ADMIN ? "Managerial" : "Supervisory";
}

function formDataWithDepartmentIds(formData: FormData) {
  return {
    ...formDataToValues(formData),
    departmentIds: formData.getAll("departmentIds"),
  };
}

export async function provisionEmployeeLoginAction(
  formData: FormData,
): Promise<void> {
  const actor = await requirePermission(
    AUTH_PERMISSIONS.EMPLOYEE_ONBOARDING_MANAGE,
  );
  const { employeeId } = provisionEmployeeLoginSchema.parse(
    formDataToValues(formData),
  );

  requirePhase1Success(
    await provisionEmployeeAccount({
      employeeId,
      actorAccountId: actor.accountId,
    }),
  );

  revalidatePath("/employeeReadiness");
  revalidatePath("/access-management");
}

export async function setPasswordAction(
  _previousState: AuthActionState,
  formData: FormData,
): Promise<AuthActionState> {
  try {
    const values = setPasswordSchema.parse(formDataToValues(formData));
    const account = await findAuthAccountByEmail(values.email);
    if (!account) {
      return {
        status: "error",
        message: "The password setup link is invalid or expired.",
      };
    }

    const role = await getRoleForAccount(account.id);

    if (!role) {
      return {
        status: "error",
        message: "This account is not linked to a valid application role.",
      };
    }

    const minimumLength = role === "EMPLOYEE" ? 6 : 12;
    if (values.password.length < minimumLength) {
      return {
        status: "error",
        message: "Check the highlighted fields and try again.",
        fieldErrors: {
          password: [
            `Use at least ${minimumLength} characters for the permanent password.`,
          ],
        },
      };
    }

    const passwordHash = await hashPassword(values.password);

    const completed = await completePasswordSetup({
      email: values.email,
      rawToken: values.setupToken,
      passwordHash,
    });
    if (!completed.account || completed.error) {
      return {
        status: "error",
        message:
          completed.error ?? "The password setup link is invalid or expired.",
      };
    }

    await createSession(completed.account.id);
    redirect(getRedirectForRole(role));
  } catch (error) {
    unstable_rethrow(error);

    if (error instanceof ZodError) {
      return buildValidationState(error);
    }

    console.error(error);
    return {
      status: "error",
      message: "We could not finish password setup right now.",
    };
  }
}

export async function passwordLoginAction(
  _previousState: AuthActionState,
  formData: FormData,
): Promise<AuthActionState> {
  try {
    const values = passwordLoginSchema.parse(formDataToValues(formData));
    const account = await findAuthLoginAccountByEmail(values.email);

    if (
      !account ||
      account.employeeDeletedAt ||
      account.status === "Locked" ||
      account.status === "Disabled"
    ) {
      return {
        status: "error",
        message: "Invalid email or password.",
      };
    }

    const role = await getRoleForAccount(account.id);
    if (!role) {
      return {
        status: "error",
        message: "Invalid email or password.",
      };
    }

    if (account.status === "PendingSetup") {
      const isEligibleEmployee =
        account.mustSetPassword &&
        role === "EMPLOYEE" &&
        account.confidentialityLevel === "Rank and File";
      const isValidInitialPassword =
        isEligibleEmployee &&
        verifyEmployeeInitialPassword({
          password: values.password,
          lastName: account.lastName,
          employeeNo: account.employeeNo,
        });

      if (!isValidInitialPassword) {
        return {
          status: "error",
          message: "Invalid email or password.",
        };
      }

      const setupToken = await createPasswordSetupToken(account.id);
      return {
        status: "success",
        message: "Initial password accepted. Set your permanent password to continue.",
        passwordSetup: {
          email: account.email,
          token: setupToken,
          minimumLength: 6,
        },
      };
    }

    if (account.status !== "Active" || !account.passwordHash) {
      return {
        status: "error",
        message: "Invalid email or password.",
      };
    }

    const isValidPassword = await verifyPassword(
      values.password,
      account.passwordHash,
    );

    if (!isValidPassword) {
      return {
        status: "error",
        message: "Invalid email or password.",
      };
    }

    if (account.mustSetPassword) {
      const setupToken = await createPasswordSetupToken(account.id);

      return {
        status: "success",
        message:
          "Temporary password accepted. Set your permanent password to continue.",
        passwordSetup: {
          email: account.email,
          token: setupToken,
          minimumLength: role === "EMPLOYEE" ? 6 : 12,
        },
      };
    }

    await db
      .update(authAccounts)
      .set({
        lastLoginAt: new Date(),
      })
      .where(eq(authAccounts.id, account.id));

    await createSession(account.id);
    redirect(getRedirectForRole(role));
  } catch (error) {
    unstable_rethrow(error);

    if (error instanceof ZodError) {
      return buildValidationState(error);
    }

    console.error(error);
    return {
      status: "error",
      message: "We could not sign you in right now.",
    };
  }
}

export async function createAdminAccountAction(
  _previousState: AuthActionState,
  formData: FormData,
): Promise<AuthActionState> {
  try {
    const actor = await requirePermission(AUTH_PERMISSIONS.ACCESS_MANAGE);
    const values = adminAccountSchema.parse(formDataWithDepartmentIds(formData));
    if (
      values.groupKey === AUTH_GROUP_KEYS.MANAGER &&
      values.departmentIds.length === 0
    ) {
      return {
        status: "error",
        message: "Select at least one department for a Manager account.",
        fieldErrors: {
          departmentIds: ["Select at least one department for a Manager account."],
        },
      };
    }
    if (values.groupKey === AUTH_GROUP_KEYS.MANAGER &&
        values.canManageDtrCorrections === "on" && !await hasDtrAccessColumn(db)) {
      return { status: "error", message: "Manager DTR access requires database migration 0131." };
    }
    const confidentialityLevel = getConfidentialityForAdminGroup(values.groupKey);

    const result = await upsertAdminAccountWithTemporaryPassword({
      email: values.email,
      level: confidentialityLevel,
      firstName: values.firstName || undefined,
      lastName: values.lastName || undefined,
      tempPassword: values.tempPassword,
    });

    const account = await findAuthAccountByEmail(result.email);
    if (!account) {
      throw new Error("Created account could not be loaded.");
    }

    await db.transaction(async (tx) => {
      const enabled = values.groupKey === AUTH_GROUP_KEYS.MANAGER && values.canManageDtrCorrections === "on";
      const previousDtrAccess = await setAccountGroupsTx(tx, account.id, [values.groupKey], enabled);
      if (previousDtrAccess !== enabled) await recordAdminAuditEvent({
        actorUserId:actor.accountId, entityType:"auth_account",entityId:account.id,action:"manager_dtr_access_update",
        details:{previous:previousDtrAccess,enabled},database:tx,
      });
      await setManagerDepartmentsTx(
        tx,
        account.id,
        values.groupKey === AUTH_GROUP_KEYS.MANAGER ? values.departmentIds : [],
      );
    });

    await recordAdminAuditEvent({
      actorUserId: actor.accountId,
      entityType: "auth_account",
      entityId: result.employeeId,
      action: "admin_account_upsert",
      details: {
        email: result.email,
        source: result.source,
        groupKey: values.groupKey,
        confidentialityLevel,
        managerDepartmentIds:
          values.groupKey === AUTH_GROUP_KEYS.MANAGER ? values.departmentIds : [],
      },
    });

    revalidatePath("/access-management");

    return {
      status: "success",
      message:
        result.source === "created-new"
          ? "Access account created. Share the temporary password securely."
          : "Access account updated. Share the temporary password securely.",
    };
  } catch (error) {
    if (error instanceof ZodError) {
      return buildValidationState(error);
    }

    if (error instanceof Error) {
      return {
        status: "error",
        message: error.message,
      };
    }

    console.error(error);
    return {
      status: "error",
      message: "We could not create the admin account right now.",
    };
  }
}

async function getAccountGroupKeys(accountId: string, database: DbExecutor = db) {
  const rows = await database
    .select({
      key: authPermissionGroups.key,
    })
    .from(authAccountPermissionGroups)
    .innerJoin(
      authPermissionGroups,
      eq(authAccountPermissionGroups.groupId, authPermissionGroups.id),
    )
    .where(eq(authAccountPermissionGroups.accountId, accountId));

  return rows
    .map((row: { key: string }) => row.key)
    .filter(isAuthGroupKey);
}

async function getAccountStatus(accountId: string, database: DbExecutor = db) {
  const [account] = await database
    .select({
      status: authAccounts.status,
    })
    .from(authAccounts)
    .where(eq(authAccounts.id, accountId))
    .limit(1);

  if (!account) {
    throw new Error("Account not found.");
  }

  return account.status as "PendingSetup" | "Active" | "Locked" | "Disabled";
}

async function countActiveSystemAdmins(database: DbExecutor = db) {
  const [record] = await database
    .select({
      count: sql<number>`count(distinct ${authAccounts.id})::int`,
    })
    .from(authAccounts)
    .innerJoin(employees, eq(authAccounts.employeeId, employees.id))
    .innerJoin(
      authAccountPermissionGroups,
      eq(authAccountPermissionGroups.accountId, authAccounts.id),
    )
    .innerJoin(
      authPermissionGroups,
      eq(authAccountPermissionGroups.groupId, authPermissionGroups.id),
    )
    .where(
      and(
        eq(authAccounts.status, "Active"),
        isNull(employees.deletedAt),
        eq(authPermissionGroups.key, AUTH_GROUP_KEYS.SYSTEM_ADMIN),
      ),
    );

  return Number(record?.count ?? 0);
}

async function assertNotRemovingLastSystemAdmin(args: {
  accountId: string;
  database: DbExecutor;
  nextGroupKey?: AuthGroupKey;
  nextStatus?: "Active" | "Locked" | "Disabled";
}) {
  const [currentStatus, currentGroupKeys, activeSystemAdminCount] =
    await Promise.all([
      getAccountStatus(args.accountId, args.database),
      getAccountGroupKeys(args.accountId, args.database),
      countActiveSystemAdmins(args.database),
    ]);

  const isActiveSystemAdmin =
    currentStatus === "Active" &&
    currentGroupKeys.includes(AUTH_GROUP_KEYS.SYSTEM_ADMIN);
  const removesSystemAdminGroup =
    args.nextGroupKey != null &&
    args.nextGroupKey !== AUTH_GROUP_KEYS.SYSTEM_ADMIN;
  const removesActiveStatus =
    args.nextStatus != null && args.nextStatus !== "Active";

  if (
    isActiveSystemAdmin &&
    activeSystemAdminCount <= 1 &&
    (removesSystemAdminGroup || removesActiveStatus)
  ) {
    throw new Error("At least one active System Admin account is required.");
  }
}

export async function updateAccountGroupAction(formData: FormData) {
  const actor = await requirePermission(AUTH_PERMISSIONS.ACCESS_MANAGE);
  const values = accountGroupSchema.parse(formDataWithDepartmentIds(formData));
  if (
    values.groupKey === AUTH_GROUP_KEYS.MANAGER &&
    values.departmentIds.length === 0
  ) {
    throw new Error("Select at least one department for a Manager account.");
  }
  const groupKey = values.groupKey as AuthGroupKey;
  const confidentialityLevel =
    groupKey === AUTH_GROUP_KEYS.SYSTEM_ADMIN
      ? "Managerial"
      : groupKey === AUTH_GROUP_KEYS.HR_ADMIN
        ? "Supervisory"
        : groupKey === AUTH_GROUP_KEYS.MANAGER
          ? "Supervisory"
          : "Rank and File";

  await db.transaction(async (tx) => {
    await assertNotRemovingLastSystemAdmin({
      accountId: values.accountId,
      database: tx,
      nextGroupKey: groupKey,
    });

    const previousGroups = await getAccountGroupKeys(values.accountId, tx);
    const enabled = groupKey === AUTH_GROUP_KEYS.MANAGER && values.canManageDtrCorrections === "on";
    const previousDtrAccess = await setAccountGroupsTx(tx, values.accountId, [groupKey], enabled);
    await setManagerDepartmentsTx(
      tx,
      values.accountId,
      groupKey === AUTH_GROUP_KEYS.MANAGER ? values.departmentIds : [],
    );

    const [account] = await tx
      .select({
        employeeId: authAccounts.employeeId,
      })
      .from(authAccounts)
      .where(eq(authAccounts.id, values.accountId))
      .limit(1);

    if (!account) {
      throw new Error("Account not found.");
    }

    await tx
      .insert(employeesGeneralInfo)
      .values({
        employeeId: account.employeeId,
        confidentialityLevel,
      })
      .onConflictDoUpdate({
        target: [employeesGeneralInfo.employeeId],
        set: {
          confidentialityLevel,
        },
      });

    await recordAdminAuditEvent({
      actorUserId: actor.accountId,
      entityType: "auth_account",
      entityId: values.accountId,
      action: "account_group_update",
      details: {
        previousGroups,
        previousDtrAccess,
        canManageDtrCorrections: enabled,
        nextGroups: [groupKey],
        confidentialityLevel,
        managerDepartmentIds:
          groupKey === AUTH_GROUP_KEYS.MANAGER ? values.departmentIds : [],
      },
      database: tx,
    });
  });

  revalidatePath("/access-management");
}

export async function updateAccountStatusAction(formData: FormData) {
  const actor = await requirePermission(AUTH_PERMISSIONS.ACCESS_MANAGE);
  const values = accountStatusSchema.parse(formDataToValues(formData));
  const now = new Date();

  await db.transaction(async (tx) => {
    await assertNotRemovingLastSystemAdmin({
      accountId: values.accountId,
      database: tx,
      nextStatus: values.status,
    });

    const previousStatus = await getAccountStatus(values.accountId, tx);

    await tx
      .update(authAccounts)
      .set({
        status: values.status,
        updatedAt: now,
      })
      .where(eq(authAccounts.id, values.accountId));

    if (values.status !== "Active") {
      await revokeAccountArtifactsTx(tx, values.accountId, now);
    }

    await recordAdminAuditEvent({
      actorUserId: actor.accountId,
      entityType: "auth_account",
      entityId: values.accountId,
      action: "account_status_update",
      details: {
        previousStatus,
        nextStatus: values.status,
      },
      database: tx,
    });
  });

  revalidatePath("/access-management");
}

export async function resetAccountPasswordAction(
  _previousState: AuthActionState,
  formData: FormData,
): Promise<AuthActionState> {
  try {
    const actor = await requirePermission(AUTH_PERMISSIONS.ACCESS_MANAGE);
    const values = resetAccountPasswordSchema.parse(formDataToValues(formData));
    const reset = await resetAccountWithTemporaryPassword({
      accountId: values.accountId,
      actorAccountId: actor.accountId,
      purpose: "admin_reset",
    });
    const generated = requirePhase1Success(reset);

    revalidatePath("/access-management");
    return {
      status: "success",
      message: "Temporary password generated. Copy it now; it will not be shown again.",
      temporaryPasswordReveal: {
        accountId: values.accountId,
        password: generated.temporaryPassword,
      },
    };
  } catch (error) {
    if (error instanceof ZodError) return buildValidationState(error);
    console.error(error);
    return {
      status: "error",
      message: "Unable to generate the temporary password.",
    };
  }
}

export async function revokeAccountSessionsAction(formData: FormData) {
  const actor = await requirePermission(AUTH_PERMISSIONS.ACCESS_MANAGE);
  const values = accountIdSchema.parse(formDataToValues(formData));
  const now = new Date();

  await db.transaction(async (tx) => {
    await tx
      .update(authSessions)
      .set({ revokedAt: now })
      .where(
        and(
          eq(authSessions.accountId, values.accountId),
          isNull(authSessions.revokedAt),
        ),
      );

    await recordAdminAuditEvent({
      actorUserId: actor.accountId,
      entityType: "auth_account",
      entityId: values.accountId,
      action: "account_sessions_revoked",
      details: {
        revokedAt: now.toISOString(),
      },
      database: tx,
    });
  });

  revalidatePath("/access-management");
}

export async function forgotPasswordAction(
  _previousState: AuthActionState,
  formData: FormData,
): Promise<AuthActionState> {
  try {
    const values = forgotPasswordSchema.parse(formDataToValues(formData));
    const account = await findAuthAccountByEmail(values.email);

    if (account?.status === "Active") {
      await createPasswordSetupToken(account.id);
    }

    return {
      status: "success",
      message:
        "If the email is linked to an active account, a password reset can be completed by a System Admin while email delivery is unavailable.",
    };
  } catch (error) {
    if (error instanceof ZodError) {
      return buildValidationState(error);
    }

    console.error(error);
    return {
      status: "error",
      message: "We could not start password reset right now.",
    };
  }
}

export async function logoutAction() {
  await logout();
  redirect("/");
}
