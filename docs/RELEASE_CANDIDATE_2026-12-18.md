# Local release candidate, 18 December 2026

**Hold production migration.** Local branch `rc/2026-12-18` starts from `d778e42`. The original checkout contained 75 modified and 33 untracked files. It includes 107 application, test and documentation changes. Machine-specific Claude permissions stay local. This snapshot includes pre-existing work on payroll, authentication, access, manager corrections, scheduling and sync. Capturing it does not certify those features or authorize release.

## Configured database

The configured URL was inspected using one read-only repeatable-read Neon transaction. Its deployment identity was not independently established. No source writes, credential exports, employee records or payroll amounts were needed.

| Step | Observed on 18 December | Treatment |
|---|---|---|
| 0127 | Latest Drizzle timestamp 1791936000000, matching hash. Shift version index and column checks are limited. | Keep. Journal index 128 has tag 0127. Do not invent 0128. |
| 0129 | Tables, enums, audit columns, indexes and applicable constraints matched a reconstruction. Account lifecycle baselines exist without duplicate entity IDs. Every account missing one was created later than the latest creation timestamp represented in those records. No matching separation baselines or currently eligible employees. | Replaying failed on the existing enum. Confirm original deployment and population from backups or logs before recording a verified baseline. Never replay the inserts blindly. |
| 0130 | OTP table and enum present. No pending unexpired code or normal inbound table dependency found at inspection. | Keep pending until all deployed clients, old workers, rollback builds and recovery flows can work without OTP. Check retention and restore access. |
| 0131 | Existing boolean, NOT NULL, default false. | Replay idempotently in order after 0130. Never advance directly to 0131. |
| 0132 | Claims table, function and open-run index absent. No overlapping posting claim or multiple active Daily runs detected by the migration predicates. | Recheck at cutover. Verify historical claims, constraints, trigger, rollback and duplicate rejection on restored payroll data. |

117 of 127 history rows matched timestamp and SHA-256 allowing LF or CRLF. Of 125 local entries through 0127, eight lack an exact match. Two history hashes at 0025 and 0047 represent empty SQL. Four differ at 0031, 0056, 0098 and 0099. No matching rows for 0096 or 0110, whose journal timestamps precede their respective predecessors. Extra timestamps are 1740498083652, 1740539763300, 1791676800000 and 1791763200000. Preserve them. Recover the deployed SQL or migration logs to attribute them before release. Do not rewrite old hashes or fill gaps from filenames.

Spot checks found department and position tables, integer custom payroll ID, contribution flag, both attendance enum labels and all four holiday fields. The old loan_status default is absent as expected after 0033 drops the column. These checks cannot establish historical data transformations. A separate empty-database replay failed at 0004 on the tax_status cast. Use an established restore for this candidate.

## Reproduction and limits

Check out the candidate commit, use Node 20.17.0 and the committed package-lock with npm ci. Keep real credentials out of fictional checks. Run the following from the repository root.

```sh
npx tsc --noEmit
npx eslint src/db/migrate.ts src/db/releaseMigrations.mjs src/scripts/auditMigrations.mjs
node --conditions=react-server --import tsx src/scripts/verifyPhase1Foundation.ts
node --conditions=react-server --require ./src/scripts/attendanceTest/framework-test-stub.cjs --import tsx src/scripts/verifyDailyBranches.ts
node --conditions=react-server --require ./src/scripts/attendanceTest/framework-test-stub.cjs --import tsx src/scripts/verifyManagerBiometrics.ts
node --conditions=react-server --require ./src/scripts/attendanceTest/framework-test-stub.cjs --import tsx src/scripts/verifyPhoneDtr.ts
```

These checks passed with installed dependencies. No clean install, full build, browser actions, live authentication, physical phone journey or production acceptance is claimed.

Run `npm run db:audit-release` with the intended DATABASE_URL (environment takes priority over .env.local). It targets this specific pre-repair state, including the OTP and employee tables. A successful exit means the diagnostic rehearsal completed. It does not clear the release hold.

The rehearsal copies Drizzle hash/timestamp history, public enum definitions and ten relevant table definitions to in-memory PGlite. It includes non-sequence defaults, indexes and constraints within that subset. It omits business rows, cross-boundary references, roles, existing triggers, external clients and server load. It compares reconstructed 0129 and 0131 against the copy. Only there it simulates a verified 0129 history entry, runs 0130 through 0132, forces rollback, retries and checks a no-op repeat. Drift, missing review, a dependent OTP view and a wrong permission default were rejected. No full restored data rehearsal has occurred.

## Before a separately authorized rollout

1. Establish target identity, capture a protected backup and demonstrate restore in isolation. Resolve historical exceptions and verify original 0129 backfill coverage. Preserve audit records and historical timestamps. Missing proof requires investigation, never synthetic employee or financial entries.
2. Rehearse on that full restore. Under an exclusive history lock verify the unchanged head and exact schema again. Only after verification, baseline 0129 using its journal timestamp and canonical LF SHA-256 in the same transaction as the reviewed sequence, as modeled by the rehearsal. No automatic live repair is provided.
3. The replacement db:migrate runner requires existing Drizzle history from 0127, validates the release prefix, and refuses unrecorded 0129 objects. It cannot bootstrap an empty database. It requires explicit --reviewed-through equal to the final journal tag for pending migrations. The switch is a technical interlock, never release authorization. It uses one Neon WebSocket transaction with locks and a five-second lock timeout. It tests DROP RESTRICT under a savepoint before the original 0130 SQL, validates 0131 and serializes 0132 against payroll writes. Historical exceptions before 0127 require separate review. Neon write transport has not been exercised against the configured database.
4. Verify login, recovery, protected runs, existing grants, baseline counts, claims and repeat behavior. Abort on drift or conflicts. A transaction failure rolls back changes. If commit acknowledgement is lost, inspect history before retrying. After commit a code rollback alone cannot restore OTP data. Use the tested restore and recovery plan with intervening writes reconciled.

## Labor and pay scope

Checked 18 December 2026 against [Omnibus Rules, Book III, Rule X, sections 6-13](https://lawphil.net/statutes/repacts/ra1989/omnibus_labor_1989.html) for applicable payroll, attendance and record preservation obligations. Preserve original evidence and employment records under applicable requirements. Coverage, longer company or CBA protections and individual entitlements remain fact-specific. The new tooling changes migration execution only. It makes no adjustment to wages, hours, rounding, leave, labels or approvals. The existing 0132 posting controls are product safeguards. No legal certification of the bundled application changes is implied.
