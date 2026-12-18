"use client";

import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { useRef, useState } from "react";
import { loadBiometrics, previewBiometrics, retryBiometricsRefresh, submitBiometrics } from "@/app/actions/managerBiometrics";
import { PunchReview } from "@/app/(ntg)/payroll/provisional/punch-review";
import { QuickPunch } from "@/app/(ntg)/payroll/attendance-source/quick-punch";
import { ChangeRow } from "@/app/(ntg)/payroll/attendance-source/batch-review";
import { managerKinds, type Command, type Selection } from "@/lib/manager/biometricModel";
import { draftVersion, type WorkChange, type WorkDraft, type WorkRecord } from "@/lib/payroll/attendanceWorkbenchModel";
import { upsertPunchChange } from "@/lib/payroll/provisionalPunchEdits";
import { manilaWallTime } from "@/lib/payroll/attendanceSourceClient";
import { originalPunchDateTime } from "@/lib/payroll/attendanceResolutionModel";
import { formatWorkday } from "@/lib/payroll/dateDisplay";
import { generateUUID } from "@/lib/uuid";

type Loaded = Extract<Awaited<ReturnType<typeof loadBiometrics>>, {ok:true}>["data"];
type Preview = {input:Command; records:WorkRecord[]; warnings:string[]; issues:string[]};
const buttonBase = "min-h-11 rounded-lg border px-3 py-2 text-sm font-medium disabled:opacity-50 focus-visible:ring-2";
const button = buttonBase+" hover:bg-muted";
const primary = buttonBase+" bg-blue-700 text-white hover:bg-blue-800";

type Props = Selection & {onRefresh:()=>Promise<void>};
export function FixBiometrics(props:Props) {
  return <><DayRequest {...props}/><DayRequest {...props} absence/></>;
}

function DayRequest({onRefresh,absence=false,...target}:Props & {absence?:boolean}) {
  const title = absence ? "Mark as absent" : "Fix biometrics";
  const [isOpen,setOpen] = useState(false);
  const feedback = useRef<HTMLDivElement>(null);
  const [loaded,setLoaded] = useState<Loaded>();
  const [draft,setDraft] = useState<WorkDraft>();
  const [preview,setPreview] = useState<Preview>();
  const [updated,setUpdated] = useState(false);
  const [adding,setAdding] = useState(false);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const employee = loaded?.employee;
  const board = {employees:employee?[employee]:[]};
  const editable = !loaded?.locked && loaded?.status !== "Pending approval";
  function showFeedback() {
    requestAnimationFrame(()=>{feedback.current?.focus(); feedback.current?.scrollIntoView({block:"nearest"});});
  }
  async function run(action:()=>Promise<void>) {
    if (busy) return;
    setBusy(true); setError("");
    try { await action(); }
    catch { setError("Connection interrupted. Retry the same action or reopen this date to check its status."); }
    finally { setBusy(false); }
  }
  function open() {
    setUpdated(false); setLoaded(undefined); setPreview(undefined); setDraft(undefined); setAdding(false);
    setOpen(true);
    void run(async()=>{
      const result = await loadBiometrics(target,absence);
      if (!result.ok) return setError(result.error);
      setLoaded(result.data);
      if (absence && !result.data.locked && !result.data.absenceReason && result.data.status!=="Pending approval") {
        setPreview({records:[],warnings:[],issues:[],input:{...target,requestId:generateUUID(),
          version:draftVersion(result.data.employee,[target.day]),changes:[{kind:"NoAttendance",id:generateUUID(),reason:""}]}});
      }
      setDraft({employeeId:target.employeeId,days:[target.day],changes:[],reason:"",ownerId:"",needed:"",rejected:false,
        version:draftVersion(result.data.employee,[target.day])});
      if (result.data.status==="Approved") {
        try { await onRefresh(); } catch { setError("Approved. Reopen the day to refresh the attendance list."); }
      }
    });
  }
  function change(next:WorkDraft) {
    setDraft(next); setPreview(undefined); setError("");
  }
  function editChange(_:string,id:string,patch:Partial<WorkChange>) {
    if (draft) change({...draft,changes:draft.changes.map(c=>c.id===id?{...c,...patch}:c)});
  }
  function remove(ids:string[]) {
    if (draft) change({...draft,changes:draft.changes.filter(c=>!ids.includes(c.id))});
  }
  async function review(next:WorkDraft) {
    change(next); setAdding(false);
    const input:Command = {...target,requestId:generateUUID(),version:next.version,
      changes:next.changes.map(({id,kind,eventId,rawLogId,type,at,reason})=>({
        id,kind:kind as Command["changes"][number]["kind"],eventId,rawLogId,type,at,reason
      }))};
    await run(async()=>{
      const result = await previewBiometrics(input);
      showFeedback();
      if (!result.ok) return setError(result.error);
      setPreview({input,...result.data});
    });
  }
  async function showSaved(saved:Loaded, refreshed:boolean) {
    setLoaded({...saved,refreshPending:!refreshed});
    setUpdated(refreshed);
    try { await onRefresh(); }
    catch { setError("Saved. Reload the attendance list to see the latest changes."); }
  }
  function retryRefresh() {
    if (!loaded) return;
    void run(async()=>{
      const result = await retryBiometricsRefresh(target);
      if (!result.ok) return setError(result.error);
      await showSaved(loaded,result.data.updated);
    });
  }
  function submit() {
    if (!preview || !loaded) return;
    void run(async()=>{
      const result = await submitBiometrics(preview.input);
      if (!result.ok) {
        setError(result.error);
        showFeedback();
        return;
      }
      setPreview(undefined); setDraft(undefined);
      await showSaved({...loaded,status:"Approved",automatic:true,lastWasAbsence:absence},result.data.updated);
    });
  }
  return <Dialog open={isOpen} onOpenChange={next=>{if(next) open(); else if(!busy)setOpen(false);}}>
    <DialogTrigger asChild><button type="button" className={button}>{title}</button></DialogTrigger>
    <DialogContent aria-describedby={undefined} showCloseButton={false} onPointerDownOutside={event=>event.preventDefault()}
      className="block max-h-[90vh] w-[96vw] max-w-[96vw] overflow-y-auto text-foreground shadow-xl sm:max-w-4xl">
      <div className="flex items-start justify-between gap-2">
        <DialogTitle className="text-lg font-semibold">{title} · {formatWorkday(target.day)}<span className="block text-sm">{employee?.name}</span></DialogTitle>
        <button type="button" className={button} disabled={busy} onClick={()=>setOpen(false)}>{editable && (preview || draft?.changes.length)?"Cancel":"Close"}</button>
      </div>
      {loaded?.status && <p role="status" className="my-3 rounded-lg border p-3 font-semibold">{loaded.lastWasAbsence?"Absence":"Punch correction"} - {loaded.automatic?"Approved automatically":loaded.status}{loaded.status==="Pending approval"?" · Sent to Payroll Admin. Attendance is unchanged.":""}</p>}
      {updated && <p role="status" className="mt-2 font-medium text-green-700">DTR updated.</p>}
      {loaded?.refreshPending && <div role="status" className="mt-2 space-y-2">
        <p>Saved. The DTR refresh is pending. You can retry without saving again.</p>
        <button className={button} disabled={busy} onClick={retryRefresh}>Retry DTR refresh</button>
      </div>}
      {loaded?.locked && <p>Protected or unavailable date. Contact Payroll Admin.</p>}
      {absence && loaded?.absenceReason && loaded.status!=="Pending approval" && <p className="mt-3">{loaded.absenceReason}</p>}
      {absence && preview && employee && <section className="mt-4 space-y-3">
        <p>Scheduled shift: {employee.days[0].schedule?.checkInTime} to {employee.days[0].schedule?.checkOutTime} Philippine time
          {(employee.days[0].schedule?.checkOutTime??"") <= (employee.days[0].schedule?.checkInTime??"") && " (ends the next day)"}</p>
        <p>Confirm that {employee.name} did not work this shift. Check for missing uploads, leave and work outside the branch first.</p>
        <p>Confirming marks this workday absent immediately.</p>
        <button type="button" disabled={busy} className={primary} onClick={submit}>Confirm absence</button>
      </section>}
      {!absence && employee && draft && <div className="mt-3 space-y-3">
        {(!employee.days[0].schedule?.checkInTime || !employee.days[0].schedule.checkOutTime) &&
          <p className="rounded-md bg-blue-50 p-3 text-sm text-blue-950">
            Using the selected DTR date <strong>{formatWorkday(target.day)}</strong> for corrections.
            Enter the actual IN and OUT times for this date. The shift schedule stays unchanged.
          </p>}
        <PunchReview board={board} employee={employee} day={target.day} draft={draft} busy={busy||!editable}
          allowedKinds={managerKinds} onRemove={remove} editChange={editChange}
          onAdd={(kind,r)=>change(upsertPunchChange(draft,{id:generateUUID(),day:target.day,kind,
            ...(r.source==="API"?{eventId:r.id}:{rawLogId:r.rawLogId}),
            ...(kind==="Time"?{at:manilaWallTime(r.at).timestamp.replace(" ","T")} : {}),
            ...(kind==="Direction"?{type:r.type==="IN"?"OUT":"IN"}:{}),reason:"",evidence:"",verified:false}))} />
        {editable && <fieldset disabled={busy} className="min-w-0 space-y-3">
          {draft.changes.filter(c=>c.kind==="Manual").map(c=><ChangeRow key={c.id} board={board} employee={employee}
            draft={draft} change={c} editChange={editChange} remove={()=>remove([c.id])}/>)}
          {adding ? <><QuickPunch day={target.day} busy={busy} onEdit={()=>setPreview(undefined)}
            onReview={c=>review({...draft,changes:[...draft.changes,c]})}/>
            <button className={button} onClick={()=>setAdding(false)}>Cancel new punch</button></> :
            <div className="flex flex-wrap gap-2">
              <button className={button} onClick={()=>{setAdding(true);setPreview(undefined);}}>Add missing IN or OUT</button>
              {!!draft.changes.length && !preview && <button className={primary} onClick={()=>void review(draft)}>Review correction</button>}
            </div>}
        </fieldset>}
      </div>}
      <div ref={feedback} tabIndex={-1} className="mt-3 space-y-2 outline-none">
        {busy && <p role="status">Checking this request…</p>}
        {error && <p role="alert" className="text-red-700">{error}</p>}
        {!absence && preview && <section className="space-y-2 rounded-lg border border-blue-500 p-3">
          <h4 className="font-semibold">Proposed DTR · Philippine time</h4>
          {preview.records.map(r=><p key={r.id}>{r.type} · {originalPunchDateTime(r.at)}{r.excluded?" · Excluded":r.status==="VOID"?" · Voided":""}</p>)}
          {preview.warnings.map(message=><p key={message}>{message}</p>)}
          {preview.issues.length ? <div className="space-y-2">
            {!error && <ul className="list-inside list-disc text-red-700">
              {preview.issues.map(issue=><li key={issue}>{issue}</li>)}
            </ul>}
            <p>Edit the punches above or add a missing IN or OUT, then review again.</p>
          </div> : <p>Confirm the times above. Saving applies these changes immediately.</p>}
          <button type="button" className={primary} disabled={busy} onClick={submit}>Save changes</button>
        </section>}
      </div>
    </DialogContent>
  </Dialog>;
}
