import { z } from "zod";
import { canCorrectRecord, draftVersion, localToInstant, workDate, type WorkEmployee, type WorkDay, type WorkRecord, type WorkChange, type WorkDraft } from "@/lib/payroll/attendanceWorkbenchModel";
import { sourceDayOffset } from "@/lib/payroll/attendanceSourceClient";

export const selection = z.object({ periodId: z.string().uuid(), employeeId: z.string().uuid(), day: z.string().regex(/^\d{4}-\d\d-\d\d$/) }).strict();
export type Selection = z.infer<typeof selection>;
const edit = z.object({
  id: z.string().uuid(), kind: z.enum(["Manual","Time","Direction","Exclude","Retain","NoAttendance"]),
  eventId: z.string().max(120).optional(), rawLogId: z.number().int().positive().optional(),
  type: z.enum(["IN","OUT"]).optional(), at: z.string().max(24).optional(),
  reason: z.string().trim().max(500)
}).strict();
export const command = selection.extend({
  requestId: z.string().uuid(), version: z.string().max(150), changes: z.array(edit).min(1).max(200)
});
export type Command = z.infer<typeof command>;
export class CorrectionError extends Error {}

export function safePunch(r: WorkRecord): WorkRecord {
  return { id:r.id, employeeId:r.employeeId, source:r.source, rawLogId:r.rawLogId, type:r.type, at:r.at,
    originalAt:r.originalAt, originalType:r.originalType, status:r.status, excluded:r.excluded, clockFlag:r.clockFlag };
}

// Keep the shared punch form's shape without serializing the Admin work board.
export function dayView(employee: WorkEmployee, d: WorkDay): WorkEmployee {
  return { id:employee.id, name:employee.name, no:employee.no, hired:null, separated:null, mappingEvidence:null, sourceIds:[],
    days:[{ day:d.day, version:d.version, rest:d.rest, records:d.records.map(safePunch),
      schedule:d.schedule && {checkInTime:d.schedule.checkInTime,checkOutTime:d.schedule.checkOutTime},
      leave:0, leaveEvidence:null, configuration:null, status:"", issues:[], suggestions:[], resolved:false }] };
}

export function managerKinds(r: WorkRecord): WorkChange["kind"][] {
  if (r.status !== "VALID" || (r.source !== "API" && r.rawLogId === undefined)) return [];
  const options: WorkChange["kind"][] = r.excluded ? ["Retain"] : ["Direction","Time","Exclude"];
  return options.filter(k => canCorrectRecord(r,k));
}

export function buildRequest(employee: WorkEmployee, day: WorkDay, input: Command, now = Date.now()): WorkDraft {
  if (employee.id !== input.employeeId || input.day !== day.day || input.version !== draftVersion(employee,[input.day]))
    throw new CorrectionError("Attendance or schedule changed. Reopen the day and review the latest punches.");
  if (input.changes.some(c => c.kind === "NoAttendance")) {
    const [c] = input.changes;
    if (input.changes.length !== 1 || c.eventId !== undefined || c.rawLogId !== undefined || c.at !== undefined || c.type !== undefined)
      throw new CorrectionError("Submit an absence separately from punch corrections.");
    return {employeeId:employee.id,days:[day.day],version:input.version,ownerId:"",needed:"",rejected:false,
      reason:"Manager confirmed absence",changes:[{...c,day:day.day,evidence:"",verified:false}]};
  }
  const ids = new Set<string>(), actions = new Set<string>();
  const {checkInTime:start,checkOutTime:end} = day.schedule ?? {};
  const changes = input.changes.map(c => {
    const invalid = () => new CorrectionError("Check the selected punch, direction and actual time for this workday.");
    if (ids.has(c.id)) throw invalid();
    ids.add(c.id);
    const manual = c.kind === "Manual";
    if ((manual || c.kind === "Time") !== !!c.at || (manual || c.kind === "Direction") !== !!c.type) throw invalid();
    if (manual) {
      if (c.eventId !== undefined || c.rawLogId !== undefined) throw invalid();
    } else {
      const record = day.records.find(r => r.source === "API" ? r.id === c.eventId && c.rawLogId === undefined :
        r.rawLogId !== undefined && r.rawLogId === c.rawLogId && c.eventId === undefined);
      if (!record || record.employeeId !== employee.id || !managerKinds(record).includes(c.kind) || actions.has(record.id+c.kind)) throw invalid();
      actions.add(record.id+c.kind);
    }
    if (c.at !== undefined) {
      const instant = localToInstant(c.at);
      if (!instant || Date.parse(instant)>now) throw invalid();
      const date = workDate(instant);
      if (date !== day.day && !(start && end && end <= start && date === sourceDayOffset(day.day,1)))
        throw new CorrectionError("Use the selected date or the following date for an overnight shift.");
    }
    return {...c, day:day.day, verified:false, evidence:""};
  });
  return {employeeId:employee.id, days:[day.day], changes, reason:"", ownerId:"", needed:"", rejected:false, version:input.version};
}
