import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

const dir = "src/db/migrations/";
export const entries = JSON.parse(readFileSync(dir+"meta/_journal.json","utf8")).entries;
const hash = s => createHash("sha256").update(s).digest("hex");
for (const e of entries) {
  e.sql = readFileSync(dir+e.tag+".sql","utf8").replaceAll("\r\n","\n");
  e.hash = hash(e.sql);
  e.windows = hash(e.sql.replaceAll("\n","\r\n"));
}

// Caller owns one transaction. Never infer a history row from object existence.
export async function migrateRelease(tx, reviewedThrough) {
  await tx.query("set local search_path = public, pg_catalog");
  await tx.query("set local lock_timeout = '5s'");
  await tx.query("lock table drizzle.__drizzle_migrations in exclusive mode");
  const {rows} = await tx.query("select hash, created_at from drizzle.__drizzle_migrations");
  const base = entries.findIndex(e=>e.tag==="0127_shift_catalog_versions");
  const release = entries.slice(base);
  const head = Math.max(...rows.map(r=>Number(r.created_at)));
  if (base<0 || !release.some(e=>e.when===head))
    throw new Error("Expected a known release baseline at 0127 or later");
  for (const e of release.filter(e=>e.when<=head)) {
    const matches = rows.filter(r=>Number(r.created_at)===e.when);
    if (matches.length!==1 || ![e.hash,e.windows].includes(matches[0].hash))
      throw new Error("Missing, duplicate or changed history for "+e.tag);
  }
  if (rows.some(r=>Number(r.created_at)>=release[0].when && !release.some(e=>e.when===Number(r.created_at))))
    throw new Error("Unexpected migration history in release range");
  const pending = release.filter(e=>e.when>head);
  if (!pending.length) return 0;
  if (pending[0].idx===129) {
    const {rows:[state]} = await tx.query(`select to_regtype('employment_status_event_state') is not null
      or to_regclass('employee_profile_change_requests') is not null as drift`);
    if (state.drift) throw new Error("Unrecorded 0129 objects. Run npm run db:audit-release");
  }
  if (reviewedThrough!==release.at(-1).tag)
    throw new Error("Review pending changes including OTP retirement and payroll claims before migration");
  for (const e of pending) {
    if (e.idx===130) {
      await tx.query("lock table auth_email_otps in access exclusive mode");
      const {rows:[otp]} = await tx.query(`select exists(select from auth_email_otps
        where consumed_at is null and expires_at>now()) as active`);
      if (otp.active) throw new Error("Active OTPs prevent retirement");
      // Prove RESTRICT succeeds under the same lock before executing the exact journal SQL.
      await tx.query("savepoint otp_dependency_check");
      await tx.query("drop table auth_email_otps restrict");
      await tx.query("rollback to savepoint otp_dependency_check");
      await tx.query("release savepoint otp_dependency_check");
    }
    if (e.idx===131) await tx.query("lock table auth_accounts in access exclusive mode");
    if (e.idx===132) await tx.query("lock table payroll_runs, payroll_run_employees in share row exclusive mode");
    await tx.exec(e.sql);
    if (e.idx===131) {
      const {rows:[grant]} = await tx.query(`select count(*)::int as valid from information_schema.columns
        where table_schema='public' and table_name='auth_accounts' and column_name='can_manage_dtr_corrections'
        and data_type='boolean' and is_nullable='NO' and column_default='false'`);
      if (grant.valid!==1) throw new Error("Unexpected DTR grant definition");
    }
    await tx.query("insert into drizzle.__drizzle_migrations(hash,created_at) values($1,$2)",[e.hash,e.when]);
  }
  return pending.length;
}
