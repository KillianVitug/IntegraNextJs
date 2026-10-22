import Link from "next/link";
import { AUTH_PERMISSIONS } from "@/lib/auth/permissions";
import { hasPermission, requirePermission } from "@/lib/auth/server";
import { fetchDepartments } from "@/lib/queries/fetchLookupData";
import { getEmployeeReadinessDashboard } from "@/lib/queries/employeeReadiness";
import { PageHeader } from "@/components/layout/page-layout";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatEmployeeNoDisplay } from "@/utils/employeeDisplay";
import { provisionEmployeeLoginAction } from "@/app/actions/authAction";

export const metadata = { title: "Employee Readiness" };

type SearchParams = Promise<Record<string, string | undefined>>;

function numberParam(value: string | undefined) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function pageHref(params: Record<string, string | undefined>, page: number) {
  const next = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value && key !== "page") next.set(key, value);
  }
  next.set("page", String(page));
  return `/employeeReadiness?${next.toString()}`;
}

export default async function EmployeeReadinessPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const auth = await requirePermission(AUTH_PERMISSIONS.EMPLOYEE_READINESS_VIEW, {
    redirectTo: "/",
  });
  const canManageOnboarding = hasPermission(
    auth,
    AUTH_PERMISSIONS.EMPLOYEE_ONBOARDING_MANAGE,
  );
  const params = await searchParams;
  const departmentsPromise = fetchDepartments();
  const dashboardPromise = getEmployeeReadinessDashboard({
    periodId: params.periodId,
    search: params.search,
    departmentId: numberParam(params.departmentId),
    readiness: ["Ready", "Warning", "Blocked", "Ineligible"].includes(
      params.readiness ?? "",
    )
      ? (params.readiness as "Ready" | "Warning" | "Blocked" | "Ineligible")
      : undefined,
    employmentStatus: params.employmentStatus,
    accountStatus: params.accountStatus,
    page: numberParam(params.page),
  });
  const [departments, dashboard] = await Promise.all([
    departmentsPromise,
    dashboardPromise,
  ]);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Employee Readiness"
        description="Resolve employee setup gaps and provision Rank-and-File login access without email verification."
      />

      <form method="get" className="grid gap-3 rounded-lg border p-4 md:grid-cols-8">
        <input
          name="search"
          defaultValue={params.search}
          placeholder="Employee no., name, or email"
          className="h-10 rounded-md border bg-background px-3 md:col-span-2"
        />
        <select name="periodId" defaultValue={dashboard.selectedPeriod?.id} className="h-10 rounded-md border bg-background px-2">
          {dashboard.periods.map((period) => (
            <option key={period.id} value={period.id}>{period.code}</option>
          ))}
        </select>
        <select name="departmentId" defaultValue={params.departmentId ?? ""} className="h-10 rounded-md border bg-background px-2">
          <option value="">All departments</option>
          {departments.map((item) => <option key={item.id} value={item.id}>{item.code} | {item.name}</option>)}
        </select>
        <select name="readiness" defaultValue={params.readiness ?? ""} className="h-10 rounded-md border bg-background px-2">
          <option value="">All readiness states</option>
          {(["Ready", "Warning", "Blocked", "Ineligible"] as const).map((state) => <option key={state}>{state}</option>)}
        </select>
        <select name="employmentStatus" defaultValue={params.employmentStatus ?? ""} className="h-10 rounded-md border bg-background px-2">
          <option value="">All employment statuses</option>
          {(["Regular", "Probationary", "Contractual", "Finished Conctract", "Resigned", "Temporary", "Terminated"] as const).map((status) => (
            <option key={status} value={status}>
              {status === "Finished Conctract" ? "Finished Contract" : status}
            </option>
          ))}
        </select>
        <select name="accountStatus" defaultValue={params.accountStatus ?? ""} className="h-10 rounded-md border bg-background px-2">
          <option value="">All account statuses</option>
          <option value="NotProvisioned">Not provisioned</option>
          {(["PendingSetup", "Active", "Locked", "Disabled"] as const).map((status) => <option key={status}>{status}</option>)}
        </select>
        <Button type="submit">Apply filters</Button>
      </form>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {Object.entries(dashboard.counts).map(([label, count]) => (
          <Card key={label}>
            <CardHeader className="pb-2"><CardTitle className="text-sm">{label}</CardTitle></CardHeader>
            <CardContent className="text-3xl font-semibold">{count}</CardContent>
          </Card>
        ))}
      </div>

      {!dashboard.selectedPeriod ? (
        <p className="rounded-lg border p-4">Seed semi-monthly payroll periods before checking readiness.</p>
      ) : (
        <div className="overflow-hidden rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Employee</TableHead>
                <TableHead>Department</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Account</TableHead>
                <TableHead>Explanation</TableHead>
                <TableHead className="text-right">Action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {dashboard.rows.map(({ source, readiness }) => (
                <TableRow key={source.employeeId}>
                  <TableCell>
                    <div className="font-medium">{readiness.employeeName}</div>
                    <div className="text-xs text-muted-foreground">{formatEmployeeNoDisplay(source.employeeNo)}</div>
                  </TableCell>
                  <TableCell>{source.departmentName ?? "—"}</TableCell>
                  <TableCell>{readiness.status}</TableCell>
                  <TableCell>{readiness.accountStatus ?? "Not provisioned"}</TableCell>
                  <TableCell className="max-w-xl">
                    {readiness.eligibilityReason ? (
                      <span>{readiness.eligibilityReason}</span>
                    ) : readiness.issues.length ? (
                      <ul className="list-disc space-y-1 pl-4 text-sm">
                        {readiness.issues.slice(0, 4).map((item) => (
                          <li key={item.code}>
                            <Link href={item.remediationHref} className="underline underline-offset-2">
                              {item.message}
                            </Link>
                          </li>
                        ))}
                        {readiness.issues.length > 4 ? <li>+{readiness.issues.length - 4} more</li> : null}
                      </ul>
                    ) : <span>No setup issues.</span>}
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-2">
                      {canManageOnboarding && readiness.accountStatus === null && source.email ? (
                        <form action={provisionEmployeeLoginAction}>
                          <input type="hidden" name="employeeId" value={source.employeeId} />
                          <Button type="submit" variant="outline" size="sm">Provision login</Button>
                        </form>
                      ) : null}
                      <Button asChild variant="outline" size="sm">
                        <Link href={`/employeeMaster/form?employeeId=${source.employeeId}`}>Open employee</Link>
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
              {dashboard.rows.length === 0 ? (
                <TableRow><TableCell colSpan={6}>No employees match the selected filters.</TableCell></TableRow>
              ) : null}
            </TableBody>
          </Table>
        </div>
      )}

      <div className="flex items-center justify-between">
        <p className="text-sm text-muted-foreground">Page {dashboard.page} of {dashboard.pageCount} · {dashboard.total} result(s)</p>
        <div className="flex gap-2">
          <Button asChild variant="outline" size="sm" disabled={dashboard.page <= 1}>
            <Link href={pageHref(params, Math.max(1, dashboard.page - 1))}>Previous</Link>
          </Button>
          <Button asChild variant="outline" size="sm" disabled={dashboard.page >= dashboard.pageCount}>
            <Link href={pageHref(params, Math.min(dashboard.pageCount, dashboard.page + 1))}>Next</Link>
          </Button>
        </div>
      </div>
      {dashboard.truncated ? <p className="text-sm text-destructive">Results reached the 10,000-employee Phase 1 design limit. Narrow the filters.</p> : null}
    </div>
  );
}
