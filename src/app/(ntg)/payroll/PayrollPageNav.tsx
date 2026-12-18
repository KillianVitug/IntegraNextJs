"use client";

import Link from "next/link";
import { useEffect } from "react";
import type { ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { PAYROLL_SECTION_PATHS, type PayrollSection } from "./sections";
import { payrollContextHref } from "@/lib/payroll/navigation";

const linkClass = "inline-flex min-h-11 items-center rounded-md border px-3 py-2 text-sm font-medium";
const workshopLinkClass = `${linkClass} justify-center text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring`;

type PayrollNavVariant = "legacy" | "workshop";

/** One navigation vocabulary. View context stays in the URL, never in global state. */
export function PayrollWorkspaceNav({ activeSection, context, variant = "legacy" }: { activeSection: PayrollSection; context?: Record<string, string | undefined>; variant?: PayrollNavVariant }) {
  const searchParams = useSearchParams();
  useEffect(() => {
    const query = new URLSearchParams(searchParams.toString());
    let changed = false;
    for (const key of ["year", "periodId", "group", "runId"]) {
      const value = context?.[key];
      if (value && !query.get(key)) { query.set(key, value); changed = true; }
    }
    if (changed) window.history.replaceState(null, "", `${window.location.pathname}?${query}${window.location.hash}`);
  }, [context, searchParams]);
  function href(section: PayrollSection) {
    return payrollContextHref(PAYROLL_SECTION_PATHS[section], searchParams.toString(), context);
  }
  function item(section: PayrollSection, label: string, active = activeSection === section) {
    return <Link key={section} href={href(section)} aria-current={active ? "page" : undefined} className={`${variant === "workshop" ? workshopLinkClass : linkClass} ${active ? "border-primary bg-primary text-primary-foreground" : "bg-background hover:bg-muted"}`}>{label}</Link>;
  }
  if (variant === "workshop") return <section aria-label="Payroll workshop navigation" className="space-y-3 rounded-xl border bg-card p-3 shadow-sm sm:p-4">
    <div className="flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
      <div><p className="text-sm font-semibold">Payroll workshop</p><p className="text-xs text-muted-foreground">Follow the three main steps, or open a supporting tool.</p></div>
      <p className="text-xs text-muted-foreground">Your selected period and payroll group follow you between pages.</p>
    </div>
    <nav aria-label="Main payroll workflow" className="grid gap-2 sm:grid-cols-3">
      {item("estimate", "1. Estimate")}
      {item("run", "2. Review & finalize")}
      {item("outputs", "3. Reports & payslips", activeSection === "outputs" || activeSection === "report")}
    </nav>
    {(activeSection === "outputs" || activeSection === "report") && <div className="grid gap-2 border-t pt-3 sm:grid-cols-2" aria-label="Reports and payslips sections">{item("outputs", "Payslips & payment lists")}{item("report", "Detailed reports")}</div>}
    <div className="grid gap-2 lg:grid-cols-2">
      <details className="rounded-lg border bg-background p-3" open={["manual", "accountCodes", "attendance", "attendanceHold"].includes(activeSection) || undefined}>
        <summary className="flex min-h-11 cursor-pointer items-center font-medium">Payroll adjustments</summary>
        <p className="mb-3 text-xs text-muted-foreground">Review employee-level attendance, earnings, deductions, and replacements.</p>
        <div className="grid gap-2 sm:grid-cols-2">{item("attendanceBatch", "Batch changes & history")}{item("accountCodes", "Add earnings or deductions")}{item("attendance", "Attendance details & totals")}{item("attendanceHold", "Held-time decisions")}{item("manual", "Replace employee payroll")}</div>
      </details>
      <details className="rounded-lg border bg-background p-3" open={["settings", "specialRun", "accountCodeDefinitions"].includes(activeSection) || undefined}>
        <summary className="flex min-h-11 cursor-pointer items-center font-medium">Advanced & settings</summary>
        <p className="mb-3 text-xs text-muted-foreground">Open specialist payroll tools and configuration.</p>
        <div className="grid gap-2 sm:grid-cols-2">{item("attendanceSources", "Attendance sources")}{item("specialRun", "Special runs")}{item("settings", "Payroll setup")}{item("accountCodeDefinitions", "Account-code definitions")}</div>
      </details>
    </div>
  </section>;
  return <nav aria-label="Payroll workspaces" className="space-y-2">
    <div className="flex flex-wrap gap-2">
      {item("estimate", "Estimate")}
      {item("run", "Review & finalize")}
      {item("outputs", "Reports & payslips", activeSection === "outputs" || activeSection === "report")}
    </div>
    {(activeSection === "outputs" || activeSection === "report") && <div className="flex flex-wrap gap-2" aria-label="Reports and outputs">{item("outputs", "Payslips & payment lists")}{item("report", "Detailed reports")}</div>}
    <details className="rounded-md border p-2" open={["manual", "accountCodes", "attendance", "attendanceHold", "attendanceBatch"].includes(activeSection) || undefined}>
      <summary className="min-h-9 cursor-pointer py-1 text-sm font-medium">Payroll adjustments</summary>
      <div className="flex flex-wrap gap-2 pt-2">{item("attendanceBatch", "Batch changes & history")}{item("accountCodes", "Add earnings or deductions")}{item("attendance", "Attendance details & totals")}{item("attendanceHold", "Held-time decisions")}{item("manual", "Replace employee payroll")}</div>
      <p className="mt-2 text-xs text-muted-foreground">Attendance facts, total-time adjustments and full payroll replacement are separate decisions.</p>
    </details>
    <details className="rounded-md border p-2" open={["settings", "specialRun", "attendanceSources"].includes(activeSection) || undefined}>
      <summary className="min-h-9 cursor-pointer py-1 text-sm font-medium">Advanced & settings</summary>
      <div className="flex flex-wrap gap-2 pt-2">{item("attendanceSources", "Attendance sources")}{item("specialRun", "Special runs")}{item("settings", "Payroll setup")}<Link className={linkClass} href="/constants/accountCode/form">Account-code definitions</Link></div>
    </details>
  </nav>;
}

type HeaderContextItem = { label: string; value: ReactNode };
type HeaderProps = { title: string; description: string; periodCode?: string | null; runLabel?: string | null; groupLabel?: string | null; actions?: ReactNode; contextItems?: HeaderContextItem[]; showPayrollContext?: boolean };

export function PayrollPageHeader({ title, description, periodCode, runLabel, groupLabel, actions, contextItems = [], showPayrollContext = true }: HeaderProps) {
  const items: HeaderContextItem[] = [
    ...(showPayrollContext ? [
    { label: "Period", value: periodCode ?? "Not selected" },
    ...(groupLabel ? [{ label: "Payroll group", value: groupLabel }] : []),
    { label: "Run", value: runLabel ?? "No run" },
    ] : []),
    ...contextItems,
  ];
  return <header className="rounded-xl border bg-card p-4 shadow-sm sm:p-5">
    <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
      <div className="min-w-0 space-y-2"><h1 className="text-2xl font-bold tracking-tight">{title}</h1><p className="max-w-3xl text-sm leading-6 text-muted-foreground">{description}</p></div>
      {actions && <div className="flex w-full flex-wrap items-center gap-2 lg:w-auto lg:shrink-0 lg:justify-end [&>*]:min-h-11 max-sm:[&>*]:w-full">{actions}</div>}
    </div>
    {items.length > 0 && <dl className="mt-4 flex flex-wrap gap-2" aria-label="Current payroll context">{items.map((item, index) => <div key={`${item.label}:${index}`} className="rounded-lg border bg-background px-3 py-2 text-xs"><dt className="text-muted-foreground">{item.label}</dt><dd className="mt-0.5 font-semibold text-foreground">{item.value}</dd></div>)}</dl>}
  </header>;
}

type Props = HeaderProps & { context?: Record<string, string | undefined>; activeSection: PayrollSection };
export function PayrollPageNav({ context, activeSection, ...headerProps }: Props) {
  return <div className="space-y-4">
    <PayrollWorkspaceNav activeSection={activeSection} context={context} variant="workshop"/>
    <PayrollPageHeader {...headerProps}/>
  </div>;
}
