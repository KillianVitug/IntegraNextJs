import { neon } from "@neondatabase/serverless";
import { config } from "dotenv";
import assert from "node:assert/strict";
import { entries, migrateRelease } from "../db/releaseMigrations.mjs";

// Only schema metadata for relations involved in this reconciliation.
// No row data, account values, credentials, OTP hashes or payroll amounts.
const catalog = `
with targets as (
  select oid,relname from pg_class where relnamespace='public'::regnamespace and relkind='r'
    and relname in ('employees','employees_general_info','auth_accounts','admin_audit_events',
      'employee_employment_status_events','employee_profile_change_requests','auth_email_otps',
      'payroll_periods','payroll_runs','payroll_run_employees')
)
select 1 as phase, format('CREATE TYPE %I AS ENUM (%s)',t.typname,
  string_agg(quote_literal(e.enumlabel),',' order by e.enumsortorder)) as ddl
  from pg_type t join pg_enum e on e.enumtypid=t.oid where t.typnamespace='public'::regnamespace
  group by t.typname
union all
select 2,format('CREATE TABLE %I (%s)',t.relname,string_agg(
  format('%I %s%s%s',a.attname,format_type(a.atttypid,a.atttypmod),
    case when a.attnotnull then ' NOT NULL' else '' end,
    case when d.oid is null or pg_get_expr(d.adbin,d.adrelid) like 'nextval(%' then ''
      else ' DEFAULT '||pg_get_expr(d.adbin,d.adrelid) end),',' order by a.attnum))
  from targets t join pg_attribute a on a.attrelid=t.oid
  left join pg_attrdef d on d.adrelid=t.oid and d.adnum=a.attnum
  where a.attnum>0 and not a.attisdropped group by t.relname
union all
select case when c.contype='f' then 5 else 3 end,
  format('ALTER TABLE %I ADD CONSTRAINT %I %s',t.relname,c.conname,pg_get_constraintdef(c.oid))
  from targets t join pg_constraint c on c.conrelid=t.oid
  where c.contype in ('p','u','c') or (c.contype='f' and c.confrelid in (select oid from targets))
union all
select 4,pg_get_indexdef(i.indexrelid) from targets t join pg_index i on t.oid=i.indrelid
  where not exists(select from pg_constraint c where c.conindid=i.indexrelid and c.contype in ('p','u'))
order by 1,2`;

async function rehearse(history, schema) {
  const { PGlite } = await import("@electric-sql/pglite");
  const pg = new PGlite();
  const [foundation, , permission, branches] = entries.slice(-4);
  assert.deepEqual(entries.slice(-4).map(e=>e.idx),[129,130,131,132]);
  try {
    for (const row of schema) await pg.exec(row.ddl);
    await pg.exec("create schema drizzle; create table drizzle.__drizzle_migrations(id serial primary key, hash text not null, created_at bigint)");
    for (const h of history) await pg.query("insert into drizzle.__drizzle_migrations(hash,created_at) values($1,$2)",[h.hash,h.created_at]);
    const snapshot = async tx => (await tx.query(catalog)).rows.map(r=>r.ddl).sort();
    const before = await snapshot(pg);
    // Prove the unmodified pending sequence cannot run.
    await assert.rejects(pg.transaction(tx=>tx.exec(foundation.sql)),{code:"42710"});
    await pg.transaction(async tx=>{
      await tx.exec(`
        drop table employee_employment_status_events, employee_profile_change_requests;
        drop type employment_status_event_state, profile_change_request_status;
        alter table admin_audit_events drop column subject_employee_id, drop column before_snapshot,
          drop column after_snapshot, drop column metadata, drop column correlation_id;
        alter table auth_accounts drop column can_manage_dtr_corrections;`);
      for (const [,name] of foundation.sql.matchAll(/CREATE (?:UNIQUE )?INDEX "([^"]+)"/g))
        await tx.exec('drop index if exists "' + name + '"');
      await tx.exec(foundation.sql);
      await tx.exec(permission.sql);
      const after = await snapshot(tx);
      const changes = [...before.filter(x=>!after.includes(x)),...after.filter(x=>!before.includes(x))];
      if (changes.length) {
        console.error("Schema differences",changes.map(x=>x.split(" (")[0].slice(0,100)));
        throw new Error("Schema mismatch");
      }
      await tx.rollback();
    });
    console.log("PASS 0129 and 0131 schema comparison on isolated catalog copy");
    await assert.rejects(pg.transaction(tx=>migrateRelease(tx,branches.tag)),/Unrecorded 0129/);
    const record = (tx,e)=>tx.query("insert into drizzle.__drizzle_migrations(hash,created_at) values($1,$2)",[e.hash,e.when]);
    await assert.rejects(pg.transaction(async tx=>{
      await record(tx,foundation);
      await tx.exec("create view otp_dependency as select id from auth_email_otps");
      await migrateRelease(tx,branches.tag);
    }),{code:"2BP01"});
    await assert.rejects(pg.transaction(async tx=>{
      await record(tx,foundation);
      await tx.exec("alter table auth_accounts alter column can_manage_dtr_corrections set default true");
      await migrateRelease(tx,branches.tag);
    }),/Unexpected DTR/);
    async function reconcile(tx) {
      await record(tx,foundation);
      assert.equal(await migrateRelease(tx,branches.tag),3);
    }
    await assert.rejects(pg.transaction(async tx=>{
      await record(tx,foundation);
      await migrateRelease(tx);
    }),/Review pending/);
    await assert.rejects(pg.transaction(async tx=>{
      await reconcile(tx);
      throw new Error("rollback test");
    }),/rollback test/);
    assert.deepEqual(await snapshot(pg),before);
    assert.equal((await pg.query("select * from drizzle.__drizzle_migrations")).rows.length,history.length);
    await pg.transaction(reconcile);
    assert.equal(await pg.transaction(tx=>migrateRelease(tx)),0);
    const {rows:[result]} = await pg.query(`select to_regclass('auth_email_otps') is null and
      to_regtype('auth_otp_purpose') is null and to_regclass('daily_payroll_posting_claims') is not null
      and to_regclass('uq_daily_open_regular') is not null and exists(select from pg_trigger
        where tgrelid='payroll_runs'::regclass and tgname='claim_daily_payroll' and tgenabled='O') as ok`);
    assert.ok(result.ok);
    const tail = await pg.query("select hash from drizzle.__drizzle_migrations order by id desc limit 4");
    assert.deepEqual(tail.rows.map(r=>r.hash),entries.slice(-4).reverse().map(e=>e.hash));
    console.log("PASS isolated history repair simulation, 0130-0132, forced rollback and final history");
  } finally {
    await pg.close();
  }
}

async function main() {
  config({path:".env.local"});
  const sql = neon(process.env.DATABASE_URL);
  const [history, objects, columns, deps, risks, schema, evidence] = await sql.transaction([
    sql`select hash, created_at from drizzle.__drizzle_migrations order by id`,
    sql`select to_regclass(name) as relation from unnest(array[
      'uq_shift_table_family_version','employee_employment_status_events','employee_profile_change_requests',
      'auth_email_otps','uq_payroll_run_posted_regular_period','daily_payroll_posting_claims','uq_daily_open_regular'
    ]) name`,
    sql`select table_name,column_name,data_type,is_nullable,column_default from information_schema.columns
      where table_schema='public' and ((table_name='auth_accounts' and column_name='can_manage_dtr_corrections')
      or (table_name='admin_audit_events' and column_name in ('subject_employee_id','before_snapshot','after_snapshot','metadata','correlation_id'))
      or (table_name='shift_tables' and column_name in ('family_id','version','archived_at','calculation_policy','punch_policy')))`,
    sql`select to_regtype('public.auth_otp_purpose') as otp_type,
      to_regtype('public.employment_status_event_state') as event_type,
      to_regtype('public.profile_change_request_status') as request_type,
      to_regprocedure('public.claim_daily_payroll_posting()') as claims_function,
      (select count(*) from pg_depend where refclassid='pg_class'::regclass and refobjid=to_regclass('public.auth_email_otps') and deptype='n') as otp_dependencies`,
    sql`select exists(select 1 from payroll_runs r join payroll_run_employees e on e.payroll_run_id=r.id
      where r.run_type='Regular' and r.status='Posted' and coalesce(r.input_snapshot->>'payrollGroup','Legacy') <> 'Monthly'
      group by r.payroll_period_id,e.employee_id having count(*)>1) as duplicate_claims,
      exists(select 1 from payroll_runs where run_type='Regular' and status not in ('Void','Posted')
      and input_snapshot->>'payrollGroup'='Daily' group by payroll_period_id having count(*)>1) as duplicate_open`,
    sql(catalog,[]),
    sql`select
      exists(select from admin_audit_events where action='account.lifecycle_baseline' and actor_user_id='system:phase1-backfill') as has_account_baselines,
      exists(select from admin_audit_events where action='account.lifecycle_baseline' group by entity_id having count(*)>1) as duplicate_baselines,
      exists(select from employee_employment_status_events where reason='Baseline imported during Phase 1 migration.') as has_status_baselines,
      exists(select from employee_employment_status_events where reason='Baseline imported during Phase 1 migration.' group by employee_id having count(*)>1) as duplicate_status,
      exists(select from auth_email_otps where consumed_at is null and expires_at>now()) as live_otps,
      exists(select from employees_general_info g join employees e on e.id=g.employee_id where g.deleted_at is null and e.deleted_at is null and g.employment_status in ('Resigned','Terminated','Finished Conctract')) as eligible_status_now,
      exists(select from auth_accounts aa where not exists(select from admin_audit_events a where a.action='account.lifecycle_baseline' and a.entity_id=aa.id::text)) as accounts_without_baseline,
      exists(select from auth_accounts aa where aa.created_at <= (select max(created_at) from admin_audit_events where action='account.lifecycle_baseline')
        and not exists(select from admin_audit_events a where a.action='account.lifecycle_baseline' and a.entity_id=aa.id::text)) as earlier_accounts_without_baseline,
      to_regclass('department') is not null and to_regclass('position') is not null as department_position,
      (select column_default like '%Active%' from information_schema.columns where table_schema='public' and table_name='employees_loans' and column_name='loan_status') as loan_default,
      exists(select from information_schema.columns where table_schema='public' and table_name='employees_salary' and column_name='custom_payroll_id' and data_type='integer') as payroll_id,
      exists(select from information_schema.columns where table_schema='public' and table_name='employees_salary' and column_name='ignore_contribution_deduction' and data_type='boolean') as contribution_flag,
      (select count(*) from information_schema.columns where table_schema='public' and table_name='holiday_year_calendar' and column_name in ('check_date_1','check_date_2','require_check_date_1','require_check_date_2')) as holiday_fields,
      exists(select from pg_enum where enumtypid=to_regtype('public.attendance_dtr_correction_type') and enumlabel='Same-Direction Duplicate') as duplicate_enum,
      exists(select from pg_enum where enumtypid=to_regtype('public.attendance_dtr_manual_status') and enumlabel='Hold') as hold_enum`
  ], {readOnly:true,isolationLevel:"RepeatableRead"});
  const hashEmpty = entries.find(e=>!e.sql)?.hash;
  const matched = entries.filter(e=>history.some(h=>Number(h.created_at)===e.when && [e.hash,e.windows].includes(h.hash)));
  const head = Math.max(...history.map(h=>Number(h.created_at)));
  console.log(JSON.stringify({rows:history.length,matched:matched.length,head,
    missingOrChanged:entries.filter(e=>e.when<=head&&!matched.includes(e)).map(e=>e.tag),
    unknownTimes:history.filter(h=>!entries.some(e=>e.when===Number(h.created_at))).map(h=>h.created_at),
    pending:entries.filter(e=>e.when>head).map(e=>e.tag),objects:objects.map(o=>o.relation),permission:columns.find(c=>c.table_name==="auth_accounts"),deps,risks,evidence,
    exceptions: history.filter(h=>!matched.some(e=>e.when===Number(h.created_at)&&[e.hash,e.windows].includes(h.hash))).map(h=>[h.created_at,h.hash===hashEmpty?"empty SQL":"unmatched"])},null,2));
  assert.equal(head,entries.find(e=>e.tag==="0127_shift_catalog_versions").when);
  await rehearse(history,schema);
  console.log("HOLD configured history remains unreconciled. No source writes performed.");
}
main().catch(e=>{console.error("Audit failed",e.code??e.name,e.cause?.code,e instanceof assert.AssertionError ? [e.actual?.code,e.expected?.code,e.stack.split("\n").filter(s=>s.includes("auditMigrations"))] : e.stack?.split("\n")[1]);process.exitCode=1});
