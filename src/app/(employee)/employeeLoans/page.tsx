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
import { getEmployeeLoanPageData } from "@/lib/queries/employeeSelfService";

export const metadata = { title: "My Loans" };

const currencyFormatter = new Intl.NumberFormat("en-PH", {
  style: "currency",
  currency: "PHP",
});
const dateFormatter = new Intl.DateTimeFormat("en-PH", { dateStyle: "medium" });

function formatMoney(value: string | number | null) {
  return currencyFormatter.format(Number(value ?? 0));
}

function formatDate(value: string | null) {
  return value ? dateFormatter.format(new Date(`${value}T00:00:00`)) : "-";
}

function statusClasses(status: string) {
  if (status === "Paid" || status === "Paid With Reloan") {
    return "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300";
  }
  if (status === "Active") {
    return "bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300";
  }
  return "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300";
}

export default async function EmployeeLoansPage() {
  const auth = await requireEmployee({ redirectTo: "/" });
  const data = await getEmployeeLoanPageData(auth.employeeId);

  return (
    <PageShell>
      <PageHeader
        title="My Loans"
        description="Review your recorded loans, deduction terms, amortization, and outstanding balances."
      />

      <div className="grid gap-4 sm:grid-cols-3">
        <Summary label="Loan records" value={String(data.summary.total)} />
        <Summary label="Active loans" value={String(data.summary.active)} />
        <Summary label="Outstanding balance" value={formatMoney(data.summary.balance)} />
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Loan history</CardTitle>
          <CardDescription>
            Loan information is maintained by HR and payroll. Contact HR if a record needs correction.
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Reference</TableHead>
                  <TableHead>Loan</TableHead>
                  <TableHead>Date</TableHead>
                  <TableHead>Granted</TableHead>
                  <TableHead>Amortization</TableHead>
                  <TableHead>Balance</TableHead>
                  <TableHead>Terms</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.loans.map((loan) => (
                  <TableRow key={loan.id}>
                    <TableCell className="font-medium">{loan.loanReferenceNumber}</TableCell>
                    <TableCell>
                      <div>{loan.accountCode ?? "Unassigned code"}</div>
                      <div className="max-w-[220px] truncate text-xs text-muted-foreground" title={loan.accountDescription ?? undefined}>
                        {loan.accountDescription ?? "No description"}
                      </div>
                    </TableCell>
                    <TableCell>{formatDate(loan.loanDate)}</TableCell>
                    <TableCell>{formatMoney(loan.amountGranted)}</TableCell>
                    <TableCell>{formatMoney(loan.amortization)}</TableCell>
                    <TableCell className="font-medium">{formatMoney(loan.loanBalance)}</TableCell>
                    <TableCell>
                      <div>{loan.paymentTerms}</div>
                      <div className="text-xs text-muted-foreground">{loan.termMonths} month(s)</div>
                    </TableCell>
                    <TableCell>
                      <span className={`inline-flex rounded-full px-2 py-1 text-xs font-medium ${statusClasses(loan.status)}`}>
                        {loan.status}
                      </span>
                    </TableCell>
                  </TableRow>
                ))}
                {data.loans.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={8} className="py-10 text-center text-muted-foreground">
                      No loan records are available for your employee account.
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

function Summary({ label, value }: { label: string; value: string }) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardDescription>{label}</CardDescription>
        <CardTitle className="text-2xl tabular-nums">{value}</CardTitle>
      </CardHeader>
    </Card>
  );
}
