# Admin phone attendance and DTR totals

Local implementation, 17 December 2026. No production migration, deployment or hosted verification. This builds on [the attendance connector](attendance-api-integration.md) and requires its tables and existing attendance workbench tables.

## Local development

Sync Now stays visible in Attendance Details & Totals. A disabled button explains what is missing. Confirm DATABASE_URL points to an isolated, migrated development database. Sync writes to that database, even on localhost.

Set these server-only values in the project-root .env.local, replacing the example host and empty token with the approved test attendance origin and its payroll-only read key (at least 32 characters).

```dotenv
ATTENDANCE_SOURCE_ENABLED=true
ATTENDANCE_SOURCE_ORIGIN=https://attendance.example.test
ATTENDANCE_SOURCE_TOKEN=
```

Use the HTTPS origin without an API path. Keep secrets out of client variables, source control and screenshots. Restart npm run dev and open /payroll/attendance-details as Admin. Select an open period within the configured rollout. Sync Now works independently of cron. Running the development server alone does not schedule automatic pulls.

## Operating the page

Attendance Details & Totals shows the last successful phone pull and DTR refresh for the selected eligible period in Manila time. Sync Now requests the entire period, including existing overnight context. The visible page checks status every minute and on return. Draft changes defer display reload until saved or discarded. A successful pull cannot prove every device uploaded.

The existing Vercel schedule runs every 15 minutes when deployed and enabled. Confirm ATTENDANCE_SOURCE_ENABLED, source origin and token, rollout start date, ATTENDANCE_VERCEL_CRON_ENABLED, CRON_SECRET and active administrator ATTENDANCE_SYNC_ACTOR_ID in the target environment. The authenticated private POST remains available separately. Never include credentials in screenshots or logs. Check the recent 45-day period selection, host quota, duration and 503 alerts. A failed period does not prevent attempts for later periods. Check source run history and DTR receipts separately. Retry Sync Now after fixing the cause. Offline evidence, unmatched records, late changes, overlapping files and holds require review.

## Boundaries

The existing reconciler retains captures and invalidates changed employee summaries. It can mark affected draft payroll stale. Reviewed, approved and posted daily payroll and closed periods retain protected inputs. The provisional refresh fills missing whole employee-period summaries using eligible matched logs and existing approved evidence under the payroll input lock. Unchanged input with a successful receipt skips the rebuild. The audit event attendance.phone_dtr_refreshed records the input version. A failed rebuild rolls back and can retry on an unchanged pull. No schema change.

Opening connected DTR rows no longer saves or clears holds. Provisional refresh does not approve corrections, regenerate payroll rows, refresh manual payroll or clear the financial readiness guard. Review changes and holds before explicitly running Refresh Stored Summaries in Attendance Sources, then follow the existing payroll review workflow. That separate full refresh can reconcile holds and regenerate payroll inputs. Existing manual status overrides and approved corrections can affect displayed totals.

## Labor and pay review

Checked 17 December 2026 against [Omnibus Rules Implementing the Labor Code, Book III, Rule X, sections 7-10](https://lawphil.net/statutes/repacts/ra1989/omnibus_labor_1989.html). These provisions address time records and coverage exceptions. The 15-minute cadence and provisional display are product choices. Keep original evidence and distinguish missing uploads from proven absences. The provisional calculation suppresses inferred absence minutes without an IN. Explicit decisions remain visible. No new deductions, rounding rules, overtime thresholds or company/CBA changes. Existing payroll arithmetic, employee-specific coverage, electronic record formalities and benefit entitlements remain outside this verification. See [standing guidance](PHILIPPINE_LABOR_COMPLIANCE.md).

## Local verification

- Run `node --conditions=react-server --require ./src/scripts/attendanceTest/framework-test-stub.cjs --import tsx ./src/scripts/verifyPhoneDtr.ts` for fictional PGlite tests including rollback, retry and payroll protection.
- Run `node src/scripts/verifyPhoneDtrUi.mjs` for the isolated Chromium panel. This clicks Sync Now, retries an error, simulates a return to the page during edits and checks deferred reload and protected state. It uses mocked actions at 390 px. The review image is in test-results/phone-dtr/mobile.png.
- Run the npm checks verify:attendance-source, verify:attendance-release-guards and verify:attendance-scheduler. Run TypeScript and targeted ESLint checks.
- Before rollout, verify with isolated staging data on a physical phone, including late upload, Admin employee and filter retention, concurrent edits, scheduler duration and protected runs. No live employee journey or production delivery is claimed.
