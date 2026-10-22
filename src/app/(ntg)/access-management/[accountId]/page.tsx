import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { AUTH_PERMISSIONS } from "@/lib/auth/permissions";
import { requirePermission } from "@/lib/auth/server";
import { listAccountAuditTimeline } from "@/lib/queries/adminAudit";

function displayJson(value: unknown) {
  return value == null ? null : JSON.stringify(value, null, 2);
}

export default async function AccountLifecyclePage({
  params,
  searchParams,
}: {
  params: Promise<{ accountId: string }>;
  searchParams: Promise<{ cursor?: string }>;
}) {
  await requirePermission(AUTH_PERMISSIONS.AUDIT_VIEW, { redirectTo: "/" });
  const accountId = z.string().uuid().safeParse((await params).accountId);
  if (!accountId.success) notFound();

  const { cursor } = await searchParams;
  const timeline = await listAccountAuditTimeline({
    accountId: accountId.data,
    cursor,
    limit: 50,
  });
  if (!timeline) notFound();

  return (
    <div className="space-y-6">
      <div>
        <Button asChild variant="outline" size="sm">
          <Link href="/access-management">Back to access management</Link>
        </Button>
        <h1 className="mt-4 text-3xl font-semibold">Account lifecycle</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Account {accountId.data} · Employee {timeline.employeeId}
        </p>
      </div>

      <div className="space-y-3">
        {timeline.data.length === 0 ? (
          <p className="rounded-lg border p-6 text-sm text-muted-foreground">
            No lifecycle events have been recorded for this account.
          </p>
        ) : null}
        {timeline.data.map((event) => (
          <article key={event.id} className="rounded-lg border bg-white p-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2 className="font-medium">{event.action}</h2>
                <p className="text-xs text-muted-foreground">
                  Actor {event.actorUserId}
                  {event.correlationId ? ` · Correlation ${event.correlationId}` : ""}
                </p>
              </div>
              <time className="text-xs text-muted-foreground">
                {event.createdAt.toLocaleString("en-PH", { timeZone: "Asia/Manila" })}
              </time>
            </div>
            {event.details ? <p className="mt-3 whitespace-pre-wrap text-sm">{event.details}</p> : null}
            {event.beforeSnapshot || event.afterSnapshot || event.metadata ? (
              <details className="mt-3 text-xs">
                <summary className="cursor-pointer font-medium">Structured data</summary>
                <pre className="mt-2 overflow-x-auto rounded bg-slate-50 p-3">{[
                  event.beforeSnapshot ? `Before\n${displayJson(event.beforeSnapshot)}` : null,
                  event.afterSnapshot ? `After\n${displayJson(event.afterSnapshot)}` : null,
                  event.metadata ? `Metadata\n${displayJson(event.metadata)}` : null,
                ].filter(Boolean).join("\n\n")}</pre>
              </details>
            ) : null}
          </article>
        ))}
      </div>

      {timeline.nextCursor ? (
        <Button asChild variant="outline">
          <Link href={`/access-management/${accountId.data}?cursor=${encodeURIComponent(timeline.nextCursor)}`}>
            Older events
          </Link>
        </Button>
      ) : null}
    </div>
  );
}
