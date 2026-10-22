# Integra HRMS and Payroll

Integra is an internal human-resources and Philippine payroll application. It keeps employee master data, access lifecycle, attendance, leave, loans, employee files, payroll processing, and employee/manager self-service in one Next.js application.

The product roadmap and acceptance criteria live in [`roadmap.md`](./roadmap.md). Treat that document as the official source for phased delivery decisions.

## Current capabilities

- Employee master data, readiness checks, login provisioning, profile-change review, and effective-dated offboarding.
- Semi-monthly payroll periods, attendance imports, salary and statutory rules, payroll review, posting, exports, and published payslips.
- Employee leave requests, loan balances, secured employee files, profile details, and payslips.
- Manager department, leave, calendar, DTR, and schedule-request workspaces.
- System Admin and HR Admin permission groups with route, action, and API enforcement.
- Structured lifecycle auditing and account-management timelines.

## Technology and compatibility

- Next.js 15, React 19, TypeScript, and Tailwind CSS.
- PostgreSQL hosted through Neon, with Drizzle ORM and SQL migrations.
- Server-managed authentication using hashed sessions, password hashes, and short-lived setup tokens.
- Browser baseline: Firefox 66+, Chrome 79+, Edge 79+, and Safari 13+.
- Business dates use Asia/Manila and payroll remains semi-monthly unless the roadmap explicitly changes it.

## Local setup

Prerequisites:

- Node.js 20 or newer.
- npm.
- A PostgreSQL/Neon database suitable for local development.

Install dependencies:

```bash
npm install
```

Create `.env.local` and configure the values required by the features you use. Never commit real secrets.

```dotenv
DATABASE_URL=
# Required only for destructive Phase 1 acceptance. This must identify a
# different, disposable database from DATABASE_URL.
PHASE1_TEST_DATABASE_URL=
APP_BASE_URL=http://localhost:3000

# Required for encrypted System Admin temporary-password fallback.
AUTH_TEMP_PASSWORD_REVEAL_KEY=

# Required for scheduled employment reconciliation calls.
EMPLOYMENT_RECONCILE_SECRET=

# Optional SMTP delivery for administrator invitations.
SMTP_HOST=
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=
SMTP_PASS=
MAIL_FROM_NAME=Integra
MAIL_FROM_EMAIL=
MAIL_REPLY_TO=
```

Apply committed migrations and start the development server:

```bash
npm run db:migrate
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). Bootstrap an initial System Admin only when the configured database does not already have one:

```bash
npm run auth:bootstrap-admin
```

## Verification

Run the baseline release checks:

```bash
npm run lint
npm run build
npm run e2e:hrms-audit
npm run e2e:manager-legacy
```

The Playwright configuration starts the previously built production server by
default. Set `PLAYWRIGHT_WEB_SERVER_COMMAND` only when a different supervised
server command is intentionally required.

Browser suites read credentials from `.env.local`:

```dotenv
PLAYWRIGHT_ADMIN_EMAIL=
PLAYWRIGHT_ADMIN_PASSWORD=
PLAYWRIGHT_EMPLOYEE_EMAIL=
PLAYWRIGHT_EMPLOYEE_PASSWORD=
PLAYWRIGHT_MANAGER_EMAIL=
PLAYWRIGHT_MANAGER_PASSWORD=
```

Without role credentials, the corresponding authenticated scenarios are skipped and do not constitute full acceptance. Additional focused checks are available through the `verify:*` scripts in `package.json`, including `npm run verify:phase1-foundation`.

Phase 1 closure uses an isolated database and refuses to run when its database
matches `DATABASE_URL`:

```bash
npm run verify:phase1-workflows
npm run e2e:phase1-foundation
npm run verify:phase1-acceptance
```

The final acceptance command generates isolated Admin, Employee, and Manager
personas at runtime, points every child process at `PHASE1_TEST_DATABASE_URL`,
and removes the fixtures afterward. Pending employee personas use the same
derived first-time password convention as production and do not require SMTP.

## Operational commands

```bash
# Generate migration files after an intentional schema change.
npm run db:generate

# Apply committed migrations.
npm run db:migrate

# Apply due employment-status transitions in batches.
npm run employment:reconcile
```

The protected reconciliation endpoint is `POST /api/internal/employment-lifecycle/reconcile` with `Authorization: Bearer <EMPLOYMENT_RECONCILE_SECRET>`.

## Data and security notes

- Do not run payroll simulations against production data unless the simulation safeguards explicitly allow that database.
- Employee self-service queries are scoped to the authenticated employee ID.
- Authenticated APIs use private/no-store caching and return `401`, `403`, or ownership-safe `404` responses as appropriate.
- Uploaded employee files currently use the application server's `public/uploads` storage. Deployment environments must provide persistent storage or replace this with an object-storage adapter before relying on uploads across ephemeral instances.
