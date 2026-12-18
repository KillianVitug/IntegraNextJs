import { listAccountAccessRows } from "@/lib/auth/server";
import { accountInsertTable } from "@/lib/auth/dtrAccessSchema";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import * as s from "@/db/schema";
import { setAccountGroupsTx } from "@/lib/auth/group-sync";
import { listDtrRequests, reviewDtrRequest } from "@/lib/manager/dtrRequests";
import { assertAttendanceSourceReady, attendanceSourceVersion, confirmAttendanceSourceSummaryRefresh } from "@/lib/payroll/attendanceSourceGuard";
import { refreshAttendanceDecisionDtr } from "@/lib/payroll/attendanceCompletionRefresh";
import { freshScheduleDatabase } from "./attendanceTest/freshScheduleDatabase";
import { buildRequest } from "@/lib/manager/biometricModel";
import { retryCorrectionRefresh, readCorrection, previewCorrection, submitCorrection } from "@/lib/manager/biometrics";
import { draftVersion } from "@/lib/payroll/attendanceWorkbenchModel";
import { approveWorkBatch, prepareWorkApproval } from "@/lib/payroll/attendanceWorkbench";
import { archiveWorkDraft } from "@/lib/payroll/attendanceWorkbenchDelivery";
import { readManagerAttendanceOverview } from "@/lib/manager/oversight";
import { loadWorkPlanViews } from "@/lib/payroll/attendanceWorkProgress";

async function main() {
  process.env.ATTENDANCE_WORKBENCH_ENABLED="false";
  process.env.ATTENDANCE_SOURCE_ENABLED="false";
  const {pg,database,transactional,client}=await freshScheduleDatabase();
  try {
    // The temporary table shadows only this fictional schema for this transaction.
    const migration=await readFile("src/db/migrations/0131_manager_dtr_access.sql","utf8");
    await pg.transaction(async tx=>{
      await tx.exec("CREATE TEMP TABLE auth_accounts (id integer) ON COMMIT DROP; INSERT INTO auth_accounts VALUES (1)");
      await tx.exec(migration);
      await tx.exec("INSERT INTO auth_accounts (id) VALUES (2)");
      const backfill=await tx.query<{can_manage_dtr_corrections:boolean}>("SELECT can_manage_dtr_corrections FROM auth_accounts");
      assert.deepEqual(backfill.rows.map(r=>r.can_manage_dtr_corrections),[false,false]);
    });
    const [branch]=await database.insert(s.department).values({code:"FICTION",name:"Test Operations"}).returning();
    const people=await database.insert(s.employees).values(["Employee","Manager","Admin"].map(name=>({employeeNo:"FIX-"+name,firstName:name,lastName:"Fiction"}))).returning();
    await database.insert(s.employeesGeneralInfo).values(people.map(person=>({employeeId:person.id,departmentId:branch.id,dateHired:"2020-01-01",confidentialityLevel:"Rank and File" as const})));
    await pg.exec("ALTER TABLE auth_accounts DROP COLUMN can_manage_dtr_corrections");
    const [manager,admin]=await database.insert(accountInsertTable).values(people.slice(1).map(person=>({employeeId:person.id,email:person.firstName+"@example.invalid",status:"Active" as const}))).returning();
    const [group]=await database.insert(s.authPermissionGroups).values({key:"MANAGER",name:"Manager"}).returning();
    await database.insert(s.authAccountPermissionGroups).values({accountId:manager.id,groupId:group.id});
    const assignment={accountId:manager.id,departmentId:branch.id};
    await database.insert(s.authManagerDepartments).values(assignment);
    const [period]=await database.insert(s.payrollPeriods).values({code:"TEST",year:2025,month:10,cycle:"A",payrollTerms:"Semi-Monthly",startDate:"2025-10-01",endDate:"2025-10-15",nominalPayDate:"2025-10-20",adjustedPayDate:"2025-10-20",status:"Open"}).returning();
    const target={periodId:period.id,employeeId:people[0].id,day:"2025-10-07"};
    const read=()=>readCorrection(manager.id,target,transactional);
    const access=(allowed:boolean)=>transactional.transaction(tx=>setAccountGroupsTx(tx,manager.id,["MANAGER"],allowed));
    const view=()=>readManagerAttendanceOverview({accountId:manager.id,role:"MANAGER"},
      {periodId:period.id,employeeId:target.employeeId},transactional);
    assert.equal((await view()).canManageDtrCorrections,false);
    await assert.rejects(read(),/access is off/);
    const list = () => listAccountAccessRows({database:client,search:"Manager"});
    const legacy = await list();
    assert.equal(legacy.dtrAccessAvailable,false);
    assert.equal(legacy.data[0].canManageDtrCorrections,false);
    await access(false);
    await assert.rejects(access(true),/migration 0131/);
    await pg.exec(migration);
    assert.equal((await list()).dtrAccessAvailable,true);
    await access(true);
    // A later full migration run must preserve an existing grant.
    await pg.exec(migration);
    assert.equal((await list()).data[0].canManageDtrCorrections,true);
    console.log("PASS Access Management before and after 0131");
    assert.equal((await view()).canManageDtrCorrections,true);
    const {employee}=await read();
    const input={...target,requestId:randomUUID(),version:draftVersion(employee,[target.day]),changes:[
      {id:randomUUID(),kind:"Manual" as const,type:"IN" as const,at:target.day+"T08:02:01",reason:""},
      {id:randomUUID(),kind:"Manual" as const,type:"OUT" as const,at:target.day+"T17:15:23",reason:""}]};
    const submit=()=>submitCorrection(manager.id,input,transactional);
    await assert.rejects(previewCorrection(manager.id,{...input,version:"old"},transactional));
    await assert.rejects(previewCorrection(manager.id,{...input,changes:[{...input.changes[0],at:"2025-10-08T08:00"}]},transactional));
    await assert.rejects(previewCorrection(manager.id,{...input,changes:[{id:randomUUID(),kind:"Exclude",eventId:randomUUID(),reason:""}]},transactional));
    assert.equal((await previewCorrection(manager.id,input,transactional)).records.length,2);
    await access(false);
    await assert.rejects(previewCorrection(manager.id,input,transactional),/access is off/);
    await assert.rejects(submit(),/access is off/);
    await access(true);
    await assert.rejects(readCorrection(manager.id,{...target,employeeId:manager.employeeId},transactional),/own attendance/);
    await assert.rejects(submitCorrection(manager.id,{...input,employeeId:manager.employeeId},transactional),/own attendance/);
    // Recreate pre-cutover requests without exposing a legacy submission API.
    async function legacyRequest(){
      const actor="manager:"+manager.id;
      const draft=buildRequest(employee,employee.days[0],input);
      await database.insert(s.workBatches).values({id:input.requestId,periodId:period.id,actor});
      await database.insert(s.workPlans).values({batchId:input.requestId,periodId:period.id,employeeId:target.employeeId,
        ownerId:actor,draft,evidenceVersion:draft.version,state:"Ready for approval"});
    }
    await legacyRequest();
    assert.equal((await read()).status,"Pending approval");
    await assert.rejects(submitCorrection(manager.id,{...input,requestId:randomUUID()},transactional));
    assert.equal((await read()).employee.days[0].records.length,0);
    const [plan]=await loadWorkPlanViews(period.id,client);
    assert.equal(plan.manager,"Manager Fiction");
    await transactional.transaction(tx=>archiveWorkDraft(tx,admin.id,plan.id,plan.updatedAt,"Rejected"));
    assert.equal((await read()).status,"Rejected");
    input.requestId=randomUUID();
    await legacyRequest();
    const preview=await prepareWorkApproval(period.id,input.requestId,1,client);
    const approve=()=>approveWorkBatch(admin.id,period.id,input.requestId,1,preview.digest,transactional);
    const [queue]=await listDtrRequests(false,1,client);
    assert.equal(queue.requester,"Manager Fiction");
    assert.equal(queue.batchId,input.requestId);
    const reviewed=await reviewDtrRequest(queue.id,queue.revision,client);
    assert.equal(reviewed.after.length,2);
    assert.equal(reviewed.digest,preview.digest);
    await access(false);
    await assert.rejects(approve(),/access is off/);
    await access(true);
    await database.delete(s.authManagerDepartments);
    await assert.rejects(read());
    await assert.rejects(approve(),/unavailable/);
    await database.insert(s.authManagerDepartments).values(assignment);
    await approve();
    assert.equal((await listDtrRequests(false,1,client)).length,0);
    assert.equal((await listDtrRequests(true,1,client)).length,2);
    const refresh=await refreshAttendanceDecisionDtr({actor:admin.id,batchId:queue.batchId,periodId:period.id,planIds:[queue.id]},transactional);
    assert.ok(refresh.refreshed);
    await assert.rejects(assertAttendanceSourceReady(period.id,client),/full DTR refresh/);
    const version=await attendanceSourceVersion(period.id,client);
    assert.ok(version);
    await transactional.transaction(tx=>confirmAttendanceSourceSummaryRefresh(tx,period.id,version));
    assert.equal(await assertAttendanceSourceReady(period.id,client),version);
    const [realApi]=await database.insert(s.attendanceImportBatches).values({payrollPeriodId:period.id,sourceFileName:"real-source",sourceFormat:"API",status:"Processed"}).returning();
    await assert.rejects(assertAttendanceSourceReady(period.id,client),/connection is disabled/);
    await database.delete(s.attendanceImportBatches).where(eq(s.attendanceImportBatches.id,realApi.id));
    const result=await read();
    assert.equal(result.status,"Approved");
    assert.equal(result.employee.days[0].records.length,2);
    assert.doesNotMatch(JSON.stringify(result),/salary|sourcePunch|deduction|payRate|sourceEmployeeId/i);
    const [first,last]=result.employee.days[0].records;
    const revised={...input,requestId:randomUUID(),version:draftVersion(result.employee,[target.day]),changes:[
      {kind:"Time" as const,id:randomUUID(),rawLogId:first.rawLogId,at:target.day+"T08:01:09",reason:""},
      {kind:"Direction" as const,id:randomUUID(),rawLogId:last.rawLogId,type:"IN" as const,reason:""},
      {kind:"Exclude" as const,id:randomUUID(),rawLogId:last.rawLogId,reason:"Duplicate"}]};
    const changed=await previewCorrection(manager.id,revised,transactional);
    assert.equal(changed.records[0].at,"2025-10-07T00:01:09.000Z");
    assert.equal(changed.records[1].type,"IN");
    assert.equal(changed.records[1].excluded,true);
    await database.update(s.payrollPeriods).set({status:"Closed"}).where(eq(s.payrollPeriods.id,period.id));
    assert.equal((await read()).locked,true);
    await assert.rejects(submitCorrection(manager.id,revised,transactional),/protected/);
    await database.update(s.payrollPeriods).set({status:"Open"}).where(eq(s.payrollPeriods.id,period.id));
    // With no shift configured, edit a saved time on the selected Manila day.
    assert.ok(!result.employee.days[0].schedule?.checkInTime);
    const sameDay={...revised,requestId:randomUUID(),changes:[revised.changes[0]]};
    const dayPreview=await previewCorrection(manager.id,sameDay,transactional);
    assert.deepEqual(dayPreview.issues,[]);
    assert.ok(dayPreview.warnings.some(w=>w.includes(target.day)));
    await assert.rejects(submitCorrection(manager.id,{...sameDay,changes:[{...sameDay.changes[0],at:"2025-10-08T00:15"}]},transactional),/selected date/);
    assert.equal((await submitCorrection(manager.id,sameDay,transactional)).updated,true);
    const correctedDay=(await read()).employee.days[0];
    assert.ok(correctedDay.records.some(r=>r.at==="2025-10-07T00:01:09.000Z"));
    assert.ok(!correctedDay.schedule?.checkInTime);
    const unscheduled={...target,day:"2025-10-02"};
    const missing=await readCorrection(manager.id,unscheduled,transactional,true);
    assert.match(missing.absenceReason??"",/scheduled working day/);
    const added={...unscheduled,requestId:randomUUID(),version:draftVersion(missing.employee,[unscheduled.day]),
      changes:input.changes.map(c=>({...c,id:randomUUID(),at:c.at.replace(target.day,unscheduled.day)}))};
    assert.equal((await submitCorrection(manager.id,added,transactional)).updated,true);
    assert.equal((await readCorrection(manager.id,unscheduled,transactional)).employee.days[0].records.length,2);
    assert.equal((await database.select().from(s.employeesTimekeeping)).length,0);
    console.log("PASS selected DTR date without shift, edit, new pair, date limits and absence guard");
    await database.insert(s.employeesTimekeeping).values({employeeId:target.employeeId,checkInTime:"22:00:00",checkOutTime:"06:00:00",hoursWorked:"8"});
    const splitDay="2025-10-06";
    const splitScope={...target,day:splitDay};
    const splitView=await readCorrection(manager.id,splitScope,transactional);
    const split={...splitScope,requestId:randomUUID(),version:draftVersion(splitView.employee,[splitDay]),
      changes:["06T22:00:00","06T23:00:00","06T23:30:00","07T06:00:00"].map((stamp,i)=>({
        id:randomUUID(),kind:"Manual" as const,type:i%2?"OUT" as const:"IN" as const,at:"2025-10-"+stamp,reason:"Verified split shift"
      }))};
    const splitPreview=await previewCorrection(manager.id,split,transactional);
    assert.deepEqual(splitPreview.issues,[]);
    assert.ok(splitPreview.warnings.length);
    assert.equal((await submitCorrection(manager.id,split,transactional)).updated,true);
    const corrected=await readCorrection(manager.id,splitScope,transactional);
    const punch=corrected.employee.days[0].records.find(r=>r.at==="2025-10-06T14:00:00.000Z")!;
    const fix={...splitScope,requestId:randomUUID(),version:draftVersion(corrected.employee,[splitDay]),
      changes:[{kind:"Time" as const,id:randomUUID(),rawLogId:punch.rawLogId,at:splitDay+"T22:01:00",reason:"Verified actual time"}]};
    assert.equal((await submitCorrection(manager.id,fix,transactional)).updated,true);
    assert.ok((await readCorrection(manager.id,splitScope,transactional)).employee.days[0].records.some(r=>r.at==="2025-10-06T14:01:00.000Z"));
    console.log("PASS split shift and existing punch correction");
    // The second shift starts on the same civil date as the first shift's OUT.
    for (const day of ["2025-10-10","2025-10-09"]) {
      const next=day==="2025-10-10"?"2025-10-11":"2025-10-10";
      const scope={...target,day};
      const current=await readCorrection(manager.id,scope,transactional);
      const request={...scope,version:draftVersion(current.employee,[day]),requestId:randomUUID(),changes:[
        {id:randomUUID(),kind:"Manual" as const,type:"IN" as const,at:day+"T22:00:01",reason:""},
        {id:randomUUID(),kind:"Manual" as const,type:"OUT" as const,at:next+"T06:01:02",reason:""}]};
      const incomplete={...request,changes:request.changes.slice(0,1)};
      assert.ok((await previewCorrection(manager.id,incomplete,transactional)).issues.includes("Missing OUT"));
      await assert.rejects(submitCorrection(manager.id,incomplete,transactional),/Missing OUT/);
      assert.equal((await submitCorrection(manager.id,request,transactional)).updated,true);
      assert.equal((await submitCorrection(manager.id,request,transactional)).updated,true);
      assert.equal((await retryCorrectionRefresh(manager.id,scope,transactional)).updated,true);
      assert.equal((await listDtrRequests(false,1,client)).length,0);
      assert.equal((await listDtrRequests(true,1,client))[0].automatic,true);
    }
    const neighbor=await readCorrection(manager.id,{...target,day:"2025-10-10"},transactional);
    assert.ok(neighbor.employee.days[0].records.some(r=>r.at==="2025-10-10T14:00:01.000Z"),"Keep the next shift's IN");
    assert.ok(neighbor.employee.days[0].records.some(r=>r.at==="2025-10-10T22:01:02.000Z"),"Keep the next shift's OUT");
    const absenceScope={...target,day:"2025-10-13"};
    const readAbsence=()=>readCorrection(manager.id,absenceScope,transactional,true);
    const candidate=await readAbsence();
    assert.equal(candidate.absenceReason,null);
    const absence={...absenceScope,version:draftVersion(candidate.employee,[absenceScope.day]),requestId:randomUUID(),
      changes:[{id:randomUUID(),kind:"NoAttendance" as const,reason:""}]};
    const occupied=await read();
    await assert.rejects(submitCorrection(manager.id,{...absence,...target,version:draftVersion(occupied.employee,[target.day])},transactional),/Punch evidence/);
    await assert.rejects(submitCorrection(manager.id,{...absence,changes:[...absence.changes,input.changes[0]]},transactional),/separately/);
    const confirm=()=>submitCorrection(manager.id,absence,transactional);
    process.env.ATTENDANCE_WORKBENCH_APPROVALS_ENABLED="false";
    await assert.rejects(confirm(),/paused/);
    process.env.ATTENDANCE_WORKBENCH_APPROVALS_ENABLED="true";
    const overview=()=>readManagerAttendanceOverview({accountId:manager.id,role:"MANAGER"},
      {periodId:period.id,employeeId:target.employeeId},transactional);
    const selected=async()=>(await overview()).employees[0].days.find(d=>d.date===absence.day);
    assert.ok(!(await selected())?.markedAbsent);

    await database.insert(s.employeeAttendanceDayStatusOverrides).values({payrollPeriodId:period.id,employeeId:target.employeeId,attendanceDate:absence.day,status:"Hold"});
    await assert.rejects(confirm());
    await database.delete(s.employeeAttendanceDayStatusOverrides);
    await database.insert(s.employeesLeaveRecords).values({employeeId:target.employeeId,dateFiled:absence.day,leaveType:"SL",noOfDays:"0.50",leaveStatus:"Pending"});
    await assert.rejects(confirm(),/leave covers/);
    await database.delete(s.employeesLeaveRecords);
    await database.insert(s.holidayYearCalendar).values({name:"Fictional holiday",year:2025,holidayDate:absence.day,holidayType:"Regular",status:"Confirmed"});
    await assert.rejects(confirm(),/holiday/);
    await database.delete(s.holidayYearCalendar);
    // Fail the approval write, then only the post-commit refresh receipt.
    await pg.exec(`CREATE FUNCTION fail_history() RETURNS trigger AS $$
      BEGIN IF NEW.action = TG_ARGV[0] THEN RAISE EXCEPTION 'fixture failure'; END IF; RETURN NEW; END;
      $$ LANGUAGE plpgsql;
      CREATE TRIGGER fail_approval BEFORE INSERT ON attendance_work_history
      FOR EACH ROW EXECUTE FUNCTION fail_history('Approved')`);
    await assert.rejects(confirm());
    assert.equal((await readAbsence()).status,null);
    assert.equal((await listDtrRequests(false,1,client)).length,0);
    await pg.exec(`DROP TRIGGER fail_approval ON attendance_work_history;
      CREATE TRIGGER fail_refresh BEFORE INSERT ON attendance_work_history
      FOR EACH ROW EXECUTE FUNCTION fail_history('Attendance decision DTR refreshed')`);
    assert.equal((await confirm()).updated,false);
    assert.equal((await readAbsence()).refreshPending,true);
    await pg.exec("DROP TRIGGER fail_refresh ON attendance_work_history");
    assert.equal((await retryCorrectionRefresh(manager.id,absenceScope,transactional)).updated,true);
    assert.equal((await readAbsence()).refreshPending,false);
    assert.equal((await confirm()).updated,true);
    assert.equal((await listDtrRequests(true,1,client)).filter(row=>row.batchId===absence.requestId).length,1);
    console.log("PASS automatic approval rollback, refresh recovery and replay");
    assert.equal((await readAbsence()).lastWasAbsence,true);
    assert.equal((await listDtrRequests(false,1,client)).length,0);
    assert.equal((await selected())?.markedAbsent,true);
    assert.equal((await readAbsence()).status,"Approved");
    assert.match((await readAbsence()).absenceReason??"",/approved decision/);
    await transactional.transaction(tx=>setAccountGroupsTx(tx,manager.id,["EMPLOYEE"],true));
    const [demoted]=await database.select().from(s.authAccounts).where(eq(s.authAccounts.id,manager.id));
    assert.equal(demoted.canManageDtrCorrections,false);
    console.log("PASS manager permission, revocation, queue, DTR refresh, payroll guards and role removal with both features off");
    console.log("PASS absence request, mixed changes, punch conflict, hold, approval and manager status");
    console.log("PASS overnight neighbors");
    console.log("PASS manager request scope, preview, stale evidence, retry, rejection, approval, DTR and closed period");
  } finally { await pg.close(); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
