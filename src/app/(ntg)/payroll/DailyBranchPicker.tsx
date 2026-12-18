"use client";
import { useEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { dailyBranchOptionsAction } from "@/app/actions/payrollGroupAction";

type Option = Awaited<ReturnType<typeof dailyBranchOptionsAction>>[number];
type Run = {id:string;status:string;branchIds?:number[];branchLabel?:string;computedAt?:string|null};

export function useDailyBranches(periodId:string|null,run:Run|null) {
  const key=periodId ? [periodId,run?.id,run?.status,run?.computedAt].join(":") : "";
  const [state,setState]=useState<{key:string;options:Option[];ids:number[];error?:string}>();
  const [next,setNext]=useState("");
  const historical=!!run && ["Posted","Void"].includes(run.status);
  const newRun=historical && next===key;
  const saved=run?.branchIds?.join(",");
  const storage="integra:daily-branches:"+key;
  useEffect(()=>{
    if(!periodId)return;
    let cancelled=false;
    dailyBranchOptionsAction(periodId).then(options=>{
      if(cancelled)return;
      const eligible=options.filter(o=>o.remaining).map(o=>o.id);
      let ids=eligible;
      if(!historical && saved)ids=saved.split(",").map(Number);
      else if(!run?.id || historical) {
        try {
          const previous=sessionStorage.getItem(storage);
          if(previous!==null)ids=eligible.filter(id=>previous.split(",").includes(String(id)));
        } catch { /* Browser storage can be disabled. */ }
      }
      setState({key,options,ids:ids.sort((a,b)=>a-b)});
    }).catch(()=>{if(!cancelled)setState({key,options:[],ids:[],error:"Could not load branches. Reload payroll."});});
    return ()=>{cancelled=true;};
  },[key,periodId,saved,storage,historical,run?.id]);
  const current=state?.key===key ? state : undefined;
  const ids=current?.ids??[];
  const locked=!!run && !newRun && !["Draft","Stale"].includes(run.status);
  function apply(ids:number[]) {
    if(!current || locked)return;
    const sorted=[...ids].sort((a,b)=>a-b);
    setState({...current,ids:sorted});
    try {sessionStorage.setItem(storage,sorted.join(","));} catch { /* Optional persistence. */ }
  }
  const changed=!!run && !locked && !newRun && !!current &&
    (saved ? saved!==ids.join(",") : ids.length!==current.options.filter(o=>o.remaining).length);
  return {ids,options:current?.options??[],error:current?.error,loading:!current,locked,changed,apply,newRun,
    start:historical && !newRun && (run?.status==="Void" || !!run?.branchIds) ? ()=>setNext(key) : undefined,
    label:run?.branchLabel,valid:!!current && ids.length>0 && ids.every(id=>current.options.some(o=>o.id===id&&o.remaining>0))};
}

export function DailyBranchPicker({model,busy}:{model:ReturnType<typeof useDailyBranches>;busy:boolean}) {
  const {options,ids,locked,loading,error}=model;
  const [open,setOpen]=useState(false);
  const [query,setQuery]=useState("");
  const [draft,setDraft]=useState<number[]>([]);
  const anchor=useRef<HTMLButtonElement>(null);
  const pending=options.filter(o=>o.remaining);
  const count=(list:Option[])=>list.reduce((total,o)=>total+o.remaining,0);
  const selected=pending.filter(o=>ids.includes(o.id));
  const label=locked ? model.label||"All branches" : loading ? "Loading..." : !selected.length ? "Select branches" :
    selected.length===pending.length ? (options.some(o=>o.posted)?"All remaining branches":"All branches") :
    selected.length===1 ? selected[0].name : selected.length+" branches";
  function close(){setOpen(false);anchor.current?.focus();}
  return <div className="relative min-w-0 text-sm lg:w-72" onKeyDown={e=>{if(e.key==="Escape")close();}}
    onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))setOpen(false);}}>
    <label htmlFor="daily-branches">Branch</label>
    <button type="button" id="daily-branches" ref={anchor} aria-expanded={open} disabled={locked||busy||loading||!!error}
      className="mt-1 flex min-h-11 w-full items-center justify-between gap-2 rounded-md border bg-background px-3 text-left"
      onClick={()=>{setQuery("");setDraft(ids);setOpen(!open);}}><span className="truncate">{label}</span><ChevronDown className="size-4 shrink-0"/></button>
    {open && !locked && !busy && <div className="absolute right-0 z-50 mt-1 w-full rounded-lg border bg-popover p-3 text-popover-foreground shadow-lg lg:w-80" role="group" aria-label="Branches to process">
      <input className="min-h-10 w-full rounded border bg-background px-2" aria-label="Search branches" placeholder="Search branches" value={query} onChange={e=>setQuery(e.target.value)}/>
      <label className="flex min-h-11 items-center gap-2 border-b"><input type="checkbox" checked={!!pending.length&&pending.every(o=>draft.includes(o.id))}
        onChange={e=>setDraft(e.target.checked?pending.map(o=>o.id):[])}/>Select all remaining</label>
      <div className="max-h-[min(14rem,35vh)] overflow-auto">
        {options.filter(o=>(o.name+" "+(o.code??"")).toLowerCase().includes(query.trim().toLowerCase())).map(o=>
          <label key={o.id} className="flex min-h-11 items-center gap-2">
            <input type="checkbox" disabled={!o.remaining} checked={!!o.remaining&&draft.includes(o.id)}
              onChange={e=>setDraft(e.target.checked?[...draft,o.id]:draft.filter(id=>id!==o.id))}/>
            <span className="flex-1 break-words">{o.name}</span>
            <span className="text-xs text-muted-foreground">{o.remaining} pending{!!o.posted && " / "+o.posted+" posted"}</span>
          </label>)}
      </div>
      <p className="border-t py-2">{count(pending.filter(o=>draft.includes(o.id)))} employees selected</p>
      <div className="flex justify-between"><button type="button" onClick={()=>setDraft([])}>Clear</button>
        <button type="button" className="min-h-10 rounded bg-primary px-4 text-primary-foreground" onClick={()=>{model.apply(draft);close();}}>Apply</button></div>
    </div>}
    <div className="mt-1 text-xs text-muted-foreground" role="status">{error || (!loading && <>
      {!locked && count(selected)+" selected / "}{count(pending)} employees pending in {pending.length} branches
      {model.changed && <p>Recompute to replace the saved draft with this selection.</p>}
    </>)}</div>
    {model.start && !!pending.length && <button type="button" disabled={busy} className="mt-1 min-h-10 underline" onClick={model.start}>Process remaining branches</button>}
  </div>;
}
