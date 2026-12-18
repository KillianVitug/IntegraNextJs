import "server-only";
import { and, desc, eq, inArray, like, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db, type DbClient } from "@/db";
import { authAccounts, employees, workBatches, workPlans } from "@/db/schema";
import { prepareWorkApproval } from "@/lib/payroll/attendanceWorkbench";
import type { WorkDraft } from "@/lib/payroll/attendanceWorkbenchModel";
import { PayrollValidationError } from "@/lib/payroll/validation";
import { safePunch } from "./biometricModel";

const manager = alias(employees,"requester");
export const pageSize = 20;

export async function listDtrRequests(history:boolean,page:number,database:DbClient=db) {
  const rows = await database.select({
    automatic:sql<boolean>`coalesce(${workPlans.sourceResult}->>'automatic' = 'true',false)`,
    id:workPlans.id,batchId:workPlans.batchId,periodId:workPlans.periodId,
    revision:workBatches.revision,state:workPlans.state,updatedAt:workPlans.updatedAt,
    draft:workPlans.draft,employeeNo:employees.employeeNo,first:employees.firstName,last:employees.lastName,
    managerFirst:manager.firstName,managerLast:manager.lastName,createdAt:workPlans.createdAt,
  }).from(workPlans).innerJoin(workBatches,eq(workBatches.id,workPlans.batchId))
    .innerJoin(employees,eq(employees.id,workPlans.employeeId))
    .leftJoin(authAccounts,sql`${workBatches.actor}='manager:'||${authAccounts.id}::text`)
    .leftJoin(manager,eq(manager.id,authAccounts.employeeId))
    .where(and(like(workBatches.actor,"manager:%"),history
      ? inArray(workPlans.state,["Resolved","Archived draft","Rejected"])
      : eq(workPlans.state,"Ready for approval")))
    .orderBy(desc(workPlans.updatedAt),desc(workPlans.id)).offset((page-1)*pageSize).limit(pageSize+1);
  return rows.map(row=>{
    const draft=row.draft as WorkDraft;
    return {automatic:row.automatic,id:row.id,batchId:row.batchId,periodId:row.periodId,revision:row.revision,
      employee:[row.first,row.last].join(" ")+" ("+row.employeeNo+")",
      requester:[row.managerFirst,row.managerLast].filter(Boolean).join(" ")||"Former manager",
      day:draft.days[0],changes:draft.changes,createdAt:row.createdAt.toISOString(),updatedAt:row.updatedAt.toISOString(),
      status:row.state==="Resolved"?"Approved":row.state==="Ready for approval"?"Pending":"Rejected"};
  });
}

export type DtrRequest = Awaited<ReturnType<typeof listDtrRequests>>[number];

export async function reviewDtrRequest(id:string,revision:number,database:DbClient=db) {
  const [row] = await database.select({batchId:workBatches.id,periodId:workBatches.periodId})
    .from(workBatches).innerJoin(workPlans,eq(workPlans.batchId,workBatches.id))
    .where(and(like(workBatches.actor,"manager:%"),eq(workPlans.id,id)));
  if(!row)throw new PayrollValidationError("The manager request is unavailable.");
  const review=await prepareWorkApproval(row.periodId,row.batchId,revision,database,fetch,[id]);
  const [plan]=review.prepared;
  const day=plan.periodEvidence.find(p=>p.id===row.periodId)?.days.find(d=>d.day===plan.draft.days[0]);
  if(!day)throw new PayrollValidationError("The requested workday is no longer available.");
  return {digest:review.digest,before:day.records.map(safePunch),after:plan.preview.records.map(safePunch),
    warnings:plan.preview.warnings,periods:plan.periodEvidence.map(p=>p.code)};
}
