import { coversEmployee } from "./dailyBranches";
import { freezesAttendanceInput } from "./attendanceDayInput";
import { loadEffectiveAttendanceInputSet, attendanceInputForDay } from "./effectiveAttendanceInputs";
import { deliverySummary, affectedWorkDates } from "./attendanceStage6Model";
import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, desc, gte, lte, isNull, inArray, sql } from "drizzle-orm";
import { db, type DbClient } from "@/db";
import { employees, employeesGeneralInfo, employeesTimekeeping, employeeShiftAssignments, employeeWeeklyShiftPatterns, employeeWeeklyShiftPatternDays, employeesLeaveRecords, employeeLeaveRecordDays, payrollPeriods, payrollRuns, attendanceRawLogs, attendanceImportBatches, employeeAttendanceDayStatusOverrides } from "@/db/schema";
import { attendanceSourceMappings as mappings, attendanceSourceEvents as events, attendanceSourceProjections as projections, attendanceSourceIdentities as identities } from "@/db/attendanceSourceSchema";
import { workBatches, workPlans, workTreatments, workHistory, adjustmentCases, workRawLogs, workExclusions, workSourceExclusions } from "@/db/attendanceWorkbenchSchema";
import { resolutionDigest, loadAttendanceReadiness, invalidateResolutionPeriod } from "./attendanceResolution";
import { resolveEmployeeScheduleForDate, isResolvedScheduleRestDay, scheduleVersionRecord } from "./scheduleResolver";
import { manilaWallTime, sourceDayOffset, type SourcePunch } from "./attendanceSourceClient";
import { type WorkBoard, type WorkDraft, type WorkRecord, type WorkEmployee, type WorkDay, simulateWork, sequenceProblems, suggestionsForDay, dayStatus, workDate, draftVersion, draftRecords, workDayRecords, changeInputErrors, canCorrectRecord, dayNeedsReview } from "./attendanceWorkbenchModel";
import { lockAttendancePayrollInput } from "./attendanceSourceGuard";
import { PayrollValidationError } from "./validation";
import { attendanceSchedulerActorAuthorized } from "./attendanceSourceActor";
import { summarizeEmployeeDay } from "./attendance";
import { adminDecision, applyAdminDecisions, attendanceEvidence, decisionIncomingRecords } from "./attendanceAdminDecision";
import { loadWorkProgress } from "./attendanceWorkProgress";
import { persistAdminDecision } from "./attendanceAdminDecisionStore";
import { readAttendanceSourceReceipt, rejectAttendanceSourceMutation } from "./attendanceSourceReadOnly";

export const workbenchEnabled=()=>process.env.ATTENDANCE_WORKBENCH_ENABLED==="true";
function fail(message:string):never {throw new PayrollValidationError(message);}
function enabled(){if(!workbenchEnabled())fail("The new attendance workflow is not activated.");}
const idPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const activeStates=["Approved","Applying","Sync pending","Failed"];
export { draftVersion, workDayRecords } from "./attendanceWorkbenchModel";
export async function workEmployees(periodId:string,database:DbClient=db,incoming?:SourcePunch[],now=new Date().toISOString(),employeeId?:string):Promise<WorkEmployee[]> {
 const [period]=await database.select().from(payrollPeriods).where(eq(payrollPeriods.id,periodId));if(!period)fail("Payroll period not found.");
 const [roster,links,identity,source,raw,timekeeping,assignments,patterns,patternDays,leaves,leaveDays,treatments,excluded,manualLinks,sourceExcluded,periodRuns,keptSnapshots,attendanceInputs,dayStatusOverrides]=await Promise.all([
  database.select({person:employees,info:employeesGeneralInfo}).from(employees).leftJoin(employeesGeneralInfo,eq(employeesGeneralInfo.employeeId,employees.id)).where(and(isNull(employees.deletedAt),eq(employees.employeeType,"EMP"),employeeId?eq(employees.id,employeeId):undefined)),
  database.select().from(mappings),database.select().from(identities),incoming?Promise.resolve(incoming):database.select({payload:events.payload}).from(projections).innerJoin(events,eq(events.eventId,projections.eventId)).where(eq(projections.payrollPeriodId,periodId)).then(r=>r.map(x=>x.payload as SourcePunch)),
  database.select({log:attendanceRawLogs,format:attendanceImportBatches.sourceFormat}).from(attendanceRawLogs).innerJoin(attendanceImportBatches,eq(attendanceImportBatches.id,attendanceRawLogs.batchId)).where(eq(attendanceImportBatches.payrollPeriodId,periodId)),
  database.select().from(employeesTimekeeping),database.select().from(employeeShiftAssignments),database.select().from(employeeWeeklyShiftPatterns),database.select().from(employeeWeeklyShiftPatternDays),
  database.select().from(employeesLeaveRecords).where(and(eq(employeesLeaveRecords.leaveStatus,"Approved"),isNull(employeesLeaveRecords.deletedAt))),database.select().from(employeeLeaveRecordDays),database.select().from(workTreatments).where(and(eq(workTreatments.periodId,periodId),eq(workTreatments.active,true))),database.select().from(workExclusions).where(eq(workExclusions.active,true)),database.select().from(workRawLogs),database.select().from(workSourceExclusions).where(and(eq(workSourceExclusions.periodId,periodId),eq(workSourceExclusions.active,true))),
  database.select().from(payrollRuns).where(eq(payrollRuns.payrollPeriodId,periodId)).orderBy(desc(payrollRuns.createdAt)),
  database.select().from(workHistory).where(and(eq(workHistory.action,"Kept payroll attendance"),sql`${workHistory.details}->>'periodId'=${periodId}`)),
  loadEffectiveAttendanceInputSet(database,{payrollPeriodId:periodId,employeeIds:employeeId?[employeeId]:undefined,startDate:period.startDate,endDate:period.endDate,neighborDays:"all"}),
  database.select().from(employeeAttendanceDayStatusOverrides).where(and(eq(employeeAttendanceDayStatusOverrides.payrollPeriodId,periodId),employeeId?eq(employeeAttendanceDayStatusOverrides.employeeId,employeeId):undefined)),
 ]);

 return roster.filter(({info})=>!info?.dateHired||info.dateHired<=period.endDate).filter(({info})=>!info?.separationDate||info.separationDate>=period.startDate).filter(({info})=>!info||!["Resigned","Terminated","Finished Conctract"].includes(info.employmentStatus??"")||!!info.separationDate).map(({person,info})=>{
  const frozenRun=periodRuns.find(r=>freezesAttendanceInput(r.status,r.inputSnapshot?.payrollGroup)&&coversEmployee(r.inputSnapshot,person.id));
  const employeeLinks=links.filter(m=>m.employeeId===person.id&&!identity.some(i=>i.sourceEmployeeId===m.sourceEmployeeId&&i.classification==="TestOnly")),sourceIds=employeeLinks.map(m=>m.sourceEmployeeId);
  let records:WorkRecord[]=source.filter(p=>sourceIds.includes(p.employeeId)).map(p=>({id:p.eventId,source:"API",employeeId:person.id,type:p.type,at:p.capturedAt,status:p.status,clockFlag:p.clockFlag,clockVerified:p.clockVerified,originalType:p.originalType??p.type,originalAt:p.originalCapturedAt??p.capturedAt,sourceEmployeeId:p.employeeId,sourcePunch:p,excluded:sourceExcluded.some(x=>x.eventId===p.eventId&&x.version===resolutionDigest(p))}));
  for(const {log,format} of raw.filter(r=>r.log.employeeId===person.id)) {
   if(log.rawText?.includes('"ADMIN_DECISION"'))continue;
   const managed=manualLinks.find(x=>x.rawLogId===log.id);
   if(format==="API"&&!managed&&!log.rawText?.includes('"MANUAL_DTR"'))continue;
   records.push({id:`raw:${log.id}`,rawLogId:log.id,source:managed||format==="API"?"Manual":"File",employeeId:person.id,type:log.direction,at:new Date(`${log.logDate}T${log.logTime}+08:00`).toISOString(),status:"VALID",clockFlag:false,excluded:excluded.some(x=>x.rawLogId===log.id)});
  }
  const incomingRecords=records;
  // A computed payroll holds its imported input until the admin explicitly
  // adopts new evidence. Raw captures retain the exact source revision used.
  if(frozenRun){
   const held:WorkRecord[]=raw.filter(r=>r.log.employeeId===person.id&&r.format==="API").flatMap(({log})=>{
    let p:SourcePunch;try{p=JSON.parse(log.rawText??"{}");}catch{return [];}
    if(!p.eventId||!p.capturedAt||!p.employeeId)return [];
    return [{id:p.eventId,rawLogId:log.id,source:"API" as const,employeeId:person.id,type:log.direction,at:new Date(`${log.logDate}T${log.logTime}+08:00`).toISOString(),status:p.status,clockFlag:p.clockFlag,clockVerified:p.clockVerified,originalType:p.originalType??p.type,originalAt:p.originalCapturedAt??p.capturedAt,sourceEmployeeId:p.employeeId,sourcePunch:p,excluded:excluded.some(x=>x.rawLogId===log.id)||sourceExcluded.some(x=>x.eventId===p.eventId)}];
   });
   records=[...held,...records.filter(r=>r.source!=="API")];
  }
  const snapshots=[...new Map(treatments.filter(t=>t.employeeId===person.id).sort((a,b)=>a.createdAt.getTime()-b.createdAt.getTime()).flatMap(t=>{const d=adminDecision(t.payload);return d?[[t.planId,d] as const]:[];})).values()];
  records=applyAdminDecisions(records,snapshots);
  const days:WorkDay[]=[];
  for(let day=period.startDate;day<=period.endDate;day=sourceDayOffset(day,1)) {
   if(info?.dateHired&&day<info.dateHired||info?.separationDate&&day>info.separationDate)continue;
   const resolved=resolveEmployeeScheduleForDate({attendanceDate:day,assignments:assignments.filter(a=>a.employeeId===person.id),weeklyPatterns:patterns.filter(p=>p.employeeId===person.id).map(p=>({...p,days:patternDays.filter(d=>d.patternId===p.id)})),legacyTimekeeping:timekeeping.find(t=>t.employeeId===person.id)??null});
   const schedule=resolved.configured?resolved.shiftWindow:null;
   const dayLeaves=leaves.filter(l=>l.employeeId===person.id&&l.leaveStartDate&&l.leaveStartDate<=day&&l.leaveEndDate&&l.leaveEndDate>=day);
   const leave=dayLeaves.reduce((n,l)=>{const detail=leaveDays.find(d=>d.leaveRecordId===l.id&&d.leaveDate===day);return n+(detail?Number(detail.quantity):0)*(schedule?.hoursPerDay??0)*60;},0);
   const own=workDayRecords(records,day,schedule),context=own,attendance=attendanceInputForDay(attendanceInputs,person.id,day);
   const configuration={schedule,source:resolved.source,assignment:scheduleVersionRecord(resolved.overrideAssignment),pattern:scheduleVersionRecord(resolved.weeklyPatternDay),employment:info?{hired:info.dateHired,separated:info.separationDate,status:info.employmentStatus}:null};
   const leaveEvidence=dayLeaves.map(l=>({record:l,detail:leaveDays.filter(d=>d.leaveRecordId===l.id&&d.leaveDate===day)}));
   const version=resolutionDigest([configuration,leaveEvidence,employeeLinks,identity.filter(i=>sourceIds.includes(i.sourceEmployeeId)),context,attendance]);
   const treatment=treatments.find(t=>t.employeeId===person.id&&t.day===day&&(adminDecision(t.payload)||t.version===version));
   // Findings follow the same effective inputs as provisional payroll. Retained
   // originals remain in records/history for review and never become extra pairs.
   const effectiveRecords:WorkRecord[]=attendance.punches.filter(p=>p.included).map(p=>{const original=own.find(r=>r.id===p.id);return {...original,id:p.id,source:original?.source??"Manual",employeeId:person.id,type:p.type,at:p.at,status:"VALID",excluded:false,clockFlag:original?.clockFlag??false};});
   const status=dayStatus({day,schedule,rest:isResolvedScheduleRestDay(resolved),leave,records:effectiveRecords,now});
   const issues=[...attendance.issues];
   if(status==="Schedule missing"&&attendance.punches.some(p=>p.included||p.evidenceState==="pending"))issues.push("Schedule missing; uncalculable time contributes no attendance-based work");
   if(!sourceIds.length&&own.some(r=>r.source==="API"))issues.push("Verify an attendance employee mapping");
   if(!treatment&&!attendanceInputs.correctedDays.includes(`${person.id}|${day}`)){
    if(effectiveRecords.some(r=>r.source==="API")&&effectiveRecords.some(r=>r.source==="File"))issues.push("Choose between overlapping API and file punches");
    if(effectiveRecords.some(r=>r.source==="API")&&effectiveRecords.some(r=>r.source==="Manual"))issues.push("Compare original and manual evidence; prevent duplicate time");
   }
   if(dayLeaves.some(l=>!leaveDays.some(d=>d.leaveRecordId===l.id&&d.leaveDate===day)))issues.push("Review missing leave day details in Leave");
   if(dayStatusOverrides.some(row=>row.employeeId===person.id&&row.attendanceDate===day&&row.status==="Hold"))issues.push("Attendance time is on hold by administrator decision; review held-time decisions");
   const decision=adminDecision(treatment?.payload),incomingForDecision=decision?decisionIncomingRecords(incomingRecords,decision):frozenRun?workDayRecords(incomingRecords,day,schedule):[];
   const incomingDigest=resolutionDigest(attendanceEvidence(incomingForDecision));
   const keptSnapshot=keptSnapshots.some(h=>{const d=h.details as Record<string,unknown>;return d.employeeId===person.id&&d.day===day&&d.payrollRunId===frozenRun?.id&&d.incomingDigest===incomingDigest;});
   const lateConflict=!!attendance.lateConflict||(decision?incomingDigest!==decision.keptIncomingDigest&&incomingDigest!==resolutionDigest(attendanceEvidence(decision.sourceRecords))&&incomingDigest!==resolutionDigest(attendanceEvidence(decision.records)):!!frozenRun&&!keptSnapshot&&incomingDigest!==resolutionDigest(attendanceEvidence(own)));
   if(lateConflict)issues.push(decision?"Late upload differs — approved attendance retained":"Incoming attendance differs — payroll input retained");
   const decisionView:WorkDay["decision"]=decision?{planId:treatment!.planId,revision:treatment!.version,approvedAt:decision.approvedAt,reason:decision.reason,lateConflict,incomingDigest,incomingRecords:incomingForDecision}:frozenRun?{payrollRunId:frozenRun.id,approvedAt:(frozenRun.computedAt??frozenRun.createdAt).toISOString(),reason:"Attendance input retained from the payroll computation",lateConflict,incomingDigest,incomingRecords:incomingForDecision}:undefined;
   days.push({attendance,day,schedule,rest:isResolvedScheduleRestDay(resolved),leave,leaveEvidence,configuration,records:own,status:!["Future","In progress / awaiting upload","Rest day","Approved leave"].includes(status)&&!effectiveRecords.length&&!leave?"No work recorded":status,issues:[...new Set(issues)],findings:[...new Set(issues)].map(message=>({code:message.startsWith("Late upload")||message.startsWith("Incoming attendance")?"LATE_CONFLICT":"ATTENDANCE_WARNING",severity:"warning" as const,employeeId:person.id,day,message})),suggestions:treatment||!own.length?[]:suggestionsForDay(day,own,schedule),version,resolved:!!treatment&&issues.length===0,...(decisionView?{decision:decisionView}:{})});
  }
  return {id:person.id,no:person.employeeNo,name:[person.firstName,person.middleName,person.lastName].filter(Boolean).join(" "),sourceIds,mappingEvidence:employeeLinks,hired:info?.dateHired??null,separated:info?.separationDate??null,days,contextRecords:records};
 }).sort((a,b)=>a.no.localeCompare(b.no));
}
export function previewWork(employee:WorkEmployee,draft:WorkDraft,sharedRecords?:WorkRecord[],sharedChanges?:WorkDraft["changes"]) {
 const context=sharedRecords??draftRecords(employee,draft);
 const simulated=simulateWork(context,(sharedChanges??draft.changes).filter(c=>!c.employeeId||c.employeeId===employee.id||c.targetEmployeeId===employee.id),employee.id),errors=[...simulated.errors],warnings:string[]=[];
 if(Object.entries(draft.incomingVersions??{}).some(([day,version])=>employee.days.find(d=>d.day===day)?.decision?.incomingDigest!==version))errors.push("Incoming evidence changed. Review incoming attendance again.");
 for(const c of draft.changes) {
  if(!["Direction","Time","Employee","Void","Restore","Manual","ConfirmSequence","NoAttendance","Exclude","Retain","UndoCapture","ReopenDay"].includes(c.kind))errors.push("Unknown correction type");
  if(c.eventId||c.rawLogId!==undefined){const selected=context.find(r=>c.eventId?r.id===c.eventId:r.rawLogId===c.rawLogId);if(!selected||selected.employeeId!==employee.id)errors.push("A selected capture belongs to another employee. Review it in that employee's plan.");if(selected&&!canCorrectRecord(selected,c.kind))errors.push("This entry requires an explicit source selection and verified replacement.");}
  if(!draft.days.includes(c.day)||!employee.days.some(d=>d.day===c.day))errors.push("A change falls outside the reviewed workdays");
  errors.push(...changeInputErrors(draft,c));
  if(c.kind==="Employee")warnings.push("Employee reassignment also affects the receiving employee; both must be included in batch review");
 }
 for(const day of draft.days) {
  const original=employee.days.find(d=>d.day===day);if(!original){errors.push("Workday is outside employee eligibility");continue;}
  const list=workDayRecords(simulated.records,day,original.schedule),check=sequenceProblems(list,original.schedule);
  if(draft.changes.some(c=>c.day===day&&c.kind==="ConfirmSequence")){if(!list.some(r=>r.status==="VALID"&&!r.excluded))errors.push("There is no sequence to confirm. Add verified times or explicitly confirm no attendance.");if(list.some(r=>r.status==="VALID"&&!r.excluded&&r.clockFlag&&!r.clockVerified))errors.push("Verify the actual capture time before confirming this device-clock warning.");if(list.some(r=>r.sourcePunch&&!r.sourcePunch.reviewResolved&&r.sourcePunch.reviewFlags.some(flag=>!["CONSECUTIVE_IN","CONSECUTIVE_OUT","NO_EARLIER_IN","NO_FOLLOWING_OUT","CLOSE_PUNCHES_ACROSS_PHONES"].includes(flag))))errors.push("Investigate the additional source or identity warning before confirming this sequence.");}
  if(draft.changes.some(c=>c.day===day&&["Manual","ConfirmSequence","NoAttendance"].includes(c.kind))) {
   if(!original.schedule?.checkInTime||!original.schedule.checkOutTime)warnings.push(`${day}: schedule missing; approval records attendance facts. Uncalculable time contributes no attendance-based work.`);
   if(draft.changes.some(c=>c.day===day&&c.kind==="NoAttendance")&&list.some(r=>r.status==="VALID"&&!r.excluded))errors.push("No-attendance confirmation requires no effective punches");
  }
  warnings.push(...check.warnings,...check.errors.map(e=>`Remaining: ${e}`));
 }
 return {...simulated,errors:[...new Set(errors)],warnings:[...new Set(warnings)],findings:[...errors.map(message=>({code:"INVALID_CORRECTION",severity:"error" as const,employeeId:employee.id,days:draft.days,message})),...warnings.map(message=>({code:"ATTENDANCE_WARNING",severity:"warning" as const,employeeId:employee.id,days:draft.days,message}))]};
}
export async function loadWorkBoard(periodId:string,database:DbClient=db):Promise<WorkBoard> {
 enabled();const [period]=await database.select().from(payrollPeriods).where(eq(payrollPeriods.id,periodId));if(!period)fail("Select a payroll period.");
 const [people,progress,readiness]=await Promise.all([workEmployees(periodId,database),loadWorkProgress(periodId,database),loadAttendanceReadiness(periodId,database,0,false)]);
 const {plans}=progress;
 for(const plan of plans.filter(p=>p.state==="Rejected")){const draft=plan.draft as WorkDraft,person=people.find(p=>p.id===draft.employeeId);if(person&&draft.version===draftVersion(person,draft.days))for(const day of person.days.filter(d=>draft.days.includes(d.day)))day.suggestions=[];}
 return {period:{id:period.id,code:period.code,startDate:period.startDate,endDate:period.endDate,posted:!readiness.periodOpen},employees:people,...progress,statuses:{sync:readiness.needsSync?"Sync required":"Up to date",review:people.some(e=>e.days.some(dayNeedsReview))?"Needs review":"Ready",delivery:deliverySummary(plans),dtr:readiness.summariesOutdated?"Refresh needed":"Up to date",payroll:readiness.periodOpen?"Open payroll":progress.adjustments.some(a=>a.state==="Open")?"Posted / closed · open adjustment review":"Posted / closed · no open adjustment"},enabled:true};
}
async function history(database:DbClient,actor:string,planId:string|null,action:string,details:unknown){await database.insert(workHistory).values({actor,planId,action,details});}
export async function saveWorkDraft(database:DbClient,actor:string,periodId:string,drafts:WorkDraft[],existing?:{id:string;revision:number},requestId?:string) {
 enabled();if(!idPattern.test(periodId)||!Array.isArray(drafts)||!drafts.length||drafts.length>20||drafts.reduce((n,d)=>n+d.changes.length,0)>200||new Set(drafts.map(d=>d.employeeId)).size!==drafts.length)fail("Select 1–20 distinct employee plans and no more than 200 changes. Divide larger selections explicitly.");
 await lockAttendancePayrollInput(database);
 if(requestId&&!idPattern.test(requestId))fail("Invalid draft request ID.");
 if(requestId&&!existing){
  const [replay]=await database.select().from(workBatches).where(eq(workBatches.id,requestId));
  if(replay){
   const [receipt]=await database.select().from(workHistory).where(and(eq(workHistory.action,"Draft request saved"),sql`${workHistory.details}->>'requestId'=${requestId}`));
   const details=receipt?.details as {digest?:string}|undefined;
   if(replay.actor!==actor||replay.periodId!==periodId||details?.digest!==resolutionDigest(drafts))fail("This draft request was already used for different changes. Reload its receipt before retrying.");
   return {id:replay.id,revision:replay.revision};
  }
 }
 const people=await workEmployees(periodId,database);
 const sharedRecords=Array.from(new Map(drafts.flatMap(d=>{const p=people.find(p=>p.id===d.employeeId);return p?draftRecords(p,d):[];}).map(r=>[r.id,r])).values());
 const sharedChanges=drafts.flatMap(d=>d.changes.map(c=>({...c,employeeId:d.employeeId})));
 const id=existing?.id??requestId??randomUUID();
 if(existing){const [batch]=await database.select().from(workBatches).where(eq(workBatches.id,id)).for("update");if(batch?.actor.startsWith("manager:"))fail("Manager submissions are immutable. Review or reject the original request.");if(!batch||batch.periodId!==periodId||batch.revision!==existing.revision||batch.state!=="Draft")fail("The saved batch changed. Reopen it before saving; your unsaved selections remain on screen.");await database.update(workBatches).set({revision:batch.revision+1,updatedAt:new Date()}).where(eq(workBatches.id,id));}
 else await database.insert(workBatches).values({id,periodId,actor});
 const old=await database.select().from(workPlans).where(eq(workPlans.batchId,id));
 for(const draft of drafts){
  const employee=people.find(p=>p.id===draft.employeeId);if(!employee)fail("An employee is no longer eligible for this period.");
  if(!draft.days.length||draft.days.some(d=>!employee.days.some(day=>day.day===d)))fail("Select eligible workdays.");
  if(draft.ownerId!==actor&&!await attendanceSchedulerActorAuthorized(database,draft.ownerId))fail("Assign an active administrator owner.");
  if(JSON.stringify(draft).length>100000)fail("Plan evidence is too long.");
  const previous=old.find(p=>p.employeeId===draft.employeeId),planId=previous?.id??randomUUID();
  const current=draftVersion(employee,draft.days),state=draft.version!==current?"Needs fresh review":draft.rejected?"Rejected":previewWork(employee,draft,sharedRecords,sharedChanges).errors.length||!draft.changes.length?"Needs evidence":"Ready for approval";
  const values={draft,state,evidenceVersion:draft.version,ownerId:draft.ownerId,updatedAt:new Date(),result:state==="Needs fresh review"?"Relevant attendance, mapping or schedule evidence changed. Review differences before approving.":null};
  if(previous&&!["Ready for approval","Needs evidence","Rejected","Needs fresh review","Removed from draft"].includes(previous.state))fail("This plan is already approved. Refresh the batch before saving.");
  if(previous)await database.update(workPlans).set(values).where(eq(workPlans.id,planId));else await database.insert(workPlans).values({...values,id:planId,batchId:id,periodId,employeeId:draft.employeeId});
  await history(database,actor,planId,"Draft saved",draft);
 }
 for(const removed of old.filter(p=>["Ready for approval","Needs evidence","Rejected","Needs fresh review"].includes(p.state)&&!drafts.some(d=>d.employeeId===p.employeeId)))await database.update(workPlans).set({state:"Removed from draft",updatedAt:new Date()}).where(eq(workPlans.id,removed.id));
 if(requestId&&!existing)await history(database,actor,null,"Draft request saved",{requestId,digest:resolutionDigest(drafts)});
 return {id,revision:(existing?.revision??0)+1};
}
export async function workSource(request:unknown,fetcher:typeof fetch=fetch):Promise<Record<string,unknown>> {
 const value=request as {operation?:string;id?:string}|null;
 if(value?.operation!=="plan-status"||!value.id)rejectAttendanceSourceMutation();
 return readAttendanceSourceReceipt("plan",value.id,fetcher);
}
export async function prepareWorkApproval(periodId:string,batchId:string,revision:number,database:DbClient=db,fetcher:typeof fetch=fetch,selectedPlanIds?:string[]) {
 void fetcher;
 const [batch]=await database.select().from(workBatches).where(eq(workBatches.id,batchId));
 // Only immutable, server-created manager requests have a separate approval path.
 if(!batch?.actor.startsWith("manager:"))enabled();
 if(!batch||batch.periodId!==periodId||batch.revision!==revision||batch.state!=="Draft")fail("Reopen the current saved batch.");
 const plans=(await database.select().from(workPlans).where(eq(workPlans.batchId,batchId))).filter(p=>selectedPlanIds?selectedPlanIds.includes(p.id):!["Removed from draft","Approved","Applying","Sync pending","Resolved"].includes(p.state));
 const employeeScope=batch.actor.startsWith("manager:") && plans.length===1 ? plans[0].employeeId : undefined;
 const people=await workEmployees(periodId,database,undefined,undefined,employeeScope);
 const sharedChanges=plans.flatMap(p=>(p.draft as WorkDraft).changes.map(c=>({...c,employeeId:p.employeeId})));
 const sharedRecords=Array.from(new Map(plans.flatMap(p=>{const e=people.find(e=>e.id===p.employeeId);return e?draftRecords(e,p.draft as WorkDraft):[];}).map(r=>[r.id,r])).values());
 if(!plans.length||plans.some(p=>p.state!=="Ready for approval"))fail("Every selected plan needs to be ready. No selected plans were skipped.");
 const prepared:{id:string;draft:WorkDraft;version:string;preview:ReturnType<typeof previewWork>;sourceRequest:Record<string,unknown>|null;impacts:string[];periodEvidence:{id:string;code:string;posted:boolean;days:WorkDay[];version:string}[]}[]=[];
 for(const plan of plans){const draft=plan.draft as WorkDraft,person=people.find(p=>p.id===plan.employeeId)!;
  if(!person||draft.version!==draftVersion(person,draft.days))fail("Relevant attendance, mapping or schedule evidence changed. Review the batch again.");
  const preview=previewWork(person,draft,sharedRecords,sharedChanges);if(preview.errors.length)fail(preview.errors.join(". "));
  const targets=draft.changes.filter(c=>c.kind==="Employee"||c.kind==="UndoCapture"&&c.targetEmployeeId&&c.targetEmployeeId!==person.id).map(c=>people.find(p=>p.id===c.targetEmployeeId));
  if(targets.some(t=>!t||t.sourceIds.length!==1||!plans.some(p=>p.employeeId===t.id)))fail("Employee reassignment requires a verified unique target identity and both employees in this batch.");
  const affectedDates=affectedWorkDates(draft,sharedRecords);
  if(batch.actor.startsWith("manager:")){
   for(const r of sharedRecords){
    const date=workDate(r.at);
    if(!affectedDates.includes(date))affectedDates.push(date);
   }
   affectedDates.sort();
  }
  const sourceRequest=null;
  preview.warnings.push("This approves a local payroll override. Original phone attendance is unchanged.");
  const allPeriods=(await database.select().from(payrollPeriods).where(and(lte(payrollPeriods.startDate,sourceDayOffset(affectedDates.at(-1)!,1)),gte(payrollPeriods.endDate,sourceDayOffset(affectedDates[0],-1))))).filter(p=>affectedDates.some(day=>day>=sourceDayOffset(p.startDate,-1)&&day<=sourceDayOffset(p.endDate,1)));
  for(const day of draft.changes.filter(c=>c.at).map(c=>c.at!.slice(0,10)))if(!allPeriods.some(p=>day>=p.startDate&&day<=p.endDate))fail(`Create the payroll period containing ${day} before approving a date change. Your draft is retained.`);
  const periodEvidence=[];
  for(const period of allPeriods){
   const scoped=(period.id===periodId?people:await workEmployees(period.id,database,undefined,undefined,employeeScope)).find(p=>p.id===person.id);
   if(!scoped){
    if(affectedDates.some(date=>date>=period.startDate&&date<=period.endDate))fail(`Employee is not eligible in affected period ${period.code}. Review employment dates before approval.`);
    continue; // Neighbor context alone does not extend employment eligibility.
   }
   for(const date of draft.changes.filter(c=>c.at).map(c=>c.at!.slice(0,10)))if(date>=period.startDate&&date<=period.endDate&&!scoped.days.some(d=>d.day===date))fail(`The corrected date ${date} is outside this employee's employment dates.`);
   const targetIds=new Set(sharedRecords.filter(r=>draft.days.some(day=>person.days.find(d=>d.day===day)?.records.some(p=>p.id===r.id))||draft.changes.some(c=>c.eventId===r.id||c.rawLogId!==undefined&&c.rawLogId===r.rawLogId)).map(r=>r.id));
   const days=scoped.days.filter(d=>affectedDates.includes(d.day)||d.records.some(r=>targetIds.has(r.id)));
   if(!days.length)continue;
   const runs=await database.select().from(payrollRuns).where(eq(payrollRuns.payrollPeriodId,period.id));
   const posted=period.status!=="Open"||runs.some(r=>r.status==="Posted"&&r.inputSnapshot?.payrollGroup!=="Monthly"&&coversEmployee(r.inputSnapshot,person.id));
   periodEvidence.push({id:period.id,code:period.code,posted,days,version:resolutionDigest([scoped.mappingEvidence,days])});
   if(posted)preview.warnings.push(`${period.code}: posted payroll remains unchanged; a linked adjustment case is required.`);
   if(period.id!==periodId){
    const simulated=simulateWork(scoped.contextRecords??scoped.days.flatMap(d=>d.records),sharedChanges,scoped.id);
    for(const day of days){const check=sequenceProblems(workDayRecords(simulated.records,day.day,day.schedule),day.schedule);preview.warnings.push(...[...check.errors,...check.warnings].map(w=>`${period.code} / ${day.day}: ${w}`));}
   }
  }
  const impacts=periodEvidence.map(p=>p.id);prepared.push({id:plan.id,draft,version:draft.version,preview,sourceRequest,impacts,periodEvidence});
 }
 const captureOwners=new Map<string,string>();
 for(const plan of prepared)for(const change of plan.draft.changes.filter(c=>c.eventId)){
  const owner=captureOwners.get(change.eventId!);if(owner&&owner!==plan.draft.employeeId)fail("Two employee plans change the same capture. Resolve the conflict before approving the batch.");
  captureOwners.set(change.eventId!,plan.draft.employeeId);
 }
 return {batchId,revision,prepared,digest:resolutionDigest([batchId,revision,prepared])};
}
export async function approveWorkBatch(actor:string,periodId:string,batchId:string,revision:number,acknowledgedDigest:string,database:typeof db=db,fetcher:typeof fetch=fetch,selectedPlanIds?:string[]) {
 if(process.env.ATTENDANCE_WORKBENCH_APPROVALS_ENABLED==="false")fail("New attendance approvals are paused. Existing delivery progress and history remain available; retry unfinished deliveries before changing release versions.");
 const prepared=await prepareWorkApproval(periodId,batchId,revision,database,fetcher,selectedPlanIds);if(acknowledgedDigest!==prepared.digest)fail("The final preview changed. Review all selected plans and acknowledge it again.");
 await database.transaction(async tx=>{
   await lockAttendancePayrollInput(tx);
   await applyPreparedApproval(tx, actor, periodId, prepared, false);
 });
 return batchId;
}

// Requires the attendance input lock. Manager submissions prepare and apply
// inside the same transaction so an unsuccessful save never enters the queue.
export async function approveManagerCorrection(tx: DbClient, accountId:string, periodId:string, batchId:string, planId:string) {
 const prepared = await prepareWorkApproval(periodId,batchId,1,tx,fetch,[planId]);
 await applyPreparedApproval(tx,"manager:"+accountId,periodId,prepared,true);
}

async function applyPreparedApproval(tx:DbClient,actor:string,periodId:string,prepared:Awaited<ReturnType<typeof prepareWorkApproval>>,automatic:boolean) {
 if(process.env.ATTENDANCE_WORKBENCH_APPROVALS_ENABLED==="false") fail("Attendance approvals are paused.");
 const {batchId,revision}=prepared;
 const [batch]=await tx.select().from(workBatches).where(eq(workBatches.id,batchId)).for("update");
 if(automatic && (!actor.startsWith("manager:") || batch?.actor!==actor || prepared.prepared.length!==1))fail("Manager account changed.");
 if(!batch||batch.state!=="Draft"||batch.revision!==revision)fail("Another administrator changed this batch.");
  const employeeScope=automatic ? prepared.prepared[0].draft.employeeId : undefined;
  const people=await workEmployees(periodId,tx,undefined,undefined,employeeScope);
  for(const plan of prepared.prepared){const person=people.find(p=>p.id===plan.draft.employeeId);if(!person||draftVersion(person,plan.draft.days)!==plan.version)fail("Attendance evidence changed during approval. Nothing was approved.");
   if(batch.actor.startsWith("manager:")){
    const {absenceBlock,checkManagerAccess,checkOpenDays}=await import("../manager/biometricPolicy");
    await checkManagerAccess(tx,batch.actor.slice(8),person.id,true);
    if(plan.draft.changes[0]?.kind==="NoAttendance"){
     const day=person.days.find(d=>d.day===plan.draft.days[0]);
     if(!day)fail("The requested workday is no longer available.");
     const reason=await absenceBlock(tx,person.id,day);
     if(reason)fail(reason);
    }
    await checkOpenDays(tx,person.id,[...plan.draft.days,...plan.periodEvidence.flatMap(p=>p.days.map(d=>d.day)),...plan.preview.records.map(r=>workDate(r.at))]);
   }
   const conflicting=await tx.select().from(workPlans).where(and(eq(workPlans.employeeId,person.id),inArray(workPlans.state,activeStates)));
   if(conflicting.some(p=>p.batchId!==batchId&&p.id!==plan.draft.replaces&&(p.draft as WorkDraft).days.some(d=>plan.draft.days.includes(d))))fail("Another unfinished plan affects this employee and date.");
   if(plan.draft.replaces){const [old]=await tx.select().from(workPlans).where(eq(workPlans.id,plan.draft.replaces)).for("update");if(!old||old.employeeId!==plan.draft.employeeId||old.periodId!==periodId||!["Needs fresh review","Failed"].includes(old.state)||old.leaseUntil&&old.leaseUntil>new Date())fail("The previous delivery changed. Reopen its progress before approving this replacement.");await tx.update(workPlans).set({state:"Superseded",result:`Continued in reviewed plan ${plan.id}; prior delivery evidence retained`,updatedAt:new Date()}).where(eq(workPlans.id,old.id));await history(tx,actor,old.id,"Continued after fresh review",{replacement:plan.id});}
   await tx.update(workPlans).set({state:"Resolved",sourceRequest:null,sourceResult:{state:"LocalOnly",approvedAt:new Date().toISOString(),automatic},result:automatic?"Automatically approved manager correction. Original captures preserved.":"Local payroll override approved. Phone attendance is unchanged.",impactedPeriodIds:plan.impacts,updatedAt:new Date()}).where(eq(workPlans.id,plan.id));
   for(const evidence of plan.periodEvidence){
    const scoped=(evidence.id===periodId?people:await workEmployees(evidence.id,tx,undefined,undefined,employeeScope)).find(p=>p.id===person.id);
    const days=scoped?.days.filter(d=>evidence.days.some(old=>old.day===d.day))??[];
    if(!scoped||resolutionDigest([scoped.mappingEvidence,days])!==evidence.version)fail("Evidence in an affected payroll period changed. Review the whole batch again.");
    const [period]=await tx.select().from(payrollPeriods).where(eq(payrollPeriods.id,evidence.id));const runs=await tx.select().from(payrollRuns).where(eq(payrollRuns.payrollPeriodId,evidence.id));
    const posted=period.status!=="Open"||runs.some(r=>r.status==="Posted"&&r.inputSnapshot?.payrollGroup!=="Monthly"&&coversEmployee(r.inputSnapshot,person.id));if(posted!==evidence.posted)fail("An affected payroll period changed status. Review the adjustment warning again.");
    if(batch.actor.startsWith("manager:")&&(posted||runs.some(r=>(r.status==="Approved"||r.status==="Posted")&&coversEmployee(r.inputSnapshot,person.id))))fail("An affected payroll is protected. No DTR changes were applied.");
    if(posted)await tx.insert(adjustmentCases).values({planId:plan.id,periodId:evidence.id,employeeId:person.id,beforeEvidence:{runs:runs.filter(r=>r.status==="Posted"),days,draft:plan.draft},afterEvidence:days.map(day=>({...day,records:workDayRecords(plan.preview.records,day.day,day.schedule)})),impact:impactSummary(scoped,{...plan.draft,days:days.map(day=>day.day)},plan.preview.records)});
    else {
     const sourceRecords=draftRecords(scoped,plan.draft).filter(r=>plan.preview.records.some(p=>p.id===r.id)||plan.draft.days.includes(workDate(r.at)));
     const reviewDates=[...new Set([...plan.draft.days,...plan.preview.records.map(r=>workDate(r.at))])].filter(day=>scoped.days.some(d=>d.day===day));
     const records=[...new Map(reviewDates.flatMap(day=>workDayRecords(plan.preview.records,day,scoped.days.find(d=>d.day===day)?.schedule??null)).filter(r=>r.employeeId===person.id).map(r=>[r.id,r])).values()];
     const affectedDays=[...new Set([...plan.draft.days,...sourceRecords.map(r=>workDate(r.at)),...records.map(r=>workDate(r.at))])].filter(day=>scoped.days.some(d=>d.day===day));
     // A day decision replaces whole civil dates. Carry forward punches from
     // other shifts on the overnight boundary, untouched by the manager.
     if(batch.actor.startsWith("manager:")){
      if(affectedDays.some(date=>!days.some(d=>d.day===date)))fail("Review all affected overnight dates before approving.");
      const ids=new Set([...records,...sourceRecords].map(r=>r.id));
      for(const r of scoped.contextRecords??[]){
       if(!ids.has(r.id)&&affectedDays.includes(workDate(r.at))){
        records.push(r);sourceRecords.push(r);ids.add(r.id);
       }
      }
     }
     if(affectedDays.length)await persistAdminDecision(tx,{periodId:evidence.id,planId:plan.id,actor,absenceDay:batch.actor.startsWith("manager:")&&plan.draft.changes[0]?.kind==="NoAttendance"?plan.draft.days[0]:undefined,employeeNo:person.no,draft:{...plan.draft,days:affectedDays},sourceRecords:[...new Map(sourceRecords.map(r=>[r.id,r])).values()],records,warnings:plan.preview.warnings});
     await invalidateResolutionPeriod(tx,evidence.id,actor,person.id);
    }
   }
   await history(tx,actor,plan.id,"Approved",{automatic,digest:prepared.digest,warnings:plan.preview.warnings});
  }
  const remaining=await tx.select().from(workPlans).where(eq(workPlans.batchId,batchId));
  await tx.update(workBatches).set({state:remaining.some(p=>["Needs evidence","Ready for approval","Rejected","Needs fresh review"].includes(p.state))?"Draft":"Approved",revision:revision+1,acknowledgedDigest:prepared.digest,updatedAt:new Date()}).where(eq(workBatches.id,batchId));
}

export function impactSummary(person:WorkEmployee,draft:WorkDraft,approvedRecords?:WorkRecord[]) {
 const proposed=approvedRecords??previewWork(person,draft).records;
 return draft.days.map(day=>{const d=person.days.find(d=>d.day===day)!;const calculate=(records:WorkRecord[])=>summarizeEmployeeDay(day,records.filter(r=>r.status==="VALID"&&!r.excluded).map((r,i)=>{const wall=manilaWallTime(r.at);return {employeeNo:person.no,employeeId:person.id,loggedAt:new Date(wall.timestamp.replace(" ","T")+"Z"),logDate:wall.date,logTime:wall.time,direction:r.type,sourceLine:i,rawText:"Attendance review evidence"};}),d.schedule??{checkInTime:null,checkOutTime:null},d.leave);return {day,before:calculate(d.records),proposed:calculate(workDayRecords(proposed,day,d.schedule))};});
}
