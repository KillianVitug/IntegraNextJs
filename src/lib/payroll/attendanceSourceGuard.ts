import { and, desc, eq, gte, inArray, lte, or, sql } from "drizzle-orm";
import { db, type DbClient } from "@/db";
import { attendanceSourcePeriods, attendanceSourceRuns, attendanceSourceMappings, attendanceSourceEvents, attendanceSourceProjections, attendanceSourceIdentities, attendanceResolutions } from "@/db/attendanceSourceSchema";
import { adminAuditEvents, attendanceImportBatches, attendanceRawLogs, payrollRunEvents } from "@/db/schema";
import { workTreatments, workHistory } from "@/db/attendanceWorkbenchSchema";
import { resolutionDigest } from "./attendanceResolution";
import { sourceDayOffset } from "./attendanceSourceClient";
import { PayrollValidationError } from "./validation";
export class AttendanceSourceIssue extends PayrollValidationError {
  constructor(public code:string, message:string, public needsSync:boolean) { super(message); }
}

export async function lockAttendancePayrollInput(tx: DbClient) {
  await tx.execute(sql`select pg_advisory_xact_lock(73612849)`);
}

export function attendanceApiRequired(periodId: string) {
  const ids = (process.env.ATTENDANCE_API_REQUIRED_PERIOD_IDS ?? "").split(",").map(id => id.trim()).filter(Boolean);
  if (ids.some(id => !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))) {
    throw new PayrollValidationError("Attendance-required period configuration is invalid. Ask the administrator to correct the configured period IDs before continuing payroll.");
  }
  return ids.some(id => id.toLowerCase() === periodId.toLowerCase());
}
export function attendanceSourceDateFilter(start: string, end: string) {
  const original=and(gte(attendanceRawLogs.logDate,start),lte(attendanceRawLogs.logDate,end));
  if(process.env.ATTENDANCE_SOURCE_ENABLED !== "true") return process.env.ATTENDANCE_WORKBENCH_ENABLED==="true"?and(original,sql`not exists(select 1 from attendance_work_exclusions x where x.raw_log_id=${attendanceRawLogs.id} and x.active)`):original;
  const dates=or(original,and(eq(attendanceImportBatches.sourceFormat,"API"),gte(attendanceRawLogs.logDate,sourceDayOffset(start,-1)),lte(attendanceRawLogs.logDate,sourceDayOffset(end,1))));
  return process.env.ATTENDANCE_WORKBENCH_ENABLED==="true"?and(dates,sql`not exists(select 1 from attendance_work_exclusions x where x.raw_log_id=${attendanceRawLogs.id} and x.active)`):dates;
}
// Older connector-only installations can run without the workbench schema.
export async function hasDecisionTables(database:DbClient) {
  const result=await database.execute(sql`select to_regclass('public.attendance_work_treatments') is not null as installed`);
  return result.rows[0]?.installed===true;
}

// A local decision also produces an API-format import batch. Only batches
// backed by an actual manager plan are exempt from the disconnected API guard.
export async function managerDecisionVersion(periodId:string,database:DbClient) {
  if (!await hasDecisionTables(database)) return null;
  const rows=await database.select({id:workTreatments.id,version:workTreatments.version})
    .from(workTreatments).where(and(eq(workTreatments.periodId,periodId),eq(workTreatments.active,true),
      sql`exists (select 1 from attendance_work_plans p join attendance_work_batches b on b.id=p.batch_id
        where p.id=${workTreatments.planId} and b.actor like 'manager:%')`)).orderBy(workTreatments.id);
  return rows.length ? resolutionDigest(rows) : null;
}

export async function attendanceSourceVersion(periodId: string, database: DbClient = db): Promise<string|null> {
  if(process.env.ATTENDANCE_WORKBENCH_ENABLED==="true")return attendancePayrollSnapshot(database,periodId);
  return sourceVersionWithDecisions(periodId,database,await managerDecisionVersion(periodId,database));
}

async function sourceVersionWithDecisions(periodId:string,database:DbClient,local:string|null) {
  if (process.env.ATTENDANCE_SOURCE_ENABLED !== "true") return local;
  const [run] = await database.select().from(attendanceSourceRuns).where(and(eq(attendanceSourceRuns.payrollPeriodId, periodId), eq(attendanceSourceRuns.state, "Complete"))).orderBy(desc(attendanceSourceRuns.startedAt)).limit(1);
  return local ? resolutionDigest([run?.id??null,local]) : run?.id ?? null;
}
export async function confirmAttendanceSourceSummaryRefresh(tx: DbClient, periodId: string, version: string | null, completedWholePeriod = true) {
  if (process.env.ATTENDANCE_SOURCE_ENABLED !== "true" && process.env.ATTENDANCE_WORKBENCH_ENABLED !== "true" && !version && !await managerDecisionVersion(periodId,tx)) return;
  await tx.execute(sql`select pg_advisory_xact_lock(73612849)`);
  const [state] = await tx.select().from(attendanceSourcePeriods).where(eq(attendanceSourcePeriods.payrollPeriodId, periodId));
  if (await attendanceSourceVersion(periodId, tx) !== version) throw new PayrollValidationError("Attendance changed while summaries were loading. Refresh again.");
  if(completedWholePeriod && (process.env.ATTENDANCE_WORKBENCH_ENABLED==="true" || await managerDecisionVersion(periodId,tx))) await tx.insert(workHistory).values({actor:"system:DTR refresh",action:"DTR inputs refreshed",details:{periodId,version}});
  if (state && completedWholePeriod) await tx.update(attendanceSourcePeriods).set({ summariesRunId: state.inputRunId }).where(eq(attendanceSourcePeriods.payrollPeriodId, periodId));
}
export async function assertAttendanceSourceReady(periodId: string, database: DbClient = db, members?:string[]) {
  if(process.env.ATTENDANCE_WORKBENCH_ENABLED==="true"){
    const [state]=await database.select().from(attendanceSourcePeriods).where(eq(attendanceSourcePeriods.payrollPeriodId,periodId));
    if(state&&state.inputRunId!==state.summariesRunId)throw new PayrollValidationError("Approved attendance inputs need DTR refresh before payroll computation. Missing phone uploads do not block this refresh.");
    const version=await attendancePayrollSnapshot(database,periodId);
    const [decision]=await database.select({id:workTreatments.id}).from(workTreatments).where(and(eq(workTreatments.periodId,periodId),eq(workTreatments.active,true),sql`${workTreatments.payload}->>'kind'='AdminDecision'`)).limit(1);
    if(decision){
      const [receipt]=await database.select({id:workHistory.id}).from(workHistory).where(and(eq(workHistory.action,"DTR inputs refreshed"),sql`${workHistory.details}->>'periodId'=${periodId}`,sql`${workHistory.details}->>'version'=${version}`)).limit(1);
      if(!receipt)throw new PayrollValidationError("Approved attendance needs a DTR refresh before daily payroll calculation. Missing uploads do not block the refresh.");
    }
    return version;
  }
  const local = await managerDecisionVersion(periodId,database);
  if (local) {
    const version = await sourceVersionWithDecisions(periodId,database,local);
    const [receipt] = await database.select({id:workHistory.id}).from(workHistory).where(and(
      eq(workHistory.action,"DTR inputs refreshed"),sql`${workHistory.details}->>'periodId'=${periodId}`,
      sql`${workHistory.details}->>'version'=${version}`)).limit(1);
    if(!receipt)throw new PayrollValidationError("Approved manager attendance needs a full DTR refresh before payroll calculation.");
  }
  const required = attendanceApiRequired(periodId);
  if (process.env.ATTENDANCE_SOURCE_ENABLED !== "true") {
    // Existing base tables remain available before connector migration. Compare
    // enum text so legacy databases without the API enum value remain compatible.
    const [apiBatch] = await database.select({ id: attendanceImportBatches.id }).from(attendanceImportBatches)
      .where(and(eq(attendanceImportBatches.payrollPeriodId, periodId), sql`${attendanceImportBatches.sourceFormat}::text = 'API'`,
        local ? sql`not exists(select 1 from attendance_work_plans p join attendance_work_batches b on b.id=p.batch_id
          where b.actor like 'manager:%' and p.state='Resolved' and
          ${attendanceImportBatches.sourceFileName}='admin-decision:'||p.id::text||':'||${attendanceImportBatches.payrollPeriodId}::text)` : undefined)).limit(1);
    if (required || apiBatch) throw new PayrollValidationError("This period requires attendance API input, but the connection is disabled. Ask the administrator to restore the connection, then sync the period.");
    return local;
  }
  const [latest] = await database.select().from(attendanceSourceRuns).where(eq(attendanceSourceRuns.payrollPeriodId, periodId)).orderBy(desc(attendanceSourceRuns.startedAt)).limit(1);
  const [run] = await database.select().from(attendanceSourceRuns).where(and(eq(attendanceSourceRuns.payrollPeriodId, periodId), eq(attendanceSourceRuns.state, "Complete"))).orderBy(desc(attendanceSourceRuns.startedAt)).limit(1);
  const resolutionChanges = await database.select({ id: attendanceResolutions.id }).from(attendanceResolutions).where(and(or(eq(attendanceResolutions.payrollPeriodId, periodId), sql`${attendanceResolutions.duplicateMetadata}->'impactedPeriodIds' @> jsonb_build_array(${periodId}::text)`, sql`exists (select 1 from attendance_source_projections rp where rp.payroll_period_id = ${periodId}::uuid and ${attendanceResolutions.eventIds} @> jsonb_build_array(rp.event_id::text))`), or(sql`${attendanceResolutions.state} IN ('Pending','Sending','Failed')`, run ? sql`${attendanceResolutions.updatedAt} > ${run.startedAt}` : sql`true`))).limit(1);
  if (resolutionChanges.length) throw new AttendanceSourceIssue("RESOLUTION_CHANGED","Attendance resolutions need approval or changed after this pull. Resolve pending cases, sync again and refresh DTR before continuing payroll.",true);
  if (!run) {
    if (latest || required) throw new PayrollValidationError("This period has no successful attendance API sync. Open Attendance connection and sync the whole period before computing payroll.");
    return local ? resolutionDigest([null,local]) : null;
  }
  if (latest && latest.state !== "Complete" && latest.startedAt >= run.startedAt) throw new PayrollValidationError("The latest attendance sync has not completed successfully. Retry it in Attendance connection before continuing payroll.");
  const changedMappings = await database.select({ sourceId: attendanceSourceMappings.sourceEmployeeId })
    .from(attendanceSourceMappings)
    .innerJoin(attendanceSourceEvents, eq(attendanceSourceEvents.sourceEmployeeId, attendanceSourceMappings.sourceEmployeeId))
    .innerJoin(attendanceSourceProjections, eq(attendanceSourceProjections.eventId, attendanceSourceEvents.eventId))
    .where(and(eq(attendanceSourceProjections.payrollPeriodId, periodId), sql`${attendanceSourceMappings.updatedAt} > ${run.startedAt}`)).limit(1);
  if (changedMappings.length) throw new AttendanceSourceIssue("MAPPING_CHANGED","Employee mappings changed after this attendance pull started. Sync the period again, refresh DTR summaries and recompute payroll.",true);
  // Durable identity revisions also cover removed mappings; absence of a mapping
  // must never let an old successful sync/summarization authorize payroll.
  const identityChanges = await database.select({ sourceId: attendanceSourceIdentities.sourceEmployeeId }).from(attendanceSourceIdentities)
    .innerJoin(attendanceSourceEvents, eq(attendanceSourceEvents.sourceEmployeeId, attendanceSourceIdentities.sourceEmployeeId))
    .innerJoin(attendanceSourceProjections, eq(attendanceSourceProjections.eventId, attendanceSourceEvents.eventId))
    .where(and(eq(attendanceSourceProjections.payrollPeriodId, periodId), sql`${attendanceSourceIdentities.updatedAt} > ${run.startedAt}`)).limit(1);
  if (identityChanges.length) throw new AttendanceSourceIssue("IDENTITY_CHANGED","Employee mappings or classifications changed after this attendance pull started. Sync again and refresh DTR before continuing payroll.",true);
  const changedEvidence = await database.select({ id: attendanceSourceEvents.eventId }).from(attendanceSourceProjections).innerJoin(attendanceSourceEvents, eq(attendanceSourceEvents.eventId, attendanceSourceProjections.eventId)).where(and(eq(attendanceSourceProjections.payrollPeriodId, periodId), sql`${attendanceSourceEvents.seenAt} > ${run.completedAt}`)).limit(1);
  if (changedEvidence.length) throw new AttendanceSourceIssue("SOURCE_CHANGED","Source evidence changed since this period was synced. Sync again and review the updated attendance.",true);
  const [state] = await database.select().from(attendanceSourcePeriods).where(eq(attendanceSourcePeriods.payrollPeriodId, periodId));
  const counts = run?.counts as Record<string, number> | null;
  if(process.env.ATTENDANCE_WORKBENCH_ENABLED==="true")await (await import("./attendanceWorkbenchDelivery")).assertWorkbenchReady(periodId,database);
  let unrelated=false;
  if(members?.length && counts && !counts.unmatched && !counts.boundaryReview && (counts.withheld||counts.lateChanges||counts.clearedEmployees)){
    const [event]=await database.select({details:adminAuditEvents.details}).from(adminAuditEvents)
      .where(and(eq(adminAuditEvents.entityId,run.id),eq(adminAuditEvents.action,"attendance.api_reconciled"))).limit(1);
    const issues=event?.details ? JSON.parse(event.details).issueEmployees : null;
    unrelated=Array.isArray(issues)&&issues.length>0&&issues.every(id=>typeof id==="string"&&!members.includes(id));
  }
  if (!unrelated && (!counts || counts.unmatched || counts.withheld || counts.lateChanges || counts.boundaryReview || counts.clearedEmployees)) throw new PayrollValidationError(`Attendance source has unresolved exceptions: ${counts?.unmatched ?? 0} unmatched, ${counts?.withheld ?? 0} withheld, ${counts?.boundaryReview ?? 0} boundary reviews, ${counts?.clearedEmployees ?? 0} cleared employee-periods and ${counts?.lateChanges ?? 0} late changes. Open Attendance connection, resolve the listed issues and sync again. Counts can overlap.`);
  if (state && state.inputRunId !== state.summariesRunId) throw new PayrollValidationError("Attendance API input changed. Refresh attendance summaries before computing payroll.");
  return local ? resolutionDigest([run.id,local]) : run.id;
}
export async function confirmAttendanceSourcePayrollInput(tx: DbClient, periodId: string, version: string | null,members?:string[]) {
  await lockAttendancePayrollInput(tx);
  if (await assertAttendanceSourceReady(periodId, tx,members) !== version) throw new PayrollValidationError("Attendance changed while payroll was computing. Refresh summaries and recompute.");
}

// Store the durable input version in the existing Computed audit event. An unchanged
// repeat pull need not force a recompute; changed input always has a new inputRunId.
export async function attendancePayrollSnapshot(tx: DbClient, periodId: string) {
  if (process.env.ATTENDANCE_WORKBENCH_ENABLED !== "true") {
    const local = await managerDecisionVersion(periodId,tx);
    if (local) return sourceVersionWithDecisions(periodId,tx,local);
    if (process.env.ATTENDANCE_SOURCE_ENABLED !== "true") return null;
  }
  const [state] = await tx.select().from(attendanceSourcePeriods).where(eq(attendanceSourcePeriods.payrollPeriodId, periodId));
  if(process.env.ATTENDANCE_WORKBENCH_ENABLED==="true"){
    const decisions=await tx.select({id:workTreatments.id,version:workTreatments.version}).from(workTreatments).where(and(eq(workTreatments.periodId,periodId),eq(workTreatments.active,true)));
    return resolutionDigest([state?.inputRunId??null,decisions.sort((a,b)=>a.id.localeCompare(b.id))]);
  }
  return state?.inputRunId ?? null;
}

// Branch runs retain the exact payable projection and decision versions for
// their roster. A later upload for another branch must not invalidate approval.
export async function runAttendanceVersion(tx: DbClient,periodId:string,members?:string[]) {
  if(!members?.length)return attendancePayrollSnapshot(tx,periodId);
  const decisions=await hasDecisionTables(tx) ? await tx.select({id:workTreatments.id,version:workTreatments.version})
    .from(workTreatments).where(and(eq(workTreatments.periodId,periodId),eq(workTreatments.active,true),
      inArray(workTreatments.employeeId,members))).orderBy(workTreatments.id) : [];
  const source=process.env.ATTENDANCE_SOURCE_ENABLED==="true" ? await tx.select({
    employee:attendanceSourceProjections.employeeId,event:attendanceSourceProjections.eventId,
    log:attendanceSourceProjections.rawLogId,hash:attendanceSourceProjections.payloadHash
  }).from(attendanceSourceProjections).where(and(eq(attendanceSourceProjections.payrollPeriodId,periodId),
    inArray(attendanceSourceProjections.employeeId,members),sql`${attendanceSourceProjections.rawLogId} is not null`))
    .orderBy(attendanceSourceProjections.eventId) : [];
  const logs=await tx.select({id:attendanceRawLogs.id,hash:attendanceRawLogs.normalizedHash,employee:attendanceRawLogs.employeeId})
    .from(attendanceRawLogs).innerJoin(attendanceImportBatches,eq(attendanceImportBatches.id,attendanceRawLogs.batchId))
    .where(and(eq(attendanceImportBatches.payrollPeriodId,periodId),inArray(attendanceRawLogs.employeeId,members)))
    .orderBy(attendanceRawLogs.id);
  return resolutionDigest([periodId,[...members].sort(),decisions,source,logs]);
}

export async function assertAttendancePayrollSnapshot(tx: DbClient, periodId: string, payrollRunId: string,members?:string[]) {
  await assertAttendanceSourceReady(periodId, tx,members);
  const inputRunId = await runAttendanceVersion(tx, periodId,members);
  if (!inputRunId) return;
  const [event] = await tx.select({ notes: payrollRunEvents.notes }).from(payrollRunEvents)
    .where(and(eq(payrollRunEvents.payrollRunId, payrollRunId), eq(payrollRunEvents.eventType, "Computed")))
    .orderBy(desc(payrollRunEvents.createdAt), desc(payrollRunEvents.id)).limit(1);
  let snapshot: unknown;
  try { snapshot = JSON.parse(event?.notes ?? "null"); } catch { snapshot = null; }
  if (!snapshot || typeof snapshot !== "object" || !("attendanceSourceInputRunId" in snapshot) || snapshot.attendanceSourceInputRunId !== inputRunId) {
    throw new PayrollValidationError("This payroll was not computed from the current attendance input. Refresh DTR summaries and recompute the draft before reviewing, approving or posting it.");
  }
}
