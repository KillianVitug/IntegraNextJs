import { AccessManagementClient } from "./AccessManagementClient";
import { listAccountAccessRows, requirePermission } from "@/lib/auth/server";
import { AUTH_PERMISSIONS } from "@/lib/auth/permissions";
import { fetchDepartments } from "@/lib/queries/fetchLookupData";
import Link from "next/link";
import { Button } from "@/components/ui/button";

export const metadata = {
  title: "Access Management",
};

const accountStatuses = ["PendingSetup", "Active", "Locked", "Disabled"] as const;

export default async function AccessManagementPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requirePermission(AUTH_PERMISSIONS.ACCESS_MANAGE, { redirectTo: "/" });
  const params = await searchParams;
  const requestedPage = Number(Array.isArray(params.page) ? params.page[0] : params.page);
  const page = Number.isInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
  const search = String(Array.isArray(params.q) ? params.q[0] ?? "" : params.q ?? "").trim();
  const rawStatus = String(
    Array.isArray(params.status) ? params.status[0] ?? "" : params.status ?? "",
  );
  const status = accountStatuses.find((value) => value === rawStatus);
  const [accountPage, departments] = await Promise.all([
    listAccountAccessRows({ page, pageSize: 50, search, status }),
    fetchDepartments(),
  ]);
  const accounts = accountPage.data.map((account) => ({
      ...account,
      createdAt: account.createdAt.toISOString(),
      lastLoginAt: account.lastLoginAt ? account.lastLoginAt.toISOString() : null,
    }));

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-semibold tracking-tight">Access Management</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Manage account groups, lifecycle status, sessions, and password resets.
        </p>
      </div>
      <form className="flex flex-wrap items-end gap-3 rounded-lg border bg-white p-4">
        <label className="grid min-w-64 gap-1 text-sm">
          Search
          <input
            name="q"
            defaultValue={search}
            placeholder="Employee, number, or email"
            className="h-9 rounded-md border px-3"
          />
        </label>
        <label className="grid gap-1 text-sm">
          Status
          <select
            name="status"
            defaultValue={status ?? ""}
            className="h-9 rounded-md border bg-white px-3"
          >
            <option value="">All statuses</option>
            {accountStatuses.map((value) => (
              <option key={value} value={value}>{value}</option>
            ))}
          </select>
        </label>
        <Button type="submit">Apply filters</Button>
      </form>
      <AccessManagementClient
        accounts={accounts}
        dtrAccessAvailable={accountPage.dtrAccessAvailable}
        departments={departments.map((department) => ({
          id: department.id,
          code: department.code,
          name: department.name,
        }))}
      />
      <div className="flex items-center justify-between text-sm text-muted-foreground">
        <span>
          {accountPage.total === 0
            ? "No accounts"
            : `${(accountPage.page - 1) * accountPage.pageSize + 1}-${Math.min(
                accountPage.page * accountPage.pageSize,
                accountPage.total,
              )} of ${accountPage.total}`}
        </span>
        <div className="flex gap-2">
          {accountPage.page > 1 ? (
            <Button variant="outline" size="sm" asChild>
              <Link href={`/access-management?page=${accountPage.page - 1}&q=${encodeURIComponent(search)}&status=${status ?? ""}`}>
                Previous
              </Link>
            </Button>
          ) : null}
          {accountPage.page * accountPage.pageSize < accountPage.total ? (
            <Button variant="outline" size="sm" asChild>
              <Link href={`/access-management?page=${accountPage.page + 1}&q=${encodeURIComponent(search)}&status=${status ?? ""}`}>
                Next
              </Link>
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
