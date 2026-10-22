import { db, type DbInsertClient } from "@/db";
import { adminAuditEvents, payrollRunEvents } from "@/db/schema";
import type { AuthPermission } from "@/lib/auth/permissions";
import { requireAdmin, requirePermission } from "@/lib/auth/server";

export type AdminActor = {
  userId: string;
  email: string;
};

function serializeDetails(details: unknown) {
  if (details == null) return null;
  if (typeof details === "string") return details;

  try {
    return JSON.stringify(redactAuditValue(details));
  } catch {
    return String(details);
  }
}

const auditSecretKeys = new Set([
  "password",
  "confirmpassword",
  "passwordhash",
  "temppassword",
  "otp",
  "otphash",
  "token",
  "tokenhash",
  "rawtoken",
  "setuptoken",
  "sessiontoken",
  "sessiontokenhash",
  "invitecode",
]);

function redactAuditValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactAuditValue);
  if (!value || typeof value !== "object") return value;

  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([key, item]) => [
      key,
      auditSecretKeys.has(key.toLowerCase())
        ? "[REDACTED]"
        : redactAuditValue(item),
    ]),
  );
}

export async function requireAdminActor(
  permission?: AuthPermission,
): Promise<AdminActor> {
  const auth = permission
    ? await requirePermission(permission)
    : await requireAdmin();

  return {
    userId: auth.accountId,
    email: auth.email,
  };
}

export type AdminAuditEventInput = {
  actorUserId: string;
  entityType: string;
  entityId?: string | number | null;
  action: string;
  details?: unknown;
  subjectEmployeeId?: string | null;
  beforeSnapshot?: Record<string, unknown> | null;
  afterSnapshot?: Record<string, unknown> | null;
  metadata?: Record<string, unknown> | null;
  correlationId?: string | null;
  database?: DbInsertClient;
};

function adminAuditValues(args: AdminAuditEventInput) {
  return {
    actorUserId: args.actorUserId,
    entityType: args.entityType,
    entityId: args.entityId != null ? String(args.entityId) : null,
    action: args.action,
    details: serializeDetails(args.details),
    subjectEmployeeId: args.subjectEmployeeId ?? null,
    beforeSnapshot: args.beforeSnapshot
      ? (redactAuditValue(args.beforeSnapshot) as Record<string, unknown>)
      : null,
    afterSnapshot: args.afterSnapshot
      ? (redactAuditValue(args.afterSnapshot) as Record<string, unknown>)
      : null,
    metadata: args.metadata
      ? (redactAuditValue(args.metadata) as Record<string, unknown>)
      : null,
    correlationId: args.correlationId ?? null,
  };
}

export async function recordAdminAuditEvent(args: AdminAuditEventInput) {
  const database = args.database ?? db;

  await database.insert(adminAuditEvents).values(adminAuditValues(args));
}

export async function recordAdminAuditEvents(
  args: AdminAuditEventInput[],
  database: DbInsertClient = db,
) {
  if (args.length === 0) return;
  await database.insert(adminAuditEvents).values(args.map(adminAuditValues));
}

export async function recordPayrollRunEvent(args: {
  payrollRunId: string;
  actorUserId: string;
  eventType:
    | "Computed"
    | "MarkedStale"
    | "Reviewed"
    | "Approved"
    | "Posted"
    | "Voided"
    | "Reversed"
    | "PayslipsPublished"
    | "Exported";
  fromStatus?: "Draft" | "Stale" | "Reviewed" | "Approved" | "Posted" | "Void" | null;
  toStatus?: "Draft" | "Stale" | "Reviewed" | "Approved" | "Posted" | "Void" | null;
  notes?: string | null;
  database?: DbInsertClient;
}) {
  const database = args.database ?? db;

  await database.insert(payrollRunEvents).values({
    payrollRunId: args.payrollRunId,
    actorUserId: args.actorUserId,
    eventType: args.eventType,
    fromStatus: args.fromStatus ?? null,
    toStatus: args.toStatus ?? null,
    notes: args.notes ?? null,
  });
}
