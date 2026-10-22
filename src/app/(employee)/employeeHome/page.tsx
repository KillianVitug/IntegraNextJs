
import Link from "next/link";
import {
  Banknote,
  CalendarDays,
  FileText,
  ReceiptText,
  UserRound,
} from "lucide-react";
import { PageHeader, PageShell } from "@/components/layout/page-layout";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { requireEmployee } from "@/lib/auth/server";
import { getEmployeeHomeData } from "@/lib/queries/employeeSelfService";
import { formatEmployeeNoDisplay } from "@/utils/employeeDisplay";

export const metadata = {
  title: "Employee Home",
};

const currencyFormatter = new Intl.NumberFormat("en-PH", {
  style: "currency",
  currency: "PHP",
});

const dateFormatter = new Intl.DateTimeFormat("en-PH", { dateStyle: "medium" });

function formatDate(value: string | null) {
  return value ? dateFormatter.format(new Date(`${value}T00:00:00`)) : "-";
}

export default async function EmployeeHome() {
  const auth = await requireEmployee({ redirectTo: "/" });
  const data = await getEmployeeHomeData(auth.employeeId);

  if (!data.profile) {
    return (
      <PageShell>
        <PageHeader
          title="Employee Home"
          description="Your account is active, but its employee profile could not be loaded. Please contact HR."
        />
      </PageShell>
    );
  }

  const profile = data.profile;
  const shortcuts = [
    {
      title: "My Profile",
      description: "Review personal and employment information.",
      href: "/employeeProfile",
      icon: UserRound,
    },
    {
      title: "Leave Requests",
      description: "File leave and review request history.",
      href: "/employeeLeaves",
      icon: CalendarDays,
    },
    {
      title: "My Loans",
      description: "Review balances and repayment details.",
      href: "/employeeLoans",
      icon: Banknote,
    },
    {
      title: "My Files",
      description: "Open documents kept in your employee record.",
      href: "/employeeProfileFiles",
      icon: FileText,
    },
    {
      title: "Payslips",
      description: "View payroll-published payslips.",
      href: "/employeePayslips",
      icon: ReceiptText,
    },
  ];

  return (
    <PageShell>
      <section className="rounded-2xl border bg-gradient-to-br from-slate-950 via-slate-900 to-sky-900 p-6 text-white shadow-sm sm:p-8">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="text-sm text-sky-200">Employee self-service</p>
            <h1 className="mt-1 text-3xl font-semibold tracking-tight">
              Welcome, {profile.firstName}
            </h1>
            <p className="mt-2 text-sm text-slate-200">
              {formatEmployeeNoDisplay(profile.employeeNo)} · {profile.positionName ?? "Position not assigned"}
            </p>
          </div>
          <div className="rounded-xl border border-white/15 bg-white/10 px-4 py-3 text-sm">
            <p className="font-medium">{profile.employmentStatus ?? "Status not assigned"}</p>
            <p className="text-slate-300">{profile.departmentName ?? "Department not assigned"}</p>
          </div>
        </div>
      </section>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <SummaryCard
          label="Pending leave"
          value={data.summary.pendingLeaveRequests}
          description={`${data.summary.leaveRequests} total leave request(s)`}
        />
        <SummaryCard
          label="Active loans"
          value={data.summary.activeLoans}
          description={`${currencyFormatter.format(data.summary.outstandingLoanBalance)} outstanding`}
        />
        <SummaryCard
          label="Available files"
          value={data.summary.files}
          description="Documents in your employee folders"
        />
        <SummaryCard
          label="Pending profile changes"
          value={data.summary.pendingProfileChanges}
          description="Requests waiting for HR review"
        />
      </div>

      <section className="space-y-3">
        <PageHeader
          title="Self-service shortcuts"
          description="Open the employee workspace you need."
        />
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
          {shortcuts.map((shortcut) => {
            const Icon = shortcut.icon;
            return (
              <Link key={shortcut.href} href={shortcut.href} className="group">
                <Card className="h-full transition group-hover:-translate-y-0.5 group-hover:border-sky-500/50 group-hover:shadow-md">
                  <CardHeader>
                    <Icon className="h-5 w-5 text-sky-700 dark:text-sky-300" />
                    <CardTitle className="text-base">{shortcut.title}</CardTitle>
                    <CardDescription>{shortcut.description}</CardDescription>
                  </CardHeader>
                </Card>
              </Link>
            );
          })}
        </div>
      </section>

      <Card>
        <CardHeader>
          <CardTitle>Recent leave requests</CardTitle>
          <CardDescription>Your five most recently filed requests.</CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Type</TableHead>
                  <TableHead>Coverage</TableHead>
                  <TableHead>Days</TableHead>
                  <TableHead>Filed</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.recentLeaves.map((leave) => (
                  <TableRow key={leave.id}>
                    <TableCell className="font-medium">{leave.leaveType}</TableCell>
                    <TableCell>
                      {formatDate(leave.leaveStartDate ?? leave.dateFiled)}
                      {leave.leaveEndDate && leave.leaveEndDate !== leave.leaveStartDate
                        ? ` to ${formatDate(leave.leaveEndDate)}`
                        : ""}
                    </TableCell>
                    <TableCell>{Number(leave.noOfDays)}</TableCell>
                    <TableCell>{formatDate(leave.dateFiled)}</TableCell>
                    <TableCell>{leave.status}</TableCell>
                  </TableRow>
                ))}
                {data.recentLeaves.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={5} className="py-8 text-center text-muted-foreground">
                      No leave requests have been filed.
                    </TableCell>
                  </TableRow>
                ) : null}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>
    </PageShell>
  );
}

function SummaryCard({ label, value, description }: { label: string; value: number; description: string }) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardDescription>{label}</CardDescription>
        <CardTitle className="text-3xl tabular-nums">{value}</CardTitle>
      </CardHeader>
      <CardContent>
        <p className="text-sm text-muted-foreground">{description}</p>
      </CardContent>
    </Card>
  );
}
