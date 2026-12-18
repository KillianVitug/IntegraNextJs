# Integra HRMS and Payroll — Project Overview

**Repository review date:** 1 December 2026 (Asia/Manila/Asia/Shanghai calendar date)<br>
**Latest committed baseline:** `d778e42` — *Add Employee Phase 1 self-service foundation* (22 October 2026)<br>
**Purpose:** A restart briefing for understanding what Integra is, what the code can do, what is still conditional or unfinished, and where development appears to have stopped.

## Executive summary

Integra is a single-company Philippine HRMS, attendance, scheduling, leave, loan, and semi-monthly payroll application. It has four permission groups—Employee, Manager, HR Admin, and System Admin—and uses the employee record as the shared source for HR data, access, attendance, schedules, leave, loans, payroll, files, payslips, and audit history.

The repository is well beyond a prototype. It contains working pages, server-side authorization, a large relational data model, migrations, role-specific workflows, payroll calculations, statutory-rule tables, attendance resolution tools, audit trails, and many focused verification scripts. However, repository implementation is not the same as production acceptance. Several newer attendance/manager features are documented as local or release candidates, Phase 1 still needs isolated end-to-end acceptance, and later roadmap phases—especially complete outputs, government filing packages, reporting, notifications, and production operations—are not finished.

The safest mental model is:

- **Implemented foundation:** employee/HR administration, employee self-service, scoped manager workspaces, attendance import/review, scheduling, leave, loans, payroll calculation and run controls, access management, configuration, and audit structures.
- **Implemented but conditionally enabled or awaiting acceptance:** Attendance API synchronization/resolution, advanced attendance workbench flows, manager same-screen schedule actions, and complete Phase 1 role/database acceptance.
- **Local work in progress:** a clearer, mobile-friendly “Payroll workshop” navigation and page hierarchy exists as uncommitted changes in this checkout.
- **Still roadmap work:** a fully integrated production V1 with complete run types, real downloadable bank/GL/statutory artifacts, notification delivery, broad reporting, monitoring, backup/restore runbooks, and full role-authenticated acceptance.

## What the application can do

### 1. Employee records and HR lifecycle

HR/System Admin users can:

- Create, search, edit, archive, and CSV-import employee records.
- Store general information, department, position, salary, tax/statutory references, payroll configuration, timekeeping identity, recurring payroll entries, and other employment references.
- Review employee payroll/account readiness and explain missing setup fields.
- Provision a Rank-and-File login, require first-time password replacement, reset passwords, revoke sessions, and manage account status.
- Receive employee profile-change requests and review them in an Admin queue.
- Schedule and cancel effective-dated employment-status changes for offboarding/lifecycle handling.
- Review account and administrative audit timelines.

Important limit: Phase 1’s static/type/lint/build checks were recorded as passing, but its destructive workflow and no-skip role acceptance still require a disposable `PHASE1_TEST_DATABASE_URL`. The roadmap also records 299 employees with missing authoritative email data; the project intentionally did not invent or alter those records.

### 2. Employee self-service

Authenticated employees can:

- Use a dashboard showing profile, leave, loan, file, and payslip summaries/shortcuts.
- View their own employee profile.
- Submit and track profile corrections.
- File leave and review their leave history/status.
- View published payslips.
- View their own loans, balances, installment schedules, and deduction history.
- View/download employee files made available to them.

Authorization is intended to scope these reads to the authenticated employee. Full credentialed browser acceptance for Employee journeys was still pending in the recorded roadmap status.

### 3. Manager workspace

Managers work only within their currently assigned department/employee scope. The current manager experience includes:

- A dashboard for attendance findings, scheduled days with no received attendance, and pending leave/schedule requests.
- A team calendar.
- Leave filing for an authorized employee, status review, and owner-scoped cancellation while a request remains Pending.
- Schedule browsing and editing, weekly defaults, period/day schedules, and request history.
- Attendance/DTR views and import-related pages, with the first manager release deliberately making attendance oversight read-only and rejecting legacy mutation routes.
- A nonfinancial provisional attendance view showing schedules, breaks, effective/retained punches, findings, leave coverage, source-observation time, and review indicators.

The 15 October manager schedule-actions candidate adds same-screen **Change schedule**, **Arrange cover**, **Swap schedules**, and **View history** operations. It protects approved/posted payroll, rechecks scope and versions on the server, preserves original attendance captures, records linked revisions, and routes sensitive reviewed/rest/leave cases to Admin review. Its documentation explicitly says local verification is not production deployment or hosted acceptance.

Manager provisional responses are intentionally nonfinancial: they exclude pay amounts, salary/rates, deductions, bank details, monetary formulas, unrestricted notes, and raw diagnostics. Final attendance and financial decisions remain with Payroll Admin.

### 4. Scheduling, shifts, calendars, and holidays

Authorized users can:

- Define reusable shifts with start/end times, overnight handling, breaks, grace periods, and calculation policy.
- Assign date-effective employee shifts.
- Maintain weekly shift patterns/defaults and reuse earlier effective defaults.
- Apply period/day schedules and bulk day schedules.
- Maintain branch calendars, holiday types, holiday calendars/templates, and account-code overrides.
- Detect overlapping schedules and account for overnight neighboring dates.
- Refresh affected attendance inputs and mark applicable Draft/Reviewed payroll runs stale after schedule changes.
- Retain schedule drafts, decisions, receipts, requests, revisions, and history.

Schedule changes alter planned/effective inputs; they do not prove or erase actual work, automatically resolve missing punches, or authorize unpaid time.

### 5. Attendance and DTR processing

The code supports two broad attendance input paths:

- **File import:** parse biometric CSV/TXT rows into import batches and raw logs, match them to employees, summarize employee/day attendance, inspect unmatched diagnostics, refresh summaries, and revert eligible import batches.
- **Attendance API connector:** optionally pull versioned attendance events with a read-only server credential, map source identities to employees, preserve source revisions/history, project events into payroll input, and synchronize selected payroll periods.

Admin attendance tools can identify and review unmatched identities, duplicates/test punches, missing IN/OUT records, held rows, schedule mismatches, source changes, stale evidence, and payroll-impacting exceptions. The workbench supports draft → preview → explicit approval, durable request identities, retry/recovery, history, reversal/Undo paths, and adjustment cases for posted payroll. Original captures are retained rather than overwritten.

Key safeguards include:

- Unknown punch times remain unresolved; scheduled times are not silently inserted as actual attendance.
- Closed periods and posted payroll are protected from attendance rewrites.
- Changed open-period inputs invalidate summaries and mark relevant payroll runs stale.
- Source exceptions and freshness can block payroll calculation.
- API synchronization is feature-flagged and requires separate server-only credentials.
- The repository does not provide evidence that the Attendance connector is active in production.

### 6. Leave management

The system can:

- Configure leave types and policies.
- Maintain leave requests and date-level leave details.
- File requests from Employee, Manager, or Admin workflows.
- Approve, deny, cancel, or void requests with status events/history.
- Track balances through a leave-balance ledger and show yearly usage/service summaries.
- Handle paid/unpaid treatment through configured policy/account-code mappings.
- Prepare and void leave encashments and submit encashment batches into payroll workflows.
- Protect request ownership, scope, pending-state edits, retries, and balance checks.

The leave ledger is intended to be the balance source of truth. Leave entitlement, allocation, and payroll treatment remain policy- and coverage-dependent; the manager releases did not change entitlement rules.

### 7. Loans and recurring payroll entries

HR/Admin users can:

- Create employee loans and generate payroll-linked installment schedules.
- View loan references, schedules, summaries, and deduction history.
- Skip or adjust installments through guarded actions.
- Record loan payments when payroll is posted.
- Maintain employee recurring earnings/deductions and custom payroll definitions.

Employees can view their own loan balances and deduction schedules. Loan reconciliation/exception reporting remains roadmap work.

### 8. Payroll setup and calculation

Integra is designed around Philippine semi-monthly payroll. Authorized payroll users can:

- Seed payroll periods by year and configure payroll groups.
- Configure account/payroll codes, contribution flags/groups, employer payroll settings, leave/holiday mappings, salary/rate history, attendance rules, and effective statutory-rule versions.
- Maintain SSS brackets, PhilHealth rates, Pag-IBIG rates, and BIR withholding brackets.
- Estimate/provisionally calculate payroll before finalization.
- Run payroll preflight/readiness checks.
- Compute or recompute payroll from stored employee, salary, attendance, leave, loan, recurring-entry, exception, and statutory inputs.
- Inspect employee totals and detailed earning, deduction, employer-share, tax, loan, attendance, and adjustment lines.
- Add account-code earnings/deductions, manual payroll replacements, employee exceptions, attendance overrides/holds, and overtime overrides.
- Move payroll through Draft, Reviewed, Approved, Posted, Void, or reversal-related workflows with events and concurrency/version protections.
- Enforce maker/checker-style permission separation for compute, review, approve, post, reverse, export, and payslip publication actions.
- Protect Approved/Posted runs and create adjustment/reversal handling instead of silently rewriting protected payroll.

The repository has code and focused checks for regular payroll, manual payroll, special runs, salary normalization, loans, BIR, SSS/EC, PhilHealth annualization, Pag-IBIG, leave/LWOP, rest-day/holiday DTR, lateness/undertime, overtime, payroll shortfalls, stored amounts, and account-code imports. This breadth does not by itself certify every business scenario or statutory calculation for production.

### 9. Payroll outputs, payslips, and reporting

The code includes workflows/data structures to:

- Generate and publish employee payslips, including PDF-oriented rendering.
- Produce payroll registers and employee-level reports.
- Review payment assignment and prepare bank or cash disbursement batches.
- Generate GL journal batches/lines.
- Generate and track statutory filing-package records.
- Store payroll artifacts, publication state, disbursement state, filing state, and run history.

Important limit: the roadmap still classifies complete real downloadable artifacts, the finished PNB/cash formats, balanced configurable GL export, and complete SSS/PhilHealth/Pag-IBIG/BIR/DOLE filing packages as unfinished Phase 6 work. Database records and action names should not be interpreted as production-ready government submissions.

### 10. Access control, security, and audit

The application has four default groups:

| Group | Intended scope |
|---|---|
| System Admin | Full access, account lifecycle, permissions, and system administration |
| HR Admin | HR, attendance, payroll, rules, reporting, approvals, and operational administration |
| Manager | Current assigned department/employee workspace only |
| Employee | Own-record self-service |

Security and traceability mechanisms include hashed sessions/passwords, short-lived setup tokens, server-side route/action/API permission checks, account status and session revocation, private/no-store authenticated responses, scoped file access, administrative audit events, payroll run events, schedule revisions, leave approval events, attendance histories, and protected payroll states.

Known operational storage limit: uploaded employee files currently use application-server `public/uploads`; production needs persistent storage or an object-storage adapter before relying on files across ephemeral deployments.

## Typical end-to-end operating flow

1. HR creates/imports an employee and completes job, salary, statutory, bank/payment, leave, and timekeeping data.
2. HR checks readiness and provisions employee access.
3. HR defines shifts/calendars and assigns the employee’s schedule.
4. Employee/Manager files leave or schedule requests; authorized reviewers decide them.
5. Attendance is imported or synchronized, identities are matched, and daily summaries are generated.
6. Admin resolves missing/duplicate/held/stale attendance evidence and refreshes DTR summaries.
7. Payroll runs preflight, computes a stored employee/line snapshot, and is reviewed.
8. Authorized users approve and post the run; protected payroll is not silently recalculated afterward.
9. Payslips, payment lists, journals, and compliance outputs are generated/published as far as the currently implemented output workflow supports.
10. Audit/history records explain access, HR, attendance, schedule, leave, and payroll decisions.

## Current implementation and release status

| Area | Status visible in this checkout | Main caveat |
|---|---|---|
| Phase 0 baseline/navigation | Implemented | Employee/Manager credentialed browser coverage was incomplete in the recorded acceptance |
| Phase 1 employee/access foundation | Implemented in the latest commit; acceptance still in progress | Requires a separate disposable database for destructive/no-skip acceptance |
| Employee self-service | Pages and core queries/actions implemented | Notifications and complete acceptance remain unfinished |
| Manager first release | Implemented candidate | Not proof of hosted/production acceptance |
| Manager schedule actions | Implemented candidate | Local verification does not mean production deployment |
| Attendance API/workbench | Extensive implementation and tests; feature-gated | Production migration, activation, credentials, throughput, and live rollout are separate |
| Payroll core | Broad implementation with many focused verifiers | Full scenario acceptance and legal/business-rule validation are not complete |
| Outputs/compliance packages | Partial foundation and workflows | Complete downloadable/regulator-ready artifacts remain roadmap work |
| Reporting/operations | Partial | Monitoring, broad reports, backup/restore, runbooks, and security review remain Phase 7 |

No repository document reviewed for this briefing establishes that the latest candidates were deployed to production. Deployment, production migration, production-data changes, payroll posting, recalculation, and financial actions remain separate authorized activities.

## Where work appears to have stopped

The latest committed code is `d778e42` on 22 October 2026 and matches the repository’s visible `main`/`development` remote-tracking baseline at review time.

The working tree is not clean. Existing user work was preserved. It contains:

- 14 modified tracked files, primarily payroll pages/navigation plus account-code presentation.
- An untracked `tests/e2e/payroll-workshop-ui.spec.ts` read-only layout/navigation test.
- An untracked `.claude/` directory whose purpose/ownership was not inferred.

The visible WIP reorganizes payroll into a three-step workshop—**Estimate → Review & finalize → Reports & payslips**—with supporting adjustment/settings tools, retained URL context, larger touch targets, clearer headings, and phone-width overflow checks. This briefing does **not** claim those uncommitted changes are finished, reviewed, or released.

## Technology and architecture

- Next.js 15 App Router, React 19, TypeScript, Tailwind CSS, Radix/shadcn-style UI components.
- PostgreSQL/Neon with Drizzle ORM and committed SQL migrations.
- Server actions and route handlers for mutations and APIs.
- Zod schemas for employee, schedule, payroll, statutory, loan, leave, and configuration input validation.
- Playwright browser tests plus many focused TypeScript/PGlite verification scripts.
- Supported browser direction: Firefox 66+, Chrome 79+, Edge 79+, Safari 13+.
- Business dates are intended to use Asia/Manila; payroll defaults to semi-monthly.

## Philippine labor, pay, and privacy boundary

This overview describes implemented software and roadmap intent. It is **not** a legal opinion or certification that current calculations, labels, defaults, rounding, filters, approvals, contribution tables, or data flows are compliant for every employee.

For this review, the primary/official sources below were rechecked on **1 December 2026**:

- [Labor Code, Book III / working conditions](https://lawphil.net/statutes/presdecs/pd1974/pd_442a_1974.html), especially coverage, hours, meals, night work, overtime, and undertime-offset rules.
- [Omnibus Rules Implementing the Labor Code](https://lawphil.net/statutes/repacts/ra1989/omnibus_labor_1989.html), including working-time, break, rest-day, and recordkeeping rules.
- [DOLE/NWPC Workers’ Statutory Monetary Benefits handbook page](https://nwpc.dole.gov.ph/bwc-handbook-workers-statutory-monetary-benefits/) and the linked official handbook available at review time.
- [SSS contribution schedule page](https://www.sss.gov.ph/sss-contribution-table/) and [SSS contribution guidance](https://www.sss.gov.ph/pay-contribution/).
- [PhilHealth formal-economy employer/member guidance](https://www.philhealth.gov.ph/members/formal/) and [employer payment/reporting procedures](https://www.philhealth.gov.ph/partners/employers/pay_procedures.php).
- [Pag-IBIG member-service circulars](https://www.pagibigfund.gov.ph/about_publication_circulars_memberservices.html).
- [BIR withholding-tax information](https://www.bir.gov.ph/tax-info-details) and [BIR forms](https://www.bir.gov.ph/bir-forms?tab=Certificates).
- [Data Privacy Act of 2012](https://privacy.gov.ph/data-privacy-act-/), particularly transparency, legitimate purpose, proportionality, access/correction, security, and accountability.

Engineering rules to retain:

- Separate statutory law from a favorable CBA/company benefit, adopted product policy, and actual implemented behavior.
- Determine employee coverage, region, day type, actual required/permitted work, breaks, and applicable arrangement before deciding pay.
- Preserve original captures and audit history; a schedule or approval checkbox cannot erase compensable work.
- Do not treat configured rounding/minimums, missing approval, or a late clock-out as automatic proof for or against overtime entitlement.
- Do not offset one day’s undertime against another day’s overtime.
- Revalidate SSS, PhilHealth, Pag-IBIG, BIR, wage-order, leave, and other effective-dated rules before a production payroll period.
- Keep protected/posted payroll immutable and use audited correction, adjustment, reversal, or next-payroll processes.
- Use isolated fictional/restored data for test writes; a local server may still point to production.

Unresolved project-wide legal/business questions include employee-specific statutory coverage, actual break arrangements, work authorization/evidence, more favorable company/CBA benefits, exact same-day lateness/extension treatment, leave entitlement/policy mapping, regional wage applicability, and whether every effective statutory table is current for the payroll date. These require authoritative company facts and, where material, DOLE/agency guidance or Philippine labor counsel—not inference from the code or a passing test.

## Recommended restart order

1. **Protect the current WIP.** Review and name/commit or separately stash the payroll-workshop changes before unrelated edits.
2. **Re-establish a clean baseline.** Run TypeScript, lint, build, and focused checks without using production data.
3. **Finish Phase 1 acceptance.** Configure a database that is provably separate from `DATABASE_URL`, then run the isolated Phase 1 workflow/browser acceptance.
4. **Decide the payroll-workshop outcome.** Review its desktop and 390px read-only journeys, accessibility, context retention, and headings; do not trigger payroll mutations merely for UI review.
5. **Choose one release lane.** Either complete hosted acceptance for the manager candidates, complete the Attendance connector rollout prerequisites, or complete a defined payroll/output scenario. Avoid treating all three as one release.
6. **Revalidate effective rules before payroll acceptance.** Confirm company policies/CBA, employee coverage, regional wage orders, statutory contribution tables, tax rules, and rounding/treatment assumptions for the target dates.
7. **Only then plan deployment.** Backup, migration rehearsal, rollback, production secrets, persistent file storage, monitoring, physical-phone journeys, and authorized target-build checks are still separate gates.

## Key reference documents

- [`README.md`](../README.md) — setup, commands, and concise capability list.
- [`roadmap.md`](../roadmap.md) — official phased roadmap and definition of integrated V1.
- [`MANAGER_FIRST_RELEASE.md`](MANAGER_FIRST_RELEASE.md) — first manager release scope and boundaries.
- [`MANAGER_SCHEDULE_ACTIONS.md`](MANAGER_SCHEDULE_ACTIONS.md) — manager schedule-action candidate behavior and acceptance limits.
- [`PHILIPPINE_LABOR_COMPLIANCE.md`](PHILIPPINE_LABOR_COMPLIANCE.md) — standing labor/pay engineering guidance.
- [`payroll-workflow.md`](payroll-workflow.md) — payroll data/workflow foundation.
- [`ATTENDANCE_RESOLUTION.md`](ATTENDANCE_RESOLUTION.md) — attendance resolution workflow and protections.
- [`attendance-api-integration.md`](attendance-api-integration.md) — optional Attendance source integration and rollout controls.
- [`attendance-workbench-release-20261006.md`](attendance-workbench-release-20261006.md) — advanced workbench release evidence and deployment dependencies.

## Bottom line

Integra already has the architecture and much of the implementation of an end-to-end Philippine HRMS/payroll platform. Its strongest areas are its broad connected data model, server-side role/scope controls, protected payroll workflow, preserved attendance evidence, and extensive targeted verification tooling. The next milestone should not be “add more modules”; it should be to turn a selected implemented slice into a clean, isolated, fully accepted release while closing the relevant legal/business assumptions and production-operational gates.
