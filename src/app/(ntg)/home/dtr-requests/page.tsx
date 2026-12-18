import Link from "next/link";
import { requireAdminActor } from "@/lib/admin";
import { AUTH_PERMISSIONS } from "@/lib/auth/permissions";
import { listDtrRequests, pageSize } from "@/lib/manager/dtrRequests";
import { RequestCard } from "./request-card";

export const dynamic="force-dynamic";
export const maxDuration=60;

export default async function DtrRequestsPage({searchParams}:{searchParams:Promise<{view?:string;page?:string}>}) {
  await requireAdminActor(AUTH_PERMISSIONS.ATTENDANCE_MANAGE);
  const params=await searchParams;
  const history=params.view==="history";
  const page=Math.max(1,Math.min(100000,Math.floor(Number(params.page)||1)));
  const requests=await listDtrRequests(history,page);
  const href=(n:number)=>`/home/dtr-requests?view=${history?"history":"pending"}&page=${n}`;
  return <main className="mx-auto max-w-4xl space-y-4">
    <header><h1 className="text-2xl font-semibold">DTR Requests</h1>
      <p className="text-sm text-muted-foreground">Review manager requests for punch corrections and absences. Times are shown in Philippine time.</p>
    </header>
    <nav className="flex gap-5 border-b" aria-label="Request status">
      {[["Pending","/home/dtr-requests"],["History","/home/dtr-requests?view=history"]].map(([label,url])=>
        <Link key={label} href={url} aria-current={history===(label==="History")?"page":undefined}
          className="min-h-11 py-2 aria-[current=page]:border-b-2 aria-[current=page]:border-blue-600 aria-[current=page]:font-semibold">{label}</Link>)}
    </nav>
    {!requests.length&&<p>No {history?"completed":"pending"} requests on this page.</p>}
    {requests.slice(0,pageSize).map(row=><RequestCard key={row.id+row.updatedAt} row={row}/>)}
    <div className="flex gap-4">{page>1&&<Link href={href(page-1)}>Previous page</Link>}
      {requests.length>pageSize&&<Link href={href(page+1)}>Next page</Link>}</div>
  </main>;
}
