import "server-only";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, type DbClient } from "@/db";
import { department, employees, payrollRunEmployees, payrollRuns } from "@/db/schema";
import { isPayrollEligibleEmploymentStatus } from "@/lib/employmentStatus";
import { payrollGroup } from "./payrollGroupModel";
import { PayrollValidationError } from "./validation";

export async function dailyBranchRunsInstalled(database: DbClient = db) {
  const result = await database.execute(sql`
    select to_regclass('public.daily_payroll_posting_claims') is not null
      and exists (select from pg_index where indexrelid=to_regclass('public.uq_daily_open_regular')
        and indrelid='public.payroll_runs'::regclass and indisvalid and indisunique)
      and exists (select from pg_trigger where tgrelid='public.payroll_runs'::regclass
        and tgname='claim_daily_payroll' and tgenabled in ('O','A')
        and tgfoid=to_regprocedure('public.claim_daily_payroll_posting()')) as installed
  `);
  return result.rows[0]?.installed === true;
}

export type BranchScope = {
  ids: number[];
  branches: {id:number; name:string; code:string|null}[];
  assignments: Record<string,number>;
};
export function savedBranches(snapshot: Record<string,unknown> | null | undefined) {
  return snapshot?.branchScope as BranchScope | undefined;
}
export function branchLabel(snapshot: Record<string,unknown> | null | undefined) {
  return savedBranches(snapshot)?.branches.map(b => b.name).join(", ") ?? "";
}
export function branchFileSuffix(snapshot: Record<string,unknown> | null | undefined, number:number) {
  const scope = savedBranches(snapshot);
  return scope ? "-run-" + number + "-branches-" + scope.ids.slice(0,8).join("-") + (scope.ids.length > 8 ? "-more" : "") : "";
}
export function normalizeBranches(value: unknown): number[] {
  if (!Array.isArray(value) || !value.length || value.some(id => !Number.isSafeInteger(id) || id < 0))
    throw new PayrollValidationError("Select at least one valid branch.");
  return [...new Set<number>(value)].sort((a,b)=>a-b);
}
export function parseBranches(value: string | null) {
  if(value === null) return undefined;
  if(!/^\d+(,\d+)*$/.test(value)) throw new PayrollValidationError("Invalid branch selection.");
  return normalizeBranches(value.split(",").map(Number));
}

// Historical unscoped runs continue to lock the whole period.
export async function dailyProtection(database: DbClient, periodId: string, statuses: ("Approved"|"Reviewed"|"Posted")[] = ["Posted"]) {
  const rows = await database.select({snapshot:payrollRuns.inputSnapshot})
    .from(payrollRuns)
    .where(and(eq(payrollRuns.payrollPeriodId,periodId),eq(payrollRuns.runType,"Regular"),inArray(payrollRuns.status,statuses),
      sql`coalesce(${payrollRuns.inputSnapshot}->>'payrollGroup','Legacy') <> 'Monthly'`));
  return {whole:rows.some(r=>!savedBranches(r.snapshot)),
    ids:new Set(rows.flatMap(r=>Object.keys(savedBranches(r.snapshot)?.assignments??{})))};
}

export function coversEmployee(snapshot:Record<string,unknown>|null, employeeId:string) {
  const scope=savedBranches(snapshot);
  return !scope || scope.assignments[employeeId]!==undefined;
}

export async function dailyRoster(periodId:string, database:DbClient=db) {
  const period=await database.query.payrollPeriods.findFirst({where:(p,{eq})=>eq(p.id,periodId)});
  if(!period) throw new PayrollValidationError("Select a valid payroll period.");
  const [people,departments,posted] = await Promise.all([
    database.query.employees.findMany({where:and(isNull(employees.deletedAt),eq(employees.employeeType,"EMP")),
      columns:{id:true},with:{generalInfo:{columns:{departmentId:true,employmentStatus:true,separationDate:true,payrollTerms:true}},salary:{columns:{monthlyRate:true}}}}),
    database.select({id:department.id,name:department.name,code:department.code}).from(department),
    database.select({id:payrollRunEmployees.employeeId,
      branch:sql<string|null>`${payrollRuns.inputSnapshot}->'branchScope'->'assignments'->>(${payrollRunEmployees.employeeId}::text)`})
      .from(payrollRuns).innerJoin(payrollRunEmployees,eq(payrollRunEmployees.payrollRunId,payrollRuns.id))
      .where(and(eq(payrollRuns.payrollPeriodId,periodId),eq(payrollRuns.runType,"Regular"),eq(payrollRuns.status,"Posted")))
  ]);
  const paid=new Set(posted.map(row=>row.id));
  const names=new Map(departments.map(d=>[d.id,d]));
  const options=new Map<number,{id:number;name:string;code:string|null;remaining:number;posted:number}>();
  function option(id:number) {
    let item=options.get(id);
    if(!item) {
      const d=names.get(id);
      item={id,name:id===0?"Unassigned":d?.name?.trim()||d?.code||"Branch #"+id,code:d?.code??null,remaining:0,posted:0};
      options.set(id,item);
    }
    return item;
  }
  for(const row of posted) {
    if(row.branch!=null)option(Number(row.branch)).posted++;
  }
  const remaining=new Map<string,number>();
  for(const employee of people) {
    const info=employee.generalInfo;
    if(paid.has(employee.id)||payrollGroup(employee.salary)!=="Daily"||!isPayrollEligibleEmploymentStatus(info?.employmentStatus)
      ||(info?.separationDate && info.separationDate<period.startDate)) continue;
    const id=info?.departmentId??0;
    remaining.set(employee.id,id);
    option(id).remaining++;
  }
  return {remaining,options:[...options.values()].sort((a,b)=>a.name.localeCompare(b.name)),period};
}

export async function selectDailyBranches(periodId:string, selection:number[], database:DbClient=db):Promise<BranchScope> {
  const ids=normalizeBranches(selection);
  const {remaining,options,period}=await dailyRoster(periodId,database);
  if(period.status!=="Open" || ids.some(id=>!options.some(o=>o.id===id && o.remaining)))
    throw new PayrollValidationError("The period or selected branches are no longer available. Reload payroll.");
  const branches=options.filter(o=>ids.includes(o.id)).map(({id,name,code})=>({id,name,code}));
  const assignments=Object.fromEntries([...remaining].filter(([,id])=>ids.includes(id)).sort(([a],[b])=>a.localeCompare(b)));
  return {ids,branches,assignments};
}

export async function verifyBranchRun(database:DbClient,periodId:string,scope:BranchScope,employeeIds:string[]) {
  const current=await selectDailyBranches(periodId,scope.ids,database);
  if(employeeIds.length!==Object.keys(current.assignments).length || employeeIds.some(id=>current.assignments[id]===undefined || current.assignments[id]!==scope.assignments[id]))
    throw new PayrollValidationError("Branch membership changed. Recompute the payroll draft before continuing.");
}
