import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import {
  AUTH_GROUP_KEYS,
  AUTH_PERMISSIONS,
  getPermissionsForGroups,
} from "../lib/auth/permissions";
import { getAdminRoutePermission } from "../lib/auth/route-permissions";
import {
  evaluateEmployeeReadiness,
  TEMPORARY_BYPASS_READINESS_CODES,
  type EmployeeReadinessInput,
} from "../lib/readiness/employee";

const period = {
  id: "00000000-0000-0000-0000-000000000001",
  code: "2026-10-A",
  startDate: "2026-10-01",
  endDate: "2026-10-15",
};

const readyEmployee: EmployeeReadinessInput = {
  employeeId: "00000000-0000-0000-0000-000000000002",
  employeeNo: "EMP-0001",
  firstName: "Ada",
  middleName: null,
  lastName: "Lovelace",
  generalInfo: {
    dateHired: "2020-01-01",
    separationDate: null,
    employmentStatus: "Regular",
    payrollMode: "Bank",
    payrollTerms: "Semi-Monthly",
    departmentId: 1,
    taxIdNumber: "TIN",
    sssNumber: "SSS",
    philhealthNumber: "PH",
    pagIbigNumber: "PI",
    taxStatus: "S",
  },
  salary: { monthlyRate: "50000.00", dailyRate: null },
  references: {
    bankAccountNo: "123",
    positionId: 1,
    email: "ada@example.test",
  },
  timekeeping: { timekeepingId: "BIO-1" },
  taxProfile: { taxStatus: "S" },
  accountStatus: "Active",
};

function cloneEmployee() {
  return structuredClone(readyEmployee);
}

assert.equal(evaluateEmployeeReadiness(readyEmployee, period).status, "Ready");

const blockerCases: Array<[string, (input: EmployeeReadinessInput) => void]> = [
  ["HIRE_DATE_MISSING", (input) => { input.generalInfo!.dateHired = null; }],
  ["EMPLOYMENT_STATUS_MISSING", (input) => { input.generalInfo!.employmentStatus = null; }],
  ["PAYROLL_MODE_MISSING", (input) => { input.generalInfo!.payrollMode = null; }],
  ["PAYROLL_TERMS_UNSUPPORTED", (input) => { input.generalInfo!.payrollTerms = "Monthly"; }],
  ["SALARY_RATE_MISSING", (input) => { input.salary = { dailyRate: "0", monthlyRate: null }; }],
  ["TIN_MISSING", (input) => { input.generalInfo!.taxIdNumber = null; }],
  ["SSS_NUMBER_MISSING", (input) => { input.generalInfo!.sssNumber = null; }],
  ["PHILHEALTH_NUMBER_MISSING", (input) => { input.generalInfo!.philhealthNumber = null; }],
  ["PAGIBIG_NUMBER_MISSING", (input) => { input.generalInfo!.pagIbigNumber = null; }],
  ["BIR_TAX_STATUS_MISSING", (input) => {
    input.generalInfo!.taxStatus = null;
    input.taxProfile = { taxStatus: null };
  }],
  ["BANK_ACCOUNT_MISSING", (input) => { input.references!.bankAccountNo = null; }],
];

for (const [expectedCode, mutate] of blockerCases) {
  const input = cloneEmployee();
  mutate(input);
  const result = evaluateEmployeeReadiness(input, period);
  assert.equal(result.status, "Blocked", expectedCode);
  assert.ok(result.issues.some((issue) => issue.code === expectedCode), expectedCode);
}

const warningCases: Array<[string, (input: EmployeeReadinessInput) => void]> = [
  ["TIMEKEEPING_ID_MISSING", (input) => { input.timekeeping = null; }],
  ["TAX_PROFILE_MISSING", (input) => { input.taxProfile = null; }],
  ["DEPARTMENT_MISSING", (input) => { input.generalInfo!.departmentId = null; }],
  ["POSITION_MISSING", (input) => { input.references!.positionId = null; }],
  ["EMAIL_MISSING", (input) => { input.references!.email = null; }],
  ["ACCOUNT_NOT_PROVISIONED", (input) => { input.accountStatus = null; }],
  ["ACCOUNT_NOT_ACTIVE", (input) => { input.accountStatus = "PendingSetup"; }],
];

for (const [expectedCode, mutate] of warningCases) {
  const input = cloneEmployee();
  mutate(input);
  const result = evaluateEmployeeReadiness(input, period);
  assert.equal(result.status, "Warning", expectedCode);
  assert.ok(result.issues.some((issue) => issue.code === expectedCode), expectedCode);
}

const futureHire = cloneEmployee();
futureHire.generalInfo!.dateHired = "2026-10-16";
assert.equal(evaluateEmployeeReadiness(futureHire, period).status, "Ineligible");

const previouslySeparated = cloneEmployee();
previouslySeparated.generalInfo!.separationDate = "2026-09-30";
assert.match(
  evaluateEmployeeReadiness(previouslySeparated, period).eligibilityReason ?? "",
  /Separated before/,
);

const finishedContract = cloneEmployee();
finishedContract.generalInfo!.employmentStatus = "Finished Conctract";
assert.match(
  evaluateEmployeeReadiness(finishedContract, period).eligibilityReason ?? "",
  /Finished Contract/,
);

for (const code of [
  "TIN_MISSING",
  "SSS_NUMBER_MISSING",
  "PHILHEALTH_NUMBER_MISSING",
  "PAGIBIG_NUMBER_MISSING",
  "BIR_TAX_STATUS_MISSING",
]) {
  assert.ok(TEMPORARY_BYPASS_READINESS_CODES.has(code), `bypass ${code}`);
}

const evaluatedEmployees = Array.from({ length: 10_000 }, (_, index) =>
  evaluateEmployeeReadiness(
    { ...readyEmployee, employeeId: `${index}`, employeeNo: `EMP-${index}` },
    period,
  ),
);
assert.equal(evaluatedEmployees.length, 10_000);
assert.ok(evaluatedEmployees.every((result) => result.status === "Ready"));

const hrPermissions = getPermissionsForGroups([AUTH_GROUP_KEYS.HR_ADMIN]);
const employeePermissions = getPermissionsForGroups([AUTH_GROUP_KEYS.EMPLOYEE]);
const managerPermissions = getPermissionsForGroups([AUTH_GROUP_KEYS.MANAGER]);
const systemPermissions = getPermissionsForGroups([AUTH_GROUP_KEYS.SYSTEM_ADMIN]);
for (const permission of [
  AUTH_PERMISSIONS.EMPLOYEE_READINESS_VIEW,
  AUTH_PERMISSIONS.EMPLOYEE_ONBOARDING_MANAGE,
  AUTH_PERMISSIONS.EMPLOYEE_PROFILE_CHANGES_REVIEW,
  AUTH_PERMISSIONS.EMPLOYEE_LIFECYCLE_MANAGE,
  AUTH_PERMISSIONS.AUDIT_VIEW,
]) {
  assert.ok(hrPermissions.includes(permission), permission);
}
assert.ok(!hrPermissions.includes(AUTH_PERMISSIONS.ACCESS_MANAGE));
assert.deepEqual(employeePermissions, []);
assert.deepEqual(managerPermissions, [AUTH_PERMISSIONS.MANAGER_DEPARTMENT_WORKSPACE]);
assert.ok(systemPermissions.includes(AUTH_PERMISSIONS.ACCESS_MANAGE));
assert.ok(systemPermissions.includes(AUTH_PERMISSIONS.EMPLOYEE_LIFECYCLE_MANAGE));
assert.equal(
  getAdminRoutePermission("/employeeMaster/profile-change-requests"),
  AUTH_PERMISSIONS.EMPLOYEE_PROFILE_CHANGES_REVIEW,
);
assert.equal(
  getAdminRoutePermission("/employeeReadiness"),
  AUTH_PERMISSIONS.EMPLOYEE_READINESS_VIEW,
);

const repositoryRoot = process.cwd();
const apiRoot = path.join(repositoryRoot, "src", "app", "api");
function routeFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const candidate = path.join(directory, name);
    return statSync(candidate).isDirectory()
      ? routeFiles(candidate)
      : name === "route.ts"
        ? [candidate]
        : [];
  });
}

const phase1ApiRouteFiles = [
  path.join(apiRoot, "employee-profile-files", "[fileId]", "route.ts"),
  path.join(apiRoot, "employee-folder", "route.ts"),
  path.join(apiRoot, "employees", "import", "route.ts"),
  path.join(apiRoot, "get-file", "route.ts"),
  path.join(apiRoot, "get-files", "route.ts"),
  path.join(apiRoot, "next-employee-no", "route.ts"),
  path.join(apiRoot, "upload", "route.ts"),
  path.join(apiRoot, "zip", "route.ts"),
  path.join(apiRoot, "constants", "department", "route.ts"),
  path.join(apiRoot, "constants", "position", "route.ts"),
  path.join(apiRoot, "internal", "employment-lifecycle", "reconcile", "route.ts"),
];

const discoveredApiRoutes = new Set(routeFiles(apiRoot));
for (const file of phase1ApiRouteFiles) {
  assert.ok(discoveredApiRoutes.has(file), `${file} phase1 API route`);
  const source = readFileSync(file, "utf8");
  assert.doesNotMatch(source, /public,\s*s-maxage=/, file);
  if (file.includes(`${path.sep}internal${path.sep}`)) {
    assert.match(source, /EMPLOYMENT_RECONCILE_SECRET/, file);
  } else {
    assert.match(source, /authorizeApi\(|export \{ GET \}/, file);
  }
}

const actionRoot = path.join(repositoryRoot, "src", "app", "actions");
const phase1ActionFiles = [
  "archiveEmployeeAction.ts",
  "authAction.ts",
  "employeeCSVImport.ts",
  "employeeFileAction.ts",
  "employeeMasterDataAction.ts",
  "employmentLifecycleAction.ts",
  "loanAction.ts",
  "profileChangeAction.ts",
  "saveEmployeeAction.ts",
].map((name) => path.join(actionRoot, name));

for (const file of phase1ActionFiles) {
  assert.ok(statSync(file).isFile(), `${file} phase1 action`);
  const source = readFileSync(file, "utf8");
  for (const metadata of source.matchAll(/\.metadata\(\s*\{([\s\S]*?)\}\s*\)/g)) {
    assert.match(metadata[1], /\bpermission\s*:/, `${file} safe-action permission`);
  }

  if (source.includes('"use server"')) {
    assert.match(
      source,
      /permission\s*:\s*AUTH_PERMISSIONS\.|requirePermission\(|requireEmployee\(|requireManager\(|requireAdminActor\(|requireAdmin\(|requireAuthenticatedUser\(/,
      `${file} server-action authorization policy`,
    );
  }
}

const employeePageFiles = [
  path.join(repositoryRoot, "src", "app", "(employee)", "employeeHome", "page.tsx"),
  path.join(repositoryRoot, "src", "app", "(employee)", "employeeLoans", "page.tsx"),
  path.join(repositoryRoot, "src", "app", "(employee)", "employeeProfileFiles", "page.tsx"),
  path.join(repositoryRoot, "src", "app", "(employee)", "employeeProfile", "requests", "page.tsx"),
];
for (const file of employeePageFiles) {
  assert.ok(statSync(file).isFile(), `${file} employee page`);
}

const readinessQuerySource = readFileSync(
  path.join(repositoryRoot, "src", "lib", "queries", "employeeReadiness.ts"),
  "utf8",
);
assert.match(readinessQuerySource, /EMPLOYEE_READINESS_PAGE_SIZE = 50/);
assert.match(readinessQuerySource, /MAX_DASHBOARD_EMPLOYEES = 10_001/);

const lifecycleSource = readFileSync(
  path.join(repositoryRoot, "src", "lib", "employmentLifecycle.ts"),
  "utf8",
);
assert.match(lifecycleSource, /Math\.min\(200/);
assert.match(
  lifecycleSource,
  /eq\(employeeEmploymentStatusEvents\.state, "Scheduled"(?: as const)?\)/,
);
assert.match(lifecycleSource, /skipLocked:\s*true/);
assert.match(lifecycleSource, /revokeAccountArtifactsForAccountIdsTx/);

const authSchemaSource = readFileSync(
  path.join(repositoryRoot, "src", "db", "schema.ts"),
  "utf8",
);
assert.doesNotMatch(authSchemaSource, /auth_email_otps/);

const employeeInitialPasswordSource = readFileSync(
  path.join(repositoryRoot, "src", "lib", "auth", "employeeInitialPassword.ts"),
  "utf8",
);
assert.match(employeeInitialPasswordSource, /deriveEmployeeInitialPassword/);
assert.match(employeeInitialPasswordSource, /timingSafeEqual/);

const auditTimelineSource = readFileSync(
  path.join(repositoryRoot, "src", "lib", "queries", "adminAudit.ts"),
  "utf8",
);
assert.match(auditTimelineSource, /adminAuditEvents\.subjectEmployeeId/);
assert.match(auditTimelineSource, /nextCursor/);

console.log("Phase 1 foundation fixtures passed.");
