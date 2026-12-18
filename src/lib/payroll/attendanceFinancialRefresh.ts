import "server-only";
import { savedBranches } from "./dailyBranches";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, type DbTransaction } from "@/db";
import { payrollPeriods, payrollRuns } from "@/db/schema";
import { lockAttendancePayrollInput } from "./attendanceSourceGuard";
import { PayrollValidationError } from "./validation";

/** All inputs and financial refresh writes share one locked transaction. The
 * callback must use its supplied client, including any nested calculation reads. */
export async function withAttendanceFinancialRefresh<T>(database:typeof db,periodId:string,refresh:(tx:Parameters<Parameters<typeof db.transaction>[0]>[0])=>Promise<T>, excludePostedBranches=false):Promise<T> {
  return database.transaction(async tx=>{
    await lockEditableAttendancePeriod(tx, periodId,excludePostedBranches?[]:undefined);
    return refresh(tx);
  });
}

/** Use only within a transaction, before reading or changing attendance inputs.
 * Shared lock ordering matches payroll computation and approval/posting. */
export async function lockEditableAttendancePeriod(tx: DbTransaction, periodId: string, employeeIds?:string[]) {
  await lockAttendancePayrollInput(tx);
  const [period] = await tx.select().from(payrollPeriods).where(eq(payrollPeriods.id, periodId)).for("update");
  if (!period || period.status !== "Open") throw new PayrollValidationError("This payroll period is closed. Use an explicit adjustment if needed; posted payroll is unchanged.");
  const runs = await tx.select({ status: payrollRuns.status, snapshot:payrollRuns.inputSnapshot }).from(payrollRuns).where(and(eq(payrollRuns.payrollPeriodId, periodId), inArray(payrollRuns.status, ["Approved", "Posted"]), sql`coalesce(${payrollRuns.inputSnapshot}->>'payrollGroup','Legacy') <> 'Monthly'`));
  const protectedRun=runs.find(run=>{
    const scope=savedBranches(run.snapshot);
    return !scope || !employeeIds ||  employeeIds.some(id=>scope.assignments[id]!==undefined);
  });
  if (protectedRun) throw new PayrollValidationError(`Daily payroll is approved or posted (${protectedRun.status} run). Attendance display remains available; financial refresh requires an open editable payroll.`);
  return period;
}
