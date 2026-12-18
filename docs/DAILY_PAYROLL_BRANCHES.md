# Daily Payroll branch runs

Local implementation, 17 December 2026. No deployment or production migration.

## Admin workflow

In Review & Finalize, choose Daily Payroll and an open period. Branch initially selects all pending branches. Search, check one or more branches, then Apply. Check the employee counts, including Unassigned. The lower department and employee filters only narrow the displayed rows. They do not change the payroll run.

Calculate and review the saved run. Changing branches in a draft requires explicit recalculation. One active Daily run is allowed per period. After posting, choose Process remaining branches for the next run. Use run history to reopen previous results. The saved employee assignment and branch name come from the employee record when calculated, irrespective of punch location. Transfers affecting an unposted roster require a fresh calculation. Already posted employees remain covered by their original run. Reversals are linked adjustments and do not permit a second regular payment.

## Rollout and safeguards

- Back up and rehearse migration 0132 on a restored isolated database after the existing payroll-group migration. It preserves the unique posting rule for legacy, unscoped and Monthly runs, adds a unique active Daily run, and backfills employee posting claims. Existing duplicate employee payments or competing active Daily runs must be investigated before rollout. Do not delete history to force migration. The claim table, trigger and active-run index are maintained by SQL migration.
- Deploy the migration and matching application together during a controlled payroll maintenance window. Verify the claim trigger, payroll roles, a multi-branch draft, the remaining roster and period completion before allowing live posting. No deployment was performed here. After partial posting, older code assumes a single posted run. Suspend new payroll writes and reconcile all posting claims before rollback.
- A new scoped run uses the existing calculation engine. Branch IDs, employee membership and branch labels are saved with the run. A zero-amount run employee is still counted as processed. Any remaining eligible Daily employees or due Monthly group keep the period open.
- Preserve shared statutory, attendance freshness, mapping and unresolved identity checks. Older source audit records without reliable employee attribution continue to block the whole period for unresolved issues. Sync and review evidence again if needed. Closed periods and historical company-wide postings retain their protections. Use employee-level corrections for remaining employees. Bulk actions that cannot establish a safe employee scope retain their period-wide safeguards.
- Confirm the employee roster against payroll records before each cutoff. Pending employee counts describe processing coverage, not proof of wage delivery. Check bank or cash delivery separately.

## Labor and pay

Checked 17 December 2026 against [Philippine Labor Code Article 103](https://lawphil.net/statutes/presdecs/pd1974/pd_442_1974.html). Ordinary covered wages must be paid at least every two weeks or twice monthly with intervals of at most sixteen days, subject to the applicable statutory exceptions. Branch sequencing is product policy and does not extend pay deadlines. Preserve earlier contractual or CBA deadlines. Verify coverage, transfers, missing records and outstanding or zero-pay cases with Payroll Admin. This change does not certify existing wage, rounding, withholding, shortfall, deduction or overtime rules. See [project guidance](PHILIPPINE_LABOR_COMPLIANCE.md).

## Isolated checks

Run from the project root.

```powershell
node --conditions=react-server --require ./src/scripts/attendanceTest/framework-test-stub.cjs --import tsx ./src/scripts/verifyDailyBranches.ts
node src/scripts/verifyDailyBranchesUi.mjs
node --conditions=react-server --require ./src/scripts/attendanceTest/framework-test-stub.cjs --import tsx ./src/scripts/verifyPhoneDtr.ts
npm run verify:attendance-source
npm run verify:attendance-release-guards
npm run verify:attendance-scheduler
```

The PGlite checks calculate and post fictional runs, including a transfer, a held employee in a later branch, duplicate protection, payslip records, a reversal draft, zero pay and a due Monthly run. The separate phone test verifies unposted attendance updates with a posted branch. The automated Chromium fixture clicks the actual picker with simulated options, searches, applies selections and opens remaining branches at 390 and 1024 px. Review images are under test-results/daily-branches. These are not physical phone, production throughput, live bank or full authenticated journey tests.

## 18 December 2026 application compatibility

The payroll page enables branch selection only when the claims table, unique active-run index and enabled claims trigger exist. The engine checks again inside the calculation transaction. Before 0132 the page explicitly identifies company-wide Daily processing. A scoped request fails instead of silently expanding its roster. This allows a code-only deployment without authorizing migration or branch posting.

The isolated verifyDailyBranches.ts fixture passed with --before-0132 (all four fictional employees included, scoped request denied) and without it (branch processing, including the disabled trigger check). No live payroll was calculated. Company-wide and branch filters are product behavior. Pay rates, rounding, employment coverage and more favorable terms are unchanged. The [Labor Code, Article 103](https://lawphil.net/statutes/presdecs/pd1974/pd_442_1974.html) timing reference was rechecked on 18 December 2026. Neither workflow changes applicable payment deadlines.
