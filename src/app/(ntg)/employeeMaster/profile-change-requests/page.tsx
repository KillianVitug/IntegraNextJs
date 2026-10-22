import { AUTH_PERMISSIONS } from "@/lib/auth/permissions";
import { requirePermission } from "@/lib/auth/server";
import {
  listProfileChangeRequestsForReview,
  reviewProfileChangeRequestAction,
} from "@/app/actions/profileChangeAction";
import { PageHeader } from "@/components/layout/page-layout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export const metadata = { title: "Profile Change Review" };

export default async function ProfileChangeReviewPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requirePermission(AUTH_PERMISSIONS.EMPLOYEE_PROFILE_CHANGES_REVIEW, { redirectTo: "/" });
  const params = await searchParams;
  const allowedStatuses = ["Pending", "Approved", "Denied", "Cancelled"] as const;
  const status = allowedStatuses.includes(params.status as (typeof allowedStatuses)[number])
    ? (params.status as (typeof allowedStatuses)[number])
    : "Pending";
  const rows = await listProfileChangeRequestsForReview({ search: params.search, status });

  return (
    <div className="space-y-6">
      <PageHeader title="Profile Change Review" description="Compare employee-submitted personal details and apply approved changes atomically." />
      <form method="get" className="flex flex-wrap gap-2 rounded-lg border p-4">
        <Input name="search" defaultValue={params.search} placeholder="Employee no. or name" className="max-w-sm" />
        <select name="status" defaultValue={status} className="h-10 rounded-md border bg-background px-3">
          {allowedStatuses.map((item) => <option key={item}>{item}</option>)}
        </select>
        <Button type="submit">Filter</Button>
      </form>
      <div className="space-y-4">
        {rows.map(({ request, employeeNo, firstName, lastName }) => (
          <article key={request.id} className="rounded-lg border p-4">
            <div className="mb-3"><h2 className="font-semibold">{lastName}, {firstName} · {employeeNo}</h2><p className="text-xs text-muted-foreground">Submitted {request.createdAt.toLocaleString()} · {request.status}</p></div>
            <dl className="grid gap-2 text-sm md:grid-cols-2">
              {Object.entries(request.proposedValues).map(([key, value]) => <div key={key}><dt className="font-medium">{key}</dt><dd>{String(request.originalValues[key as keyof typeof request.originalValues] ?? "—")} → {String(value ?? "—")}</dd></div>)}
            </dl>
            {request.requestReason ? <p className="mt-3 text-sm">Employee reason: {request.requestReason}</p> : null}
            {request.status === "Pending" ? (
              <div className="mt-4 grid gap-3 md:grid-cols-2">
                <form action={reviewProfileChangeRequestAction} className="flex gap-2">
                  <input type="hidden" name="requestId" value={request.id} /><input type="hidden" name="decision" value="Approved" />
                  <Input name="reviewerNote" placeholder="Approval note (optional)" /><Button type="submit">Approve</Button>
                </form>
                <form action={reviewProfileChangeRequestAction} className="flex gap-2">
                  <input type="hidden" name="requestId" value={request.id} /><input type="hidden" name="decision" value="Denied" />
                  <Input name="reviewerNote" placeholder="Denial reason" required /><Button type="submit" variant="destructive">Deny</Button>
                </form>
              </div>
            ) : request.reviewerNote ? <p className="mt-3 text-sm">Reviewer note: {request.reviewerNote}</p> : null}
          </article>
        ))}
        {rows.length === 0 ? <p className="rounded-lg border p-4">No requests match this filter.</p> : null}
      </div>
    </div>
  );
}
