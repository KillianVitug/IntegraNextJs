import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import { freshScheduleDatabase } from "./attendanceTest/freshScheduleDatabase";
import { reconcileAttendanceSource } from "@/lib/payroll/attendanceSourceSync";
import { phoneDtrStatus, refreshPhoneDtr } from "@/lib/payroll/phoneDtr";
import type { SourcePunch } from "@/lib/payroll/attendanceSourceClient";

async function main() {
  process.env.ATTENDANCE_SOURCE_ENABLED = "true";
  process.env.ATTENDANCE_SOURCE_START_DATE = "";
  process.env.ATTENDANCE_WORKBENCH_ENABLED = "true";
  const {database, transactional, client, pg} = await freshScheduleDatabase();
  try {
    const actor = randomUUID(), employeeId = randomUUID(), periodId = randomUUID();
    const status = () => phoneDtrStatus(periodId, client);
    const rebuild = () => refreshPhoneDtr(periodId, actor, transactional);
    const summaries = () => database.select().from(schema.attendanceDailySummaries);
    await database.insert(schema.employees).values({id: employeeId, employeeNo: "10001", firstName: "Fictional", lastName: "One"});
    await database.insert(schema.employeesTimekeeping).values({employeeId, checkInTime: "08:00:00", checkOutTime: "17:00:00", hoursWorked: "8"});
    await database.insert(schema.payrollPeriods).values({id: periodId, code: "PHONE-TEST", payrollTerms: "Semi-Monthly", cycle: "A", year: 2026, month: 9, startDate: "2026-09-01", endDate: "2026-09-15", nominalPayDate: "2026-09-15", adjustedPayDate: "2026-09-15"});
    await database.insert(schema.attendanceSourceMappings).values({sourceEmployeeId: "10001", employeeId, actorUserId: actor, reason: "Fixture"});
    function punch(type: "IN" | "OUT", time: string): SourcePunch {
      const at = "2026-09-" + time + ":00+08:00";
      return {eventId: randomUUID(), employeeId: "10001", employeeName: "Fictional One", originalEmployeeId: "10001", originalEmployeeName: "Fictional One", branchId: "TEST", type, capturedAt: at, receivedAt: at, updatedAt: at, status: "VALID", clockFlag: false, reviewFlags: [], reviewResolved: false};
    }
    const records = [punch("IN", "10T08:00")];
    async function sync() {
      const id = randomUUID();
      await database.insert(schema.attendanceSourceRuns).values({id, payrollPeriodId: periodId, state: "Fetching", actorUserId: actor, fromDate: "2026-08-31", throughDate: "2026-09-16"});
      return reconcileAttendanceSource(transactional, periodId, id, actor, records);
    }
    assert.equal(await rebuild(), "unchanged");
    await sync();
    await rebuild();
    assert.equal((await summaries()).some(row => row.workedMinutes > 0), false);
    records.push(punch("OUT", "10T17:00"));
    await sync();
    assert.equal((await status())?.outdated, true);
    await pg.exec("ALTER TABLE attendance_daily_summaries ADD CONSTRAINT fixture_failure CHECK (worked_minutes < 0) NOT VALID");
    await assert.rejects(rebuild);
    assert.equal((await summaries()).length, 0);
    assert.equal((await status())?.outdated, true);
    await pg.exec("ALTER TABLE attendance_daily_summaries DROP CONSTRAINT fixture_failure");
    await sync();
    assert.equal(await rebuild(), "refreshed");
    const first = await status();
    assert.equal(first?.outdated, false);
    assert.equal(first?.pending, true);
    assert.ok((await summaries()).some(row => row.workedMinutes > 0), JSON.stringify((await summaries()).find(row => row.attendanceDate === "2026-09-10")));
    assert.ok((await summaries()).every(row => row.absentMinutes === 0));
    await sync();
    assert.equal(await rebuild(), "unchanged");
    assert.equal((await status())?.revision, first?.revision);
    await database.insert(schema.employeeAttendanceDayStatusOverrides).values({employeeId, payrollPeriodId: periodId, attendanceDate: "2026-09-10", status: "Hold"});
    records.push(punch("IN","11T08:00"), punch("OUT","11T17:00"));
    await sync();
    assert.equal(await rebuild(), "refreshed");
    assert.equal((await status())?.review, true);
    assert.equal((await database.select().from(schema.employeeAttendanceDayStatusOverrides))[0].status, "Hold");
    assert.equal((await database.select().from(schema.employeePayrollExceptionRows)).length, 0);
    const before = await summaries();
    await database.insert(schema.payrollRuns).values({id: randomUUID(), payrollPeriodId: periodId, runNumber: 1, status: "Approved"});
    records.push(punch("IN","12T08:00"));
    await sync();
    assert.equal(await rebuild(), "protected");
    assert.deepEqual(await summaries(), before);
    assert.equal((await database.select().from(schema.payrollRuns).where(eq(schema.payrollRuns.payrollPeriodId, periodId)))[0].status, "Approved");
    // After partial posting, the other employee must still receive new punches.
    await database.update(schema.payrollRuns).set({status:"Posted",inputSnapshot:{payrollGroup:"Daily",branchScope:{
      ids:[1],branches:[{id:1,name:"North",code:"N"}],assignments:{[employeeId]:1}
    }}}).where(eq(schema.payrollRuns.payrollPeriodId,periodId));
    const other=randomUUID();
    await database.insert(schema.employees).values({id:other,employeeNo:"10002",firstName:"Fictional",lastName:"Two"});
    await database.insert(schema.employeesTimekeeping).values({employeeId:other,checkInTime:"08:00:00",checkOutTime:"17:00:00",hoursWorked:"8"});
    await database.insert(schema.attendanceSourceMappings).values({sourceEmployeeId:"10002",employeeId:other,actorUserId:actor,reason:"Fixture"});
    records.push(...[punch("IN","10T08:00"),punch("OUT","10T17:00")].map(p=>({...p,employeeId:"10002",originalEmployeeId:"10002"})));
    await sync();
    assert.equal(await rebuild(),"refreshed");
    const updated=await summaries();
    assert.deepEqual(updated.filter(r=>r.employeeId===employeeId),before);
    assert.ok(updated.some(r=>r.employeeId===other && r.workedMinutes>0));
    console.log("PASS phone DTR: partial posting, incomplete and delayed punches, rollback and retry, repeat sync, holds, payroll isolation, approved period");
  } finally { await pg.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
