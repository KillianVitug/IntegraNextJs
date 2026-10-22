import { separatedEmploymentStatuses } from "@/lib/employmentStatus";

export type EmployeeReadinessSeverity = "Blocker" | "Warning";
export type EmployeeReadinessCategory =
  | "Eligibility"
  | "HR Master"
  | "Payroll"
  | "Statutory"
  | "Timekeeping"
  | "Access";
export type EmployeeReadinessStatus =
  | "Ready"
  | "Warning"
  | "Blocked"
  | "Ineligible";

export type EmployeeReadinessIssue = {
  code: string;
  category: EmployeeReadinessCategory;
  severity: EmployeeReadinessSeverity;
  message: string;
  remediationHref: string;
};

type EmploymentStatus =
  | "Regular"
  | "Probationary"
  | "Contractual"
  | "Finished Conctract"
  | "Resigned"
  | "Temporary"
  | "Terminated";

type AccountStatus = "PendingSetup" | "Active" | "Locked" | "Disabled";

export type EmployeeReadinessInput = {
  employeeId: string;
  employeeNo: string;
  firstName: string;
  middleName?: string | null;
  lastName: string;
  generalInfo?: {
    dateHired?: string | null;
    separationDate?: string | null;
    employmentStatus?: EmploymentStatus | null;
    payrollMode?: "Bank" | "Cash" | null;
    payrollTerms?: "Daily" | "Weekly" | "Bi-Weekly" | "Semi-Monthly" | "Monthly" | null;
    departmentId?: number | null;
    taxIdNumber?: string | null;
    sssNumber?: string | null;
    philhealthNumber?: string | null;
    pagIbigNumber?: string | null;
    taxStatus?: string | null;
  } | null;
  salary?: {
    dailyRate?: string | number | null;
    monthlyRate?: string | number | null;
  } | null;
  references?: {
    bankAccountNo?: string | null;
    positionId?: number | null;
    email?: string | null;
  } | null;
  timekeeping?: { timekeepingId?: string | null } | null;
  taxProfile?: { taxStatus?: string | null } | null;
  accountStatus?: AccountStatus | null;
};

export type ReadinessPeriod = {
  id: string;
  code: string;
  startDate: string;
  endDate: string;
};

export type EmployeeReadinessResult = {
  employeeId: string;
  employeeNo: string;
  employeeName: string;
  period: ReadinessPeriod;
  eligible: boolean;
  eligibilityReason: string | null;
  status: EmployeeReadinessStatus;
  accountStatus: AccountStatus | null | undefined;
  issues: EmployeeReadinessIssue[];
};

function positive(value: string | number | null | undefined) {
  const numeric = Number(value ?? 0);
  return Number.isFinite(numeric) && numeric > 0;
}

function fullName(input: EmployeeReadinessInput) {
  return [input.lastName, input.firstName, input.middleName]
    .filter(Boolean)
    .join(", ");
}

export function evaluateEmployeeReadiness(
  input: EmployeeReadinessInput,
  period: ReadinessPeriod,
): EmployeeReadinessResult {
  const editHref = `/employeeMaster/form?employeeId=${input.employeeId}`;
  const issues: EmployeeReadinessIssue[] = [];
  const general = input.generalInfo;

  const issue = (
    code: string,
    category: EmployeeReadinessCategory,
    severity: EmployeeReadinessSeverity,
    message: string,
    remediationHref = editHref,
  ) => issues.push({ code, category, severity, message, remediationHref });

  let eligibilityReason: string | null = null;
  if (general?.dateHired && general.dateHired > period.endDate) {
    eligibilityReason = `Hire date is after ${period.code}.`;
  } else if (general?.separationDate && general.separationDate < period.startDate) {
    eligibilityReason = `Separated before ${period.code}.`;
  } else if (
    general?.employmentStatus &&
    separatedEmploymentStatuses.some((status) => status === general.employmentStatus)
  ) {
    eligibilityReason = `Employment status is ${
      general.employmentStatus === "Finished Conctract"
        ? "Finished Contract"
        : general.employmentStatus
    }.`;
  }

  const eligible = eligibilityReason == null;
  if (eligible) {
    if (!general?.dateHired) {
      issue("HIRE_DATE_MISSING", "HR Master", "Blocker", "Missing hire date.");
    }
    if (!general?.employmentStatus) {
      issue(
        "EMPLOYMENT_STATUS_MISSING",
        "HR Master",
        "Blocker",
        "Missing employment status.",
      );
    }
    if (!general?.payrollMode) {
      issue("PAYROLL_MODE_MISSING", "Payroll", "Blocker", "Missing payroll mode.");
    }
    if (general?.payrollTerms !== "Semi-Monthly") {
      issue(
        "PAYROLL_TERMS_UNSUPPORTED",
        "Payroll",
        "Blocker",
        "Payroll terms must be Semi-Monthly for v1.",
      );
    }
    if (!positive(input.salary?.monthlyRate) && !positive(input.salary?.dailyRate)) {
      issue(
        "SALARY_RATE_MISSING",
        "Payroll",
        "Blocker",
        "Missing monthly or daily salary rate.",
      );
    }
    if (!general?.taxIdNumber) {
      issue("TIN_MISSING", "Statutory", "Blocker", "Missing TIN.");
    }
    if (!general?.sssNumber) {
      issue("SSS_NUMBER_MISSING", "Statutory", "Blocker", "Missing SSS number.");
    }
    if (!general?.philhealthNumber) {
      issue(
        "PHILHEALTH_NUMBER_MISSING",
        "Statutory",
        "Blocker",
        "Missing PhilHealth number.",
      );
    }
    if (!general?.pagIbigNumber) {
      issue(
        "PAGIBIG_NUMBER_MISSING",
        "Statutory",
        "Blocker",
        "Missing Pag-IBIG number.",
      );
    }
    if (!general?.taxStatus && !input.taxProfile?.taxStatus) {
      issue(
        "BIR_TAX_STATUS_MISSING",
        "Statutory",
        "Blocker",
        "Missing BIR tax status.",
      );
    }
    if (general?.payrollMode === "Bank" && !input.references?.bankAccountNo) {
      issue(
        "BANK_ACCOUNT_MISSING",
        "Payroll",
        "Blocker",
        "Bank-paid employee is missing a bank account number.",
      );
    }
    if (!input.timekeeping?.timekeepingId) {
      issue(
        "TIMEKEEPING_ID_MISSING",
        "Timekeeping",
        "Warning",
        "Missing timekeeping ID.",
      );
    }
    if (!input.taxProfile) {
      issue(
        "TAX_PROFILE_MISSING",
        "Statutory",
        "Warning",
        "Missing employee tax profile; legacy general info tax status will be used.",
      );
    }
    if (!general?.departmentId) {
      issue("DEPARTMENT_MISSING", "HR Master", "Warning", "Missing department.");
    }
    if (!input.references?.positionId) {
      issue("POSITION_MISSING", "HR Master", "Warning", "Missing position.");
    }
    if (!input.references?.email) {
      issue("EMAIL_MISSING", "Access", "Warning", "Missing employee email address.");
    }
    if (input.accountStatus === null) {
      issue(
        "ACCOUNT_NOT_PROVISIONED",
        "Access",
        "Warning",
        "Employee account has not been provisioned.",
        "/access-management",
      );
    } else if (input.accountStatus !== undefined && input.accountStatus !== "Active") {
      issue(
        "ACCOUNT_NOT_ACTIVE",
        "Access",
        "Warning",
        `Employee account is ${input.accountStatus}.`,
        "/access-management",
      );
    }
  }

  const blockers = issues.filter((item) => item.severity === "Blocker");
  const status: EmployeeReadinessStatus = !eligible
    ? "Ineligible"
    : blockers.length > 0
      ? "Blocked"
      : issues.length > 0
        ? "Warning"
        : "Ready";

  return {
    employeeId: input.employeeId,
    employeeNo: input.employeeNo,
    employeeName: fullName(input),
    period,
    eligible,
    eligibilityReason,
    status,
    accountStatus: input.accountStatus,
    issues,
  };
}

export const TEMPORARY_BYPASS_READINESS_CODES = new Set([
  "BIR_TAX_STATUS_MISSING",
  "PAGIBIG_NUMBER_MISSING",
  "PHILHEALTH_NUMBER_MISSING",
  "SSS_NUMBER_MISSING",
  "TIN_MISSING",
  "TAX_PROFILE_MISSING",
  "TIMEKEEPING_ID_MISSING",
]);
