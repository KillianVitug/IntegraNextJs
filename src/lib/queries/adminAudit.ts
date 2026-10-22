import { and, desc, eq, lt, or } from "drizzle-orm";
import { db } from "@/db";
import { adminAuditEvents, authAccounts } from "@/db/schema";

type AuditCursor = { createdAt: Date; id: string };

function decodeCursor(value?: string): AuditCursor | null {
  if (!value) return null;
  try {
    const decoded = JSON.parse(
      Buffer.from(value, "base64url").toString("utf8"),
    ) as { createdAt?: string; id?: string };
    const createdAt = new Date(decoded.createdAt ?? "");
    return Number.isNaN(createdAt.getTime()) || !decoded.id
      ? null
      : { createdAt, id: decoded.id };
  } catch {
    return null;
  }
}

function encodeCursor(cursor: AuditCursor) {
  return Buffer.from(
    JSON.stringify({ createdAt: cursor.createdAt.toISOString(), id: cursor.id }),
    "utf8",
  ).toString("base64url");
}

export async function listAccountAuditTimeline(args: {
  accountId: string;
  cursor?: string;
  limit?: number;
}) {
  const limit = Math.min(100, Math.max(1, args.limit ?? 50));
  const account = await db.query.authAccounts.findFirst({
    where: eq(authAccounts.id, args.accountId),
    columns: { id: true, employeeId: true },
  });
  if (!account) return null;

  const cursor = decodeCursor(args.cursor);
  const cursorFilter = cursor
    ? or(
        lt(adminAuditEvents.createdAt, cursor.createdAt),
        and(
          eq(adminAuditEvents.createdAt, cursor.createdAt),
          lt(adminAuditEvents.id, cursor.id),
        ),
      )
    : undefined;
  const rows = await db
    .select({
      id: adminAuditEvents.id,
      action: adminAuditEvents.action,
      actorUserId: adminAuditEvents.actorUserId,
      details: adminAuditEvents.details,
      beforeSnapshot: adminAuditEvents.beforeSnapshot,
      afterSnapshot: adminAuditEvents.afterSnapshot,
      metadata: adminAuditEvents.metadata,
      correlationId: adminAuditEvents.correlationId,
      createdAt: adminAuditEvents.createdAt,
    })
    .from(adminAuditEvents)
    .where(
      and(
        or(
          eq(adminAuditEvents.subjectEmployeeId, account.employeeId),
          and(
            eq(adminAuditEvents.entityType, "auth_account"),
            eq(adminAuditEvents.entityId, args.accountId),
          ),
        ),
        cursorFilter,
      ),
    )
    .orderBy(desc(adminAuditEvents.createdAt), desc(adminAuditEvents.id))
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const data = rows.slice(0, limit);
  const last = data[data.length - 1];
  return {
    employeeId: account.employeeId,
    data,
    nextCursor:
      hasMore && last
        ? encodeCursor({ createdAt: last.createdAt, id: last.id })
        : null,
  };
}
