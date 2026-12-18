import "server-only";
import { dailyProtection } from "./dailyBranches";
import { attendanceSourceOrigin } from "./attendanceSourceClient";
import { and, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { db, type DbClient } from "@/db";
import { attendanceSourcePeriods, attendanceSourceRuns } from "@/db/attendanceSourceSchema";
import { workTreatments } from "@/db/attendanceWorkbenchSchema";
import { adminAuditEvents, attendanceDailySummaries, payrollPeriods, payrollRuns } from "@/db/schema";
import { attendanceSourceEnabled, syncAttendanceSourcePeriod } from "./attendanceSourceSync";
import { attendanceSourceStartDate } from "./attendanceSourceRollout";
import { lockAttendancePayrollInput, managerDecisionVersion } from "./attendanceSourceGuard";
import { buildAttendanceSummaryComputations } from "./attendanceSync";
import { loadAttendancePeriodSourceData, mapApprovedCorrectionRows, mapAttendanceRawRowsToParsedLogs, resolveApprovedLeaveFlags } from "./attendancePeriodInputs";

const previewAction = "attendance.phone_dtr_refreshed";

async function protection(database: DbClient, periodId: string) {
  const [period] = await database.select({status: payrollPeriods.status, start: payrollPeriods.startDate})
    .from(payrollPeriods).where(eq(payrollPeriods.id, periodId));
  const cutoff = attendanceSourceStartDate();
  if (!period || (cutoff && period.start < cutoff)) return "outside";
  if (period.status !== "Open") return "protected";
  const [run] = await database.select({id: payrollRuns.id}).from(payrollRuns).where(and(
    eq(payrollRuns.payrollPeriodId, periodId), inArray(payrollRuns.status, ["Reviewed", "Approved", "Posted"]),
    sql`coalesce(${payrollRuns.inputSnapshot}->>'payrollGroup','Legacy') <> 'Monthly' and ${payrollRuns.inputSnapshot}->'branchScope' is null`
  )).limit(1);
  return run ? "protected" : "editable";
}

async function summaryState(database: DbClient, periodId: string) {
  const [state] = await database.select().from(attendanceSourcePeriods)
    .where(eq(attendanceSourcePeriods.payrollPeriodId, periodId));
  const [receipt] = await database.select({id: adminAuditEvents.id, at: adminAuditEvents.createdAt,
    action: adminAuditEvents.action, metadata: adminAuditEvents.metadata})
    .from(adminAuditEvents).where(and(eq(adminAuditEvents.entityType, "attendance_daily_summaries"),
      eq(adminAuditEvents.entityId, periodId), inArray(adminAuditEvents.action, [previewAction, "attendance.summaries_refreshed"])))
    .orderBy(desc(adminAuditEvents.createdAt)).limit(1);
  const pending = !!state && state.inputRunId !== state.summariesRunId;
  return {
    input: state?.inputRunId,
    pending,
    outdated: pending && receipt?.metadata?.inputRunId !== state?.inputRunId,
    revision: [state?.inputRunId, state?.summariesRunId, receipt?.id].join("/"),
    refreshedAt: receipt?.at?.toISOString() ?? null,
    review: receipt?.action === previewAction && receipt.metadata?.review === true,
  };
}

function connectionConfigured() {
  try {
    attendanceSourceOrigin({ origin: process.env.ATTENDANCE_SOURCE_ORIGIN ?? "", token: process.env.ATTENDANCE_SOURCE_TOKEN ?? "" });
    return true;
  } catch {
    return false;
  }
}

export async function phoneDtrStatus(periodId: string, database: DbClient = db) {
  if (!attendanceSourceEnabled()) return null;
  const access = await protection(database, periodId);
  if (access === "outside") return null;
  const scope = eq(attendanceSourceRuns.payrollPeriodId, periodId);
  const [latest] = await database.select().from(attendanceSourceRuns).where(scope)
    .orderBy(desc(attendanceSourceRuns.startedAt)).limit(1);
  const [success] = latest?.state === "Complete" ? [latest] : await database.select().from(attendanceSourceRuns)
    .where(and(scope, eq(attendanceSourceRuns.state, "Complete"))).orderBy(desc(attendanceSourceRuns.startedAt)).limit(1);
  const counts = success?.counts as Record<string,number> | undefined;
  const fetching = latest?.state === "Fetching";
  return {
    ...await summaryState(database, periodId), access, configured: connectionConfigured(),
    fetching: fetching && Date.now() - latest.startedAt.getTime() < 300000,
    failed: latest?.state === "Failed" || (fetching && Date.now() - latest.startedAt.getTime() >= 300000),
    syncedAt: success?.completedAt?.toISOString() ?? null,
    unmatched: counts?.unmatched ?? 0, withheld: counts?.withheld ?? 0,
    late: counts?.lateChanges ?? 0, boundary: counts?.boundaryReview ?? 0,
    cleared: counts?.clearedEmployees ?? 0,
  };
}

// Refresh display rows only. The financial refresh owns summariesRunId, generated
// payroll rows, correction approvals, hold reconciliation and manual payroll.
export async function refreshPhoneDtr(periodId: string, actorUserId: string, database = db) {
  return database.transaction(async tx => {
    await lockAttendancePayrollInput(tx);
    if (await protection(tx, periodId) !== "editable") return "protected";
    const state = await summaryState(tx, periodId);
    if (!state.outdated) return "unchanged";
    const data = await loadAttendancePeriodSourceData(tx, periodId);
    // The source transaction clears the entire affected employee-period for
    // overnight pairing. Leave all other employees' stored summaries intact.
    const {startDate, endDate} = data.payrollPeriod;
    const retained = await tx.selectDistinct({id: attendanceDailySummaries.employeeId})
      .from(attendanceDailySummaries).where(and(gte(attendanceDailySummaries.attendanceDate, startDate),
        lte(attendanceDailySummaries.attendanceDate, endDate)));
    const existing = new Set(retained.map(row => row.id));
    const matched = new Set(data.rawLogs.map(log => log.employeeId));
    const frozen=await dailyProtection(tx,periodId,["Reviewed","Approved","Posted"]);
    const employees = data.employeeRecords.filter(e => !frozen.ids.has(e.id) && !existing.has(e.id) && matched.has(e.id));
    if (!employees.length) return "review";
    const decisions = process.env.ATTENDANCE_WORKBENCH_ENABLED === "true" || await managerDecisionVersion(periodId, tx)
      ? await tx.select().from(workTreatments).where(and(eq(workTreatments.periodId, periodId), eq(workTreatments.active, true))) : [];
    const decided = new Set(decisions.filter(d => (d.payload as {kind?:string})?.kind === "AdminDecision")
      .map(d => d.employeeId + "|" + d.day));
    const rows = buildAttendanceSummaryComputations({
      employees,
      logs: mapAttendanceRawRowsToParsedLogs(data.rawLogs),
      approvedLeaves: await resolveApprovedLeaveFlags(data.approvedLeaves, tx, {initializeDefaults: false}),
      approvedCorrections: mapApprovedCorrectionRows(data.approvedCorrections.filter(r => !decided.has(r.employeeId + "|" + r.attendanceDate))),
      shiftAssignments: data.shiftAssignments, weeklyPatterns: data.weeklyPatterns,
      shiftTableBreaksByShiftTableId: data.shiftTableBreaksByShiftTableId,
      allowedAttendanceDateRange: {startDate, endDate},
    });
    // An offline phone and a future shift can both look like a missing IN.
    // Only explicit status overrides can turn missing evidence into absence here.
    for (const row of rows) {
      if (!row.firstInAt && row.absentMinutes) {
        row.absentMinutes = 0;
        const flags: string[] = JSON.parse(row.anomalyFlags ?? "[]");
        row.anomalyFlags = JSON.stringify([...new Set([...flags, "NO_LOGS"])]);
      }
    }
    for (let i = 0; i < rows.length; i += 200) await tx.insert(attendanceDailySummaries).values(rows.slice(i, i + 200));
    const review = !!(data.dayStatusOverrides.length || data.periodOverrides.length || data.approvedCorrections.length ||
      data.dayMetricOverrides.length || data.dayTypeOverrides.length || decisions.length ||
      rows.some(row => /MISSING_OUT|ODD_PUNCH_COUNT|DOUBLE_PUNCH/.test(row.anomalyFlags ?? "")));
    await tx.insert(adminAuditEvents).values({actorUserId, entityType: "attendance_daily_summaries", entityId: periodId,
      action: previewAction, metadata: {inputRunId: state.input, review, summaryCount: rows.length}});
    return "refreshed";
  });
}

export async function syncPhoneDtr(periodId: string, actorUserId: string) {
  const source = await syncAttendanceSourcePeriod(periodId, actorUserId);
  if (source.duplicateSyncPending) return {...source, dtr: "retry"};
  try {
    return {...source, dtr: await refreshPhoneDtr(periodId, actorUserId)};
  } catch {
    console.error("Phone DTR refresh failed", {periodId, runId: source.runId});
    return {...source, dtr: "failed"};
  }
}
