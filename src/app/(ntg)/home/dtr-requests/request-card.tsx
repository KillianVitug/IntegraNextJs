"use client";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { reviewDtrRequestAction } from "@/app/actions/dtrRequestAction";
import { approveWorkBatchAction, archiveWorkDraftAction, refreshWorkBatchAttendanceAction } from "@/app/actions/attendanceWorkbenchAction";
import type { DtrRequest, reviewDtrRequest } from "@/lib/manager/dtrRequests";
import { originalPunchDateTime } from "@/lib/payroll/attendanceResolutionModel";
import { formatWorkday } from "@/lib/payroll/dateDisplay";
import { localToInstant, type WorkRecord } from "@/lib/payroll/attendanceWorkbenchModel";

const button="min-h-11 rounded-lg border px-3 py-2 font-medium disabled:opacity-50";
const primary=button+" bg-blue-700 text-white";
function Punches({title,rows}:{title:string;rows:WorkRecord[]}) {
  return <div className="rounded-lg border p-3"><h3 className="font-semibold">{title}</h3>
    {rows.length?rows.map(r=><p key={r.id}>{r.type} · {originalPunchDateTime(r.at)}{r.excluded?" · Excluded":r.status==="VOID"?" · Voided":""}</p>):<p>No punches</p>}
  </div>;
}

export function RequestCard({row}: {row:DtrRequest}) {
  const router=useRouter();
  const [review,setReview]=useState<Awaited<ReturnType<typeof reviewDtrRequest>>>();
  const [rejecting,setRejecting]=useState(false);
  const [busy,setBusy]=useState(false);
  const [status,setStatus]=useState(row.status);
  const [message,setMessage]=useState("");
  const pending=useRef(false);
  const absence=row.changes[0]?.kind==="NoAttendance";
  async function act(action:"review"|"reject"|"approve"|"refresh") {
    if(pending.current)return;
    pending.current=true;setBusy(true);setMessage("");
    let committed=false;
    try {
      if(action==="review"){
        const result=await reviewDtrRequestAction(row.id,row.revision);
        if(!result.ok)return setMessage(result.error);
        setReview(result.data);setRejecting(false);
        return;
      }
      if(action==="reject"){
        const result=await archiveWorkDraftAction(row.id,row.updatedAt,"Manager request rejected");
        if(!result.ok)return setMessage(result.error);
        setStatus("Rejected");router.refresh();return;
      }
      if(action==="approve"){
        if(!review)return;
        const result=await approveWorkBatchAction(row.periodId,row.batchId,row.revision,review.digest,[row.id]);
        if(!result.ok){setReview(undefined);return setMessage(result.error);}
        committed=true;setStatus("Approved");setReview(undefined);
      }
      const updated=await refreshWorkBatchAttendanceAction(row.periodId,row.batchId,[row.id]);
      setMessage(updated.ok?updated.data.message:"Approved. DTR refresh needs a retry. "+updated.error);
    } catch {
      setMessage(committed?"Approved. Retry the DTR refresh.":"The response was interrupted. Reload the queue to check the saved status.");
    } finally {
      pending.current=false;setBusy(false);
    }
  }
  return <article className="space-y-3 rounded-xl border bg-background p-4 text-sm">
    <div className="flex flex-wrap justify-between gap-2">
      <div><h2 className="text-base font-semibold">{row.employee}</h2>
        <p>{formatWorkday(row.day)} · {absence?"Mark as absent":"Fix biometrics"}</p></div>
      <strong>{row.automatic ? "Approved automatically" : status}</strong>
    </div>
    <p className="text-muted-foreground">Submitted by {row.requester} · {originalPunchDateTime(row.createdAt)}</p>
    <ul className="list-inside list-disc break-words">{row.changes.map(c=>{
      const instant=c.at&&localToInstant(c.at);
      const original=review?.before.find(r=>c.eventId?r.id===c.eventId:c.rawLogId!==undefined&&r.rawLogId===c.rawLogId);
      return <li key={c.id}>{original&&original.type+" "+originalPunchDateTime(original.at)+" → "}
        {c.kind==="Manual"?"Add punch":c.kind==="NoAttendance"?"Confirm no work on this scheduled day":c.kind==="Retain"?"Restore punch":c.kind}
        {c.type&&" "+c.type}{instant&&" "+originalPunchDateTime(instant)}{c.reason&&" · "+c.reason}</li>;
    })}</ul>
    {status==="Pending"&&<fieldset disabled={busy} className="min-w-0 space-y-3">
      {rejecting?<><p>Reject this request and retain the current attendance?</p>
        <div className="flex gap-2"><button className={button} onClick={()=>setRejecting(false)}>Cancel</button>
        <button className={button} onClick={()=>act("reject")}>Confirm rejection</button></div></>:
      <>
        {review&&<>
          <div className="grid gap-2 md:grid-cols-2"><Punches title="Current DTR" rows={review.before}/><Punches title="Proposed DTR" rows={review.after}/></div>
          <p>Affected periods · {review.periods.join(", ")}</p>
          {review.warnings.map(w=><p key={w} className="text-amber-800 dark:text-amber-300">{w}</p>)}
          <p>Verify the actual work, leave and supporting evidence. Approval updates local attendance and requires a full DTR refresh before payroll.</p>
        </>}
        <div className="flex flex-wrap gap-2">
          {review?<button className={primary} onClick={()=>act("approve")}>Approve request</button>:
            <button className={primary} onClick={()=>act("review")}>Review request</button>}
          <button className={button} onClick={()=>setRejecting(true)}>Reject</button>
        </div>
      </>}
    </fieldset>}
    {status==="Approved"&&<button className={button} disabled={busy} onClick={()=>act("refresh")}>Check and refresh DTR</button>}
    <p role="status">{busy?"Checking request…":message}</p>
  </article>;
}
