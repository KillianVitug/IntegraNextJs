import "server-only";
import { and, desc, eq, like, sql } from "drizzle-orm";
import { db, type DbClient } from "@/db";
import { workBatches, workHistory, workPlans } from "@/db/attendanceWorkbenchSchema";
import { lockAttendancePayrollInput } from "@/lib/payroll/attendanceSourceGuard";
import { attendanceBatchCompletion } from "@/lib/payroll/attendanceCompletion";
import { refreshAttendanceDecisionDtr } from "@/lib/payroll/attendanceCompletionRefresh";
import { approveManagerCorrection, previewWork, workEmployees } from "@/lib/payroll/attendanceWorkbench";
import { sequenceProblems, workDayRecords, workDate, type WorkDraft } from "@/lib/payroll/attendanceWorkbenchModel";
import { resolutionDigest } from "@/lib/payroll/attendanceResolution";
import { absenceBlock, attendanceConflict, checkManagerAccess, checkOpenDays } from "./biometricPolicy";
import { buildRequest, command, CorrectionError, dayView, safePunch, selection, type Selection, type Command } from "./biometricModel";

async function loadDay(tx: DbClient, target: Selection) {
  const now = new Date().toISOString();
  const [employee] = await workEmployees(target.periodId, tx, undefined, now, target.employeeId);
  const day = employee?.days.find(d => d.day === target.day);
  if (!day || target.day >= workDate(now) || day.schedule?.checkOutTime &&
    day.schedule.checkInTime && day.schedule.checkOutTime <= day.schedule.checkInTime &&
    Date.parse(now) < Date.parse(day.day+"T"+day.schedule.checkOutTime+"+08:00")+86400000)
    throw new CorrectionError("Choose a completed workday for this employee.");
  return { employee, day };
}

function requests(tx: DbClient, target: Selection) {
  return tx.select({planId:workPlans.id, automatic:sql<boolean>`coalesce(${workPlans.sourceResult}->>'automatic' = 'true',false)`,state:workPlans.state, id:workBatches.id, actor:workBatches.actor, draft:workPlans.draft})
    .from(workPlans).innerJoin(workBatches,eq(workBatches.id,workPlans.batchId))
    .where(and(eq(workPlans.periodId,target.periodId),eq(workPlans.employeeId,target.employeeId),
      like(workBatches.actor,"manager:%"),sql`${workPlans.draft}->'days'->>0 = ${target.day}`))
    .orderBy(desc(workPlans.createdAt));
}
function status(state?: string) {
  if (!state) return null;
  return state === "Resolved" ? "Approved" : state === "Archived draft" || state === "Rejected" ? "Rejected" : "Pending approval";
}

export async function readCorrection(accountId: string, raw: Selection, database = db, absence = false) {
  const target = selection.parse(raw);
  return database.transaction(async tx => {
    await checkManagerAccess(tx,accountId,target.employeeId);
    const {employee,day} = await loadDay(tx,target);
    const [latest] = await requests(tx,target).limit(1);
    let locked = false;
    try { await checkOpenDays(tx,employee.id,[day.day,...day.records.map(r=>workDate(r.at))]); }
    catch { locked = true; }
    const absenceReason = absence && !locked ? await absenceBlock(tx,employee.id,day) : null;
    let refreshPending = false;
    if (latest?.automatic && latest.actor==="manager:"+accountId && !locked) {
      const receipt = await attendanceBatchCompletion(target.periodId,latest.id,[latest.planId],tx);
      refreshPending = receipt.attendance==="pending";
    }
    return {refreshPending,automatic:latest?.automatic===true,employee:dayView(employee,day),status:status(latest?.state),locked,absenceReason,
      lastWasAbsence:(latest?.draft as WorkDraft | undefined)?.changes[0]?.kind==="NoAttendance"};
  },{isolationLevel:"repeatable read", accessMode:"read only"});
}

async function review(tx: DbClient, input: Command) {
  const {employee,day} = await loadDay(tx,input);
  const draft = buildRequest(employee,day,input);
  const absence = draft.changes[0].kind === "NoAttendance";
  const conflict = await (absence ? absenceBlock : attendanceConflict)(tx,employee.id,day);
  if (conflict) throw new CorrectionError(conflict);
  const result = previewWork(employee,draft);
  if (result.errors.length) throw new CorrectionError("Check the selected changes and actual punch times before submitting.");
  const dates = [...day.records,...result.records].map(r=>workDate(r.at));
  await checkOpenDays(tx,employee.id,[day.day,...dates]);
  const punches = workDayRecords(result.records,day.day,day.schedule);
  const check = sequenceProblems(punches,day.schedule);
  const issues:string[] = [];
  if (!absence) {
    // A missing shift limits corrections to the selected Manila date (buildRequest).
    // Punches are evidence of attendance, never inferred schedule boundaries.
    if (!day.schedule?.checkInTime || !day.schedule.checkOutTime)
      check.warnings.push("No complete schedule for "+day.day+". You can save this day's punches. Review the schedule before relying on calculated hours.");
    if (day.attendance?.lateConflict || day.decision?.lateConflict)
      issues.push("New attendance evidence conflicts with the saved record. Ask Payroll Admin to review the upload.");
    issues.push(...check.errors);
    if (!check.errors.length && !check.pairs.length)
      issues.push("Add the actual IN and OUT times. Excluding all punches cannot mark a day absent.");
    // Retain excluded and voided captures in history, but validate the same
    // effective punches that sequenceProblems uses for the proposed DTR.
    if (punches.some(r=>r.status==="VALID" && !r.excluded && r.sourcePunch && !r.sourcePunch.reviewResolved &&
      r.sourcePunch.reviewFlags.some(flag=>!["CONSECUTIVE_IN","CONSECUTIVE_OUT","NO_EARLIER_IN","NO_FOLLOWING_OUT","CLOSE_PUNCHES_ACROSS_PHONES"].includes(flag))))
      issues.push("An included punch has an unresolved device or identity warning. Ask Payroll Admin to check the source.");
  }
  return {draft,records:result.records.map(safePunch),warnings:check.warnings,issues};
}

export async function previewCorrection(accountId: string, raw: Command, database = db) {
  const input = command.parse(raw);
  return database.transaction(async tx => {
    await checkManagerAccess(tx,accountId,input.employeeId);
    const {records,warnings,issues} = await review(tx,input);
    return {records,warnings,issues};
  },{isolationLevel:"repeatable read",accessMode:"read only"});
}

export async function submitCorrection(accountId: string, raw: Command, database = db) {
  const input = command.parse(raw);
  const actor = "manager:"+accountId;
  const planId = await database.transaction(async tx => {
    await lockAttendancePayrollInput(tx);
    await checkManagerAccess(tx,accountId,input.employeeId,true);
    const [prior] = await requests(tx,input).limit(1);
    if (prior?.id === input.requestId && prior.actor === actor) {
      const original = prior.draft as WorkDraft;
      const previous = command.parse({...input, version:original.version, changes:original.changes.map(({id,kind,at,type,eventId,rawLogId,reason})=>({id,kind,at,type,eventId,rawLogId,reason}))});
      if (resolutionDigest(JSON.stringify(previous)) !== resolutionDigest(JSON.stringify(input)))
        throw new CorrectionError("This request already has a different submission. Reopen the day.");
      if (!prior.automatic || prior.state !== "Resolved") throw new CorrectionError("Reopen this day to view the previous decision.");
      return prior.planId;
    }
    if (status(prior?.state) === "Pending approval") throw new CorrectionError("A request is already pending for this day. Reopen the day to check its status.");
    if (process.env.ATTENDANCE_WORKBENCH_APPROVALS_ENABLED === "false")
      throw new CorrectionError("Attendance approvals are paused. No changes were saved.");
    const {draft,issues} = await review(tx,input);
    if (issues.length) throw new CorrectionError("Changes not saved. "+issues.join(". "));
    await tx.insert(workBatches).values({id:input.requestId,periodId:input.periodId,actor});
    const [plan] = await tx.insert(workPlans).values({batchId:input.requestId,periodId:input.periodId,employeeId:input.employeeId,
      ownerId:actor, draft, evidenceVersion:draft.version,state:"Ready for approval"}).returning({id:workPlans.id});
    await tx.insert(workHistory).values({planId:plan.id,actor,action:draft.changes[0].kind==="NoAttendance"?"Manager confirmed absence":"Manager saved DTR correction",details:{draft}});
    await approveManagerCorrection(tx,accountId,input.periodId,input.requestId,plan.id);
    return plan.id;
  });
  return refreshApproved(actor,input.periodId,input.requestId,planId,database);
}

// Retry only the latest automatic decision for the selected day. Never accept
// arbitrary plan IDs from a manager or repeat the attendance decision.
export async function retryCorrectionRefresh(accountId:string,raw:Selection,database=db) {
  const target = selection.parse(raw);
  const actor = "manager:"+accountId;
  const latest = await database.transaction(async tx=>{
    await checkManagerAccess(tx,accountId,target.employeeId,true);
    const [row] = await requests(tx,target).limit(1);
    if (!row?.automatic || row.state !== "Resolved" || row.actor !== actor)
      throw new CorrectionError("Reopen this day to check the latest correction.");
    return row;
  });
  return refreshApproved(actor,target.periodId,latest.id,latest.planId,database);
}

async function refreshApproved(actor:string,periodId:string,batchId:string,planId:string,database:typeof db) {
  try {
    const planIds=[planId];
    const saved=await attendanceBatchCompletion(periodId,batchId,planIds,database);
    for (const affected of saved.pendingPeriodIds)
      await refreshAttendanceDecisionDtr({actor,periodId:affected,batchId,planIds},database);
    const final=saved.pendingPeriodIds.length ? await attendanceBatchCompletion(periodId,batchId,planIds,database) : saved;
    return {updated:final.attendance==="updated"};
  } catch {
    // The decision has already committed. Preserve the receipt for a safe retry.
    return {updated:false};
  }
}
