import { dailyRoster, savedBranches, selectDailyBranches, verifyBranchRun, dailyProtection } from "./dailyBranches";
import { findComputeReceipt, recordComputeReceipt, validateComputeRequest } from "./computeReceipt";
import { loadShortfallBalances, assertShortfallRecoveryCurrent, assertShortfallReversal } from "./shortfalls";
import { allocateShortfallRecovery, recoveryLine, SHORTFALL_POLICY } from "./shortfallModel";
import { payrollGroup, earningMonth, monthRange, remainingMonthlyLines, runPayrollGroup } from "./payrollGroupModel";
import { assertPayrollOperator, payrollCents } from "./paymentModel";
import { monthlyPayouts, payrollGroupsInstalled, postedMonthPayments } from "./payrollGroups";
import { assertAttendanceSourceReady, confirmAttendanceSourcePayrollInput, lockAttendancePayrollInput, runAttendanceVersion, assertAttendancePayrollSnapshot } from "./attendanceSourceGuard";
import { assertPayrollTransition, PayrollValidationError } from "./validation";
import { db, type DbClient } from "@/db";
import {
  accountCode,
  attendanceDtrHoldApprovals,
  attendanceDailySummaries,
  customPayrollDefinitions,
  employeeAttendanceDayStatusOverrides,
  employeeAttendancePeriodOverrides,
  employeePayrollExceptionRows,
  employeeShiftAssignments,
  employeeWeeklyShiftPatterns,
  employees,
  employeesGeneralInfo,
  employeeLeaveRecordDays,
  employeesLeaveRecords,
  employeesLoans,
  employeesRecurringEntries,
  employeesSalary,
  employeesTimekeeping,
  employeeAttendanceDayTypeOverrides,
  leaveTypes,
  loanInstallments,
  loanPayments,
  overtimeRules,
  payrollPeriods,
  payrollAccountCodeImportBatches,
  payrollAccountCodeImportItems,
  payrollRunEmployees,
  payrollRunLines,
  payrollRuns,
} from "@/db/schema";
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  lt,
  lte,
  ne,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import { eachDayOfInterval, format, isAfter, isBefore } from "date-fns";
import { recordAdminAuditEvent, recordPayrollRunEvent } from "@/lib/admin";
import { DEFAULT_EMPLOYEE_TYPE, formatEmployeeCode } from "@/utils/employeeCode";
import {
  fetchConfirmedHolidayRowsForRange,
  fetchConfirmedHolidayRowsForYear,
  refreshOpenPayrollPeriodsForHolidayYear,
} from "@/lib/holidays";
import { ensurePayrollFoundationData } from "./foundation";
import { buildHolidayDateSet, getCalendarYearSeeds, type HolidayLike } from "./calendar";
import {
  buildLeaveTypeMapByCode,
  getMappedLeavePayrollAccountCode,
  resolveLeavePayStatus,
} from "./leave";
import { buildHolidayTypeByDate, computeOvertimeCompensation, findMatchingOvertimeRule, type OvertimeHolidayType } from "./overtime";
import {
  getPrimaryResolvedScheduleForPeriod,
  isResolvedScheduleRestDay,
  resolveEmployeeScheduleForDate,
  type ShiftAssignmentRecord,
  type WeeklyShiftPatternRecord,
} from "./scheduleResolver";
import {
  computeBirWithholding,
  loadStatutoryCalculationRules,
  type StatutoryCalculationRules,
  computePagibigContribution,
  computePhilhealthContribution,
  computeSssContribution,
  distributeScheduledAmount,
  getActiveStatutoryRuleBundle,
  isScheduleApplicable,
  isSssEcApplicableForCycle,
  roundMoney,
  type ActiveStatutoryRuleBundle,
  type ScheduleFlagsLike,
} from "./statutory";
import {
  assertRequiredStatutoryRulesPublished,
  preflightPayroll,
  type PayrollPreflightOptions,
} from "./control";
import {
  getEffectiveRateDivisor,
  resolvePhilhealthMonthlyCompensationBase,
} from "./philhealthAnnualization";
import {
  collectBirGrossBuckets,
  computeAnnualBirTax2023Onward,
  computeBirTaxableCompensation,
  inferBirTaxCategory,
  isFinalDecemberSemiMonthlyPayroll,
  type BirDeMinimisType,
  type BirTaxCategory,
  type BirYearToDateTaxContext,
} from "./birTax";
import {
  buildResolvedSalaryByEmployeeId,
  type ResolvedSalaryForPeriod,
  type ResolvedSalaryRecord,
} from "./salaryResolver";
import {
  applyAttendanceDtrEffectiveStatus,
  computeAccumulatedLatePenaltyMinutes,
  computeNetDtrWorkedMinutes,
  computePolicyAttendancePay,
  computePayrollTardinessMinutes,
  getAttendanceDtrDayTypeFromHolidayType,
  isAttendanceDtrNonWorkingDayType,
  normalizeAttendanceDtrAnomalyFlags,
  normalizeAttendanceDtrPeriodOverride,
  type AttendanceDtrDayType,
  type AttendanceDtrManualStatus,
} from "./dtrOverrides";
import {
  computePayrollExceptionPreview,
  isPayrollExceptionAccountType,
  isPayrollExceptionDtrQuantityOnlyDeductionSource,
} from "./payrollExceptions";
import {
  buildManualPayrollBaselineSnapshotFromComputation,
  createAttendanceRefreshableManualLinePredicate,
  buildManualPayrollRunLines,
  loadManualPayrollEntriesForPeriod,
} from "./manualPayroll";
import { isPayrollEligibleEmploymentStatus } from "@/lib/employmentStatus";
import { getManualPayrollAccountRateMultiplier } from "./manualPayrollRate";
import type { ManualPayrollBaselineSnapshot } from "./manualPayroll";
import { applyLoanPaymentToBalance } from "./loan";
import { reconcileStoredPayrollAmounts } from "./storedAmounts";

function chunk<T>(items: T[], size: number) {
  const chunks: T[][] = [];

  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }

  return chunks;
}

type PayrollLineDraft = {
  accountCodeId?: number | null;
  accountType?: string | null;
  lineType: "Earning" | "Deduction" | "Employer Contribution" | "Information";
  code: string;
  description: string;
  amount: number;
  quantity?: number | null;
  rate?: number | null;
  taxable?: boolean;
  month13thEligible?: boolean;
  birTaxCategory?: BirTaxCategory | null;
  birDeMinimisType?: BirDeMinimisType | null;
  loanRefNo?: string | null;
  sourceTable?: string | null;
  sourceId?: string | null;
};

type LoanInstallmentWithLoan = typeof loanInstallments.$inferSelect & {
  loan: typeof employeesLoans.$inferSelect;
};

type ContributionGroupWithFlags = {
  contributionType: "SSS" | "PHILHEALTH" | "PAGIBIG" | "PERAA" | "TAX";
  fixedEmployeeShare: string | null;
  fixedEmployerShare: string | null;
  fixedECShare: string | null;
  fixedAmount: string | null;
  percentage: string | null;
  basisValue: string | null;
  basisOfComputation: string;
  flags: {
    scheduleAlways: boolean;
    scheduleEndOfMonth: boolean;
    scheduleFirstPayroll: boolean;
    scheduleSecondPayroll: boolean;
    scheduleThirdPayroll: boolean;
    scheduleForthPayroll: boolean;
    taxFixedPercentage?: boolean | null;
    taxFixedValue?: string | null;
    taxMonthEndAdjustment?: boolean | null;
  } | null;
};

type ContributionType = ContributionGroupWithFlags["contributionType"];
type ContributionBasisSnapshot = Partial<Record<ContributionType, number>>;

type EmployeeRecord = typeof employees.$inferSelect & {
  generalInfo: typeof employeesGeneralInfo.$inferSelect | null;
  salary: typeof employeesSalary.$inferSelect | null;
  recurringEntries: Array<typeof employeesRecurringEntries.$inferSelect>;
  timekeeping: typeof employeesTimekeeping.$inferSelect | null;
};

export type EmployeePayrollComputation = {
  employeeId: string;
  employeeNoSnapshot: string;
  employeeNameSnapshot: string;
  salaryAdjustmentId: number | null;
  salaryAdjustmentMode:
    | "OnePeriodOverride"
    | "ForwardEffective"
    | "MultiPeriodOverride"
    | null;
  regularPay: number;
  grossPay: number;
  taxablePay: number;
  nonTaxablePay: number;
  totalDeductions: number;
  employeeContributions: number;
  employerContributions: number;
  netPay: number;
  payComputationMode: PayrollComputationMode | null;
  breakdownNotes: string | null;
  contributionBasis?: ContributionBasisSnapshot;
  lines: PayrollLineDraft[];
};

type PayrollRunTransitionStatus = "Reviewed" | "Approved" | "Posted" | "Void";
export type PayrollComputationMode = "Daily Rate" | "Monthly Rate";

const HELD_DTR_EXCEPTION_SOURCES: Array<
  NonNullable<typeof employeePayrollExceptionRows.$inferSelect["dtrOverrideSource"]>
> = [
  "DTR_HOLD_WORKED",
  "DTR_HOLD_TARDINESS",
  "DTR_HOLD_UNDERTIME",
  "DTR_HOLD_REGULAR_OVERTIME",
];

const DEFAULT_PAYROLL_EXCEPTION_HOLIDAY_DAY_TYPE: AttendanceDtrDayType =
  "Legal/Regular Holiday";
const PAYROLL_BASIS_NOTE_PREFIX = "Payroll Basis: ";
const DAILY_RATE_REG_NOTE =
  "Daily-rate REG uses worked attendance time; approved paid leave is posted separately as P-LEAVE.";
const MONTHLY_RATE_REG_NOTE =
  "Monthly-rate REG uses half of monthly salary; absences and unpaid leave are deducted separately.";
const MONTHLY_RATE_DTR_IGNORED_NOTE = "Monthly Rate DTR ignored";
const STATUTORY_MONTHLY_BASE_NOTE_PREFIX = "Statutory Monthly Base: ";
const PHILHEALTH_MONTHLY_BASE_NOTE_PREFIX = "PhilHealth Monthly Base: ";
const SSS_SOURCE_NOTE_PREFIX = "SSS Source: ";
const SSS_SALARY_CREDIT_NOTE_PREFIX = "SSS Salary Credit: ";
const SSS_BRACKET_NOTE_PREFIX = "SSS Bracket: ";
const SSS_SOURCE_STATUTORY = "Statutory Table";
const SSS_SOURCE_CUSTOM_FIXED = "Custom Fixed Share";
const PAYROLL_COMPUTATION_CONCURRENCY = 10;

function resolvePayrollExceptionPreviewDayType(args: {
  accountType: string | null;
  savedDayType: AttendanceDtrDayType | null | undefined;
  fallbackDayType: AttendanceDtrDayType | null | undefined;
  isRestDay: boolean;
}) {
  if (args.savedDayType) return args.savedDayType;
  if (args.accountType !== "Sunday/Holiday") return args.fallbackDayType ?? null;
  if (
    args.fallbackDayType &&
    (args.fallbackDayType !== "Regular Day" || args.isRestDay)
  ) {
    return args.fallbackDayType;
  }

  return DEFAULT_PAYROLL_EXCEPTION_HOLIDAY_DAY_TYPE;
}

function toAmount(value: string | number | null | undefined) {
  if (value == null || value === "") return 0;
  const numericValue = Number(value);
  return Number.isFinite(numericValue) ? numericValue : 0;
}

function buildFullName(
  firstName: string,
  lastName: string,
  middleName?: string | null
) {
  return `${lastName}, ${firstName}${middleName ? ` ${middleName}` : ""}`.trim();
}

function formatPayrollNoteNumber(value: number) {
  return Number.isFinite(value) ? String(value) : "0";
}

function getRateDivisor(
  salary: { rateDivisor?: string | number | null } | undefined
) {
  return getEffectiveRateDivisor(salary);
}

export function getDailyRate(salary: ResolvedSalaryRecord | undefined) {
  const explicitDailyRate = toAmount(salary?.dailyRate);
  if (explicitDailyRate > 0) return explicitDailyRate;

  const monthlyRate = toAmount(salary?.monthlyRate);
  const divisor = getRateDivisor(salary);
  return divisor > 0 ? roundMoney(monthlyRate / divisor) : 0;
}

function buildPayrollBreakdownNotes(args: {
  payComputationMode: PayrollComputationMode;
  monthlyRateDtrIgnored: boolean;
  derivedAbsentDays: number;
  hasSeparatePaidLeaveLine: boolean;
  unresolvedLeaveCount: number;
  statutoryMonthlyCompensationBase: number | null;
  philhealthMonthlyCompensationBase: number | null;
  sssContributionSource: string | null;
  sssSalaryCredit: number | null;
  sssRangeFrom: number | null;
  sssRangeTo: number | null;
  birNotes?: string[];
}) {
  const notes = [`${PAYROLL_BASIS_NOTE_PREFIX}${args.payComputationMode}`];

  if (args.payComputationMode === "Daily Rate" && args.hasSeparatePaidLeaveLine) {
    notes.push(DAILY_RATE_REG_NOTE);
  }

  if (args.payComputationMode === "Monthly Rate" && args.monthlyRateDtrIgnored) {
    notes.push(MONTHLY_RATE_DTR_IGNORED_NOTE);
  } else if (args.payComputationMode === "Monthly Rate") {
    notes.push(MONTHLY_RATE_REG_NOTE);
  }

  if (args.statutoryMonthlyCompensationBase != null) {
    notes.push(
      `${STATUTORY_MONTHLY_BASE_NOTE_PREFIX}${formatPayrollNoteNumber(
        args.statutoryMonthlyCompensationBase
      )}`
    );
  }

  if (args.philhealthMonthlyCompensationBase != null) {
    notes.push(
      `${PHILHEALTH_MONTHLY_BASE_NOTE_PREFIX}${formatPayrollNoteNumber(
        args.philhealthMonthlyCompensationBase
      )}`
    );
  }

  if (args.sssContributionSource) {
    notes.push(`${SSS_SOURCE_NOTE_PREFIX}${args.sssContributionSource}`);
  }

  if (args.sssSalaryCredit != null) {
    notes.push(
      `${SSS_SALARY_CREDIT_NOTE_PREFIX}${formatPayrollNoteNumber(args.sssSalaryCredit)}`
    );
  }

  if (args.sssRangeFrom != null && args.sssRangeTo != null) {
    notes.push(
      `${SSS_BRACKET_NOTE_PREFIX}${formatPayrollNoteNumber(
        args.sssRangeFrom
      )} to ${formatPayrollNoteNumber(args.sssRangeTo)}`
    );
  }

  if (args.unresolvedLeaveCount > 0) {
    notes.push(
      `Unresolved leave type records treated as unpaid: ${args.unresolvedLeaveCount}`
    );
  }

  for (const note of args.birNotes ?? []) {
    if (note) notes.push(note);
  }

  if (!args.monthlyRateDtrIgnored && args.derivedAbsentDays > 0) {
    notes.push(`Derived absent days: ${formatPayrollNoteNumber(args.derivedAbsentDays)}`);
  }

  return notes.join(" | ");
}

export function parsePayrollBreakdownNotes(
  notes: string | null | undefined
): {
  payComputationMode: PayrollComputationMode | null;
  isManualPayrollOverride: boolean;
  breakdownNotes: string | null;
  statutoryMonthlyCompensationBase: string | null;
  philhealthMonthlyCompensationBase: string | null;
  sssContributionSource: string | null;
  sssSalaryCredit: string | null;
  sssBracketLabel: string | null;
} {
  if (!notes) {
    return {
      payComputationMode: null,
      isManualPayrollOverride: false,
      breakdownNotes: null,
      statutoryMonthlyCompensationBase: null,
      philhealthMonthlyCompensationBase: null,
      sssContributionSource: null,
      sssSalaryCredit: null,
      sssBracketLabel: null,
    };
  }

  const noteParts = notes
    .split("|")
    .map((part) => part.trim())
    .filter(Boolean);

  let payComputationMode: PayrollComputationMode | null = null;
  let statutoryMonthlyCompensationBase: string | null = null;
  let philhealthMonthlyCompensationBase: string | null = null;
  let sssContributionSource: string | null = null;
  let sssSalaryCredit: string | null = null;
  let sssBracketLabel: string | null = null;
  let isManualPayrollOverride = false;
  const remainingNotes: string[] = [];

  for (const part of noteParts) {
    if (part === `${PAYROLL_BASIS_NOTE_PREFIX}Daily Rate`) {
      payComputationMode = "Daily Rate";
      continue;
    }

    if (part === `${PAYROLL_BASIS_NOTE_PREFIX}Monthly Rate`) {
      payComputationMode = "Monthly Rate";
      continue;
    }

    if (part.startsWith(STATUTORY_MONTHLY_BASE_NOTE_PREFIX)) {
      statutoryMonthlyCompensationBase = part
        .slice(STATUTORY_MONTHLY_BASE_NOTE_PREFIX.length)
        .trim();
      continue;
    }

    if (part.startsWith(PHILHEALTH_MONTHLY_BASE_NOTE_PREFIX)) {
      philhealthMonthlyCompensationBase = part
        .slice(PHILHEALTH_MONTHLY_BASE_NOTE_PREFIX.length)
        .trim();
      continue;
    }

    if (part.startsWith(SSS_SOURCE_NOTE_PREFIX)) {
      sssContributionSource = part.slice(SSS_SOURCE_NOTE_PREFIX.length).trim();
      continue;
    }

    if (part.startsWith(SSS_SALARY_CREDIT_NOTE_PREFIX)) {
      sssSalaryCredit = part.slice(SSS_SALARY_CREDIT_NOTE_PREFIX.length).trim();
      continue;
    }

    if (part.startsWith(SSS_BRACKET_NOTE_PREFIX)) {
      sssBracketLabel = part.slice(SSS_BRACKET_NOTE_PREFIX.length).trim();
      continue;
    }

    if (part === "Manual Payroll Override") {
      isManualPayrollOverride = true;
      continue;
    }

    remainingNotes.push(part);
  }

  return {
    payComputationMode,
    isManualPayrollOverride,
    breakdownNotes: remainingNotes.length > 0 ? remainingNotes.join(" | ") : null,
    statutoryMonthlyCompensationBase,
    philhealthMonthlyCompensationBase,
    sssContributionSource,
    sssSalaryCredit,
    sssBracketLabel,
  };
}

export function getHoursPerDay(args: {
  hoursPerDay?: string | number | null;
  timekeeping?: typeof employeesTimekeeping.$inferSelect | null;
}) {
  const shiftHours = toAmount(args.hoursPerDay);
  if (shiftHours > 0) return shiftHours;

  const legacyHours = toAmount(args.timekeeping?.hoursWorked);
  if (legacyHours > 0) return legacyHours;

  return 8;
}

function countLeaveOverlapDays(
  record: {
    leaveStartDate: string | null;
    leaveEndDate: string | null;
    dateFiled: string;
    dayDetails?: Array<Pick<typeof employeeLeaveRecordDays.$inferSelect, "leaveDate" | "quantity">>;
  },
  startDate: string,
  endDate: string
) {
  if (record.dayDetails && record.dayDetails.length > 0) {
    return record.dayDetails.reduce((total, detail) => {
      if (detail.leaveDate < startDate || detail.leaveDate > endDate) {
        return total;
      }

      return total + toAmount(detail.quantity);
    }, 0);
  }

  const start = new Date(`${record.leaveStartDate ?? record.dateFiled}T00:00:00`);
  const end = new Date(
    `${record.leaveEndDate ?? record.leaveStartDate ?? record.dateFiled}T00:00:00`
  );
  const periodStart = new Date(`${startDate}T00:00:00`);
  const periodEnd = new Date(`${endDate}T00:00:00`);

  if (isAfter(start, periodEnd) || isBefore(end, periodStart)) {
    return 0;
  }

  const overlapStart = start > periodStart ? start : periodStart;
  const overlapEnd = end < periodEnd ? end : periodEnd;

  return eachDayOfInterval({ start: overlapStart, end: overlapEnd }).length;
}

function getLeaveTypeDisplayName(leave: {
  record: { leaveType: string | null };
  leaveType: typeof leaveTypes.$inferSelect | null;
}) {
  return (
    leave.leaveType?.name?.trim() ||
    leave.leaveType?.code?.trim() ||
    leave.record.leaveType?.trim() ||
    null
  );
}

function getLeaveTypeDescriptionSuffix(args: {
  leaves: Array<{
    record: {
      leaveStartDate: string | null;
      leaveEndDate: string | null;
      dateFiled: string;
      leaveType: string | null;
      dayDetails?: Array<Pick<typeof employeeLeaveRecordDays.$inferSelect, "leaveDate" | "quantity">>;
    };
    leaveType: typeof leaveTypes.$inferSelect | null;
    isPaid: boolean;
  }>;
  isPaid: boolean;
  periodStartDate: string;
  periodEndDate: string;
}) {
  const leaveTypeNames = [
    ...new Set(
      args.leaves
        .filter(
          (leave) =>
            leave.isPaid === args.isPaid &&
            countLeaveOverlapDays(
              leave.record,
              args.periodStartDate,
              args.periodEndDate
            ) > 0
        )
        .map(getLeaveTypeDisplayName)
        .filter((name): name is string => Boolean(name))
    ),
  ];

  return leaveTypeNames.length > 0 ? leaveTypeNames.join(", ") : null;
}

function appendLeaveTypeDescription(description: string, leaveTypeSuffix: string | null) {
  return leaveTypeSuffix ? `${description} - ${leaveTypeSuffix}` : description;
}

type ResolvedApprovedLeaveForPayroll = {
  record: typeof employeesLeaveRecords.$inferSelect & {
    leaveTypeLookup: typeof leaveTypes.$inferSelect | null;
    dayDetails?: Array<typeof employeeLeaveRecordDays.$inferSelect>;
  };
  leaveType: typeof leaveTypes.$inferSelect | null;
  isPaid: boolean;
  unresolved: boolean;
};

type LeavePayrollLineGroup = {
  accountCodeId: number | null;
  accountType: string | null;
  code: string;
  descriptionSuffix: string | null;
  days: number;
  taxable: boolean;
  month13thEligible: boolean;
};

function resolveLeavePayrollAccount(args: {
  leave: ResolvedApprovedLeaveForPayroll;
  accountCodes: Map<string, typeof accountCode.$inferSelect>;
}) {
  const mappedCode = getMappedLeavePayrollAccountCode({
    leaveType: args.leave.record.leaveType,
    leaveTypeLookup: args.leave.leaveType,
  });

  if (mappedCode) {
    const mappedAccount = args.accountCodes.get(mappedCode) ?? null;

    return {
      accountCodeId: mappedAccount?.id ?? null,
      accountType: mappedAccount?.accountType ?? null,
      code: mappedAccount?.accountCode ?? mappedCode,
      taxable: !(mappedAccount?.nonTaxable ?? false),
      month13thEligible: mappedAccount?.month13thPay ?? true,
    };
  }

  const fallbackAccount = getAccountCodeById(
    args.accountCodes,
    args.leave.leaveType?.accountCodeId
  );

  if (!fallbackAccount) return null;

  return {
    accountCodeId: fallbackAccount.id,
    accountType: fallbackAccount.accountType,
    code: fallbackAccount.accountCode,
    taxable: !fallbackAccount.nonTaxable,
    month13thEligible: fallbackAccount.month13thPay,
  };
}

function buildLeavePayrollLineGroups(args: {
  leaves: ResolvedApprovedLeaveForPayroll[];
  isPaid: boolean;
  approvedLeaveOverlapDays: Map<number, number>;
  accountCodes: Map<string, typeof accountCode.$inferSelect>;
  fallbackCode: string;
  fallbackDays: number;
  fallbackDescriptionSuffix: string | null;
  fallbackTaxable: boolean;
  fallbackMonth13thEligible: boolean;
}): LeavePayrollLineGroup[] {
  const groups = new Map<
    string,
    Omit<LeavePayrollLineGroup, "descriptionSuffix"> & { leaveNames: Set<string> }
  >();

  for (const leave of args.leaves) {
    if (leave.isPaid !== args.isPaid) continue;

    const days = args.approvedLeaveOverlapDays.get(leave.record.id) ?? 0;
    if (days <= 0) continue;

    const resolvedAccount = resolveLeavePayrollAccount({
      leave,
      accountCodes: args.accountCodes,
    });
    const code = resolvedAccount?.code ?? args.fallbackCode;
    const key = [
      resolvedAccount?.accountCodeId ?? "",
      resolvedAccount?.accountType ?? "",
      code,
      resolvedAccount?.taxable ?? args.fallbackTaxable,
      resolvedAccount?.month13thEligible ?? args.fallbackMonth13thEligible,
    ].join("|");
    const group =
      groups.get(key) ??
      {
        accountCodeId: resolvedAccount?.accountCodeId ?? null,
        accountType: resolvedAccount?.accountType ?? null,
        code,
        days: 0,
        taxable: resolvedAccount?.taxable ?? args.fallbackTaxable,
        month13thEligible:
          resolvedAccount?.month13thEligible ?? args.fallbackMonth13thEligible,
        leaveNames: new Set<string>(),
      };

    group.days = roundMoney(group.days + days);
    const leaveName = getLeaveTypeDisplayName(leave);
    if (leaveName) group.leaveNames.add(leaveName);
    groups.set(key, group);
  }

  if (groups.size === 0 && args.fallbackDays > 0) {
    return [
      {
        accountCodeId: null,
        accountType: null,
        code: args.fallbackCode,
        descriptionSuffix: args.fallbackDescriptionSuffix,
        days: args.fallbackDays,
        taxable: args.fallbackTaxable,
        month13thEligible: args.fallbackMonth13thEligible,
      },
    ];
  }

  return [...groups.values()]
    .map((group) => ({
      accountCodeId: group.accountCodeId,
      accountType: group.accountType,
      code: group.code,
      descriptionSuffix:
        group.leaveNames.size > 0 ? [...group.leaveNames].join(", ") : null,
      days: group.days,
      taxable: group.taxable,
      month13thEligible: group.month13thEligible,
    }))
    .sort((left, right) => left.code.localeCompare(right.code));
}

function getExpectedWorkingDaysWithResolvedSchedules({
  startDate,
  endDate,
  assignments,
  weeklyPatterns,
  legacyTimekeeping,
  holidays,
  dayTypeByDate,
}: {
  startDate: string;
  endDate: string;
  assignments: ShiftAssignmentRecord[];
  weeklyPatterns: WeeklyShiftPatternRecord[];
  legacyTimekeeping: typeof employeesTimekeeping.$inferSelect | null;
  holidays: Set<string>;
  dayTypeByDate?: Map<string, AttendanceDtrDayType>;
}) {
  return eachDayOfInterval({
    start: new Date(`${startDate}T00:00:00`),
    end: new Date(`${endDate}T00:00:00`),
  }).filter((currentDate) =>
    isExpectedWorkingDateWithResolvedSchedules({
      attendanceDate: format(currentDate, "yyyy-MM-dd"),
      assignments,
      weeklyPatterns,
      legacyTimekeeping,
      holidays,
      dayTypeByDate,
    })
  ).length;
}

function isExpectedWorkingDateWithResolvedSchedules({
  attendanceDate,
  assignments,
  weeklyPatterns,
  legacyTimekeeping,
  holidays,
  dayTypeByDate,
}: {
  attendanceDate: string;
  assignments: ShiftAssignmentRecord[];
  weeklyPatterns: WeeklyShiftPatternRecord[];
  legacyTimekeeping: typeof employeesTimekeeping.$inferSelect | null;
  holidays: Set<string>;
  dayTypeByDate?: Map<string, AttendanceDtrDayType>;
}) {
  const effectiveDayType = dayTypeByDate?.get(attendanceDate);

  if (
    effectiveDayType
      ? isAttendanceDtrNonWorkingDayType(effectiveDayType)
      : holidays.has(attendanceDate)
  ) {
    return false;
  }

  const resolvedSchedule = resolveEmployeeScheduleForDate({
    attendanceDate,
    assignments,
    weeklyPatterns,
    legacyTimekeeping,
  });

  return !isResolvedScheduleRestDay(resolvedSchedule) && resolvedSchedule.hoursPerDay > 0;
}

function isRecurringEntryActive(
  entry: typeof employeesRecurringEntries.$inferSelect,
  startDate: string,
  endDate: string
) {
  if (entry.status !== "Active") return false;
  if (entry.startDate && entry.startDate > endDate) return false;
  if (entry.endDate && entry.endDate < startDate) return false;
  return true;
}

function getCustomPayrollScheduleFlags(group: ContributionGroupWithFlags) {
  const flags = group.flags;
  return {
    always: flags?.scheduleAlways ?? true,
    endOfMonth: flags?.scheduleEndOfMonth ?? false,
    firstPayroll: flags?.scheduleFirstPayroll ?? false,
    secondPayroll: flags?.scheduleSecondPayroll ?? false,
    thirdPayroll: flags?.scheduleThirdPayroll ?? false,
    forthPayroll: flags?.scheduleForthPayroll ?? false,
  } satisfies ScheduleFlagsLike;
}

function distributeCustomFixedPayrollAmount(
  totalAmount: number,
  cycle: "A" | "B",
  flags?: ScheduleFlagsLike
) {
  if (!flags || flags.always) {
    return roundMoney(totalAmount);
  }

  return isScheduleApplicable(cycle, flags) ? roundMoney(totalAmount) : 0;
}

function getBasisAmount({
  basisOfComputation,
  basisValue,
  grossPay,
  regularPay,
  monthlyRate,
}: {
  basisOfComputation: string;
  basisValue: number;
  grossPay: number;
  regularPay: number;
  monthlyRate: number;
}) {
  if (basisOfComputation === "Gross Pay") return grossPay;
  if (basisOfComputation === "Actual Basic Pay") return regularPay;
  if (basisOfComputation === "Monthly Rate") return monthlyRate;
  if (basisOfComputation === "Fixed Monthly Salary") return basisValue;
  if (basisOfComputation === "Fixed Contribution") return basisValue;
  return grossPay;
}

function getCustomContributionBasis(args: {
  group: ContributionGroupWithFlags | undefined;
  grossPay: number;
  regularPay: number;
  monthlyCompensationBase: number;
}) {
  if (!args.group) {
    return undefined;
  }

  return getBasisAmount({
    basisOfComputation: args.group.basisOfComputation,
    basisValue: toAmount(args.group.basisValue),
    grossPay: args.grossPay,
    regularPay: args.regularPay,
    monthlyRate: args.monthlyCompensationBase,
  });
}

function summarizeAttendanceDays(
  summaries: Array<typeof attendanceDailySummaries.$inferSelect>,
  fallbackScheduledMinutesPerDay: number
) {
  let presentDays = 0;
  let paidLeaveDays = 0;
  let unpaidLeaveDays = 0;
  let lateMinutes = 0;
  let undertimeMinutes = 0;
  let regularMinutes = 0;
  let overtimeMinutes = 0;

  for (const summary of summaries) {
    const scheduledMinutes =
      summary.scheduledMinutes > 0
        ? summary.scheduledMinutes
        : fallbackScheduledMinutesPerDay > 0
          ? fallbackScheduledMinutesPerDay
          : 480;

    if (!summary.isRestDay && (summary.workedMinutes > 0 || summary.regularMinutes > 0)) {
      presentDays += Math.max(1, roundMoney(summary.regularMinutes / scheduledMinutes));
    }

    if (!summary.isRestDay && summary.regularMinutes > 0) {
      regularMinutes += summary.regularMinutes;
    }

    if (summary.paidLeaveMinutes > 0) {
      paidLeaveDays += roundMoney(summary.paidLeaveMinutes / scheduledMinutes);
    }

    if (summary.unpaidLeaveMinutes > 0) {
      unpaidLeaveDays += roundMoney(summary.unpaidLeaveMinutes / scheduledMinutes);
    }

    lateMinutes += summary.lateMinutes;
    undertimeMinutes += summary.undertimeMinutes;
    overtimeMinutes += summary.overtimeMinutes;
  }

  const roundedPresentDays = roundMoney(presentDays);

  return {
    presentDays: roundedPresentDays,
    paidLeaveDays: roundMoney(paidLeaveDays),
    unpaidLeaveDays: roundMoney(unpaidLeaveDays),
    lateMinutes,
    undertimeMinutes,
    workedMinutes: computeNetDtrWorkedMinutes({
      presentDays: roundedPresentDays,
      lateMinutes,
      undertimeMinutes,
    }),
    regularMinutes,
    overtimeMinutes,
  };
}

function summarizeLateUndertimeDeduction(args: {
  summaries: Array<typeof attendanceDailySummaries.$inferSelect>;
  dailyRate: number;
  fallbackHoursPerDay: number;
  lateMinutesOverride?: number | null;
  undertimeMinutesOverride?: number | null;
}) {
  let totalLateMinutes = 0;
  let totalUndertimeMinutes = 0;
  let totalMinutes = 0;
  let totalAmount = 0;
  const rateValues = new Set<string>();

  for (const summary of args.summaries) {
    totalLateMinutes += summary.lateMinutes;
    totalUndertimeMinutes += summary.undertimeMinutes;
  }

  const hasMinuteOverride =
    args.lateMinutesOverride != null || args.undertimeMinutesOverride != null;
  const effectiveLateMinutes = args.lateMinutesOverride ?? totalLateMinutes;
  const payrollTardinessMinutes =
    computePayrollTardinessMinutes(effectiveLateMinutes);
  const effectiveUndertimeMinutes =
    args.undertimeMinutesOverride ?? totalUndertimeMinutes;

  if (hasMinuteOverride) {
    totalMinutes = payrollTardinessMinutes + effectiveUndertimeMinutes;
    const hourlyRate =
      args.fallbackHoursPerDay > 0 ? args.dailyRate / args.fallbackHoursPerDay : 0;

    return {
      totalLateMinutes: payrollTardinessMinutes,
      totalUndertimeMinutes: effectiveUndertimeMinutes,
      totalMinutes,
      totalAmount: roundMoney((totalMinutes / 60) * hourlyRate),
      rate: hourlyRate > 0 ? hourlyRate : null,
    };
  }

  for (const summary of args.summaries) {
    const minutes = summary.lateMinutes + summary.undertimeMinutes;
    if (minutes <= 0) continue;

    const hoursPerDay =
      summary.scheduledMinutes > 0
        ? summary.scheduledMinutes / 60
        : args.fallbackHoursPerDay > 0
          ? args.fallbackHoursPerDay
          : 8;
    const hourlyRate = hoursPerDay > 0 ? args.dailyRate / hoursPerDay : 0;

    totalMinutes += minutes;
    totalAmount += (minutes / 60) * hourlyRate;
    rateValues.add(String(hourlyRate));
  }

  const extraLatePenaltyMinutes =
    computeAccumulatedLatePenaltyMinutes(totalLateMinutes);
  if (extraLatePenaltyMinutes > 0) {
    const penaltyHourlyRate =
      args.fallbackHoursPerDay > 0 ? args.dailyRate / args.fallbackHoursPerDay : 0;

    totalMinutes += extraLatePenaltyMinutes;
    totalAmount += (extraLatePenaltyMinutes / 60) * penaltyHourlyRate;
    if (penaltyHourlyRate > 0) rateValues.add(String(penaltyHourlyRate));
  }

  return {
    totalLateMinutes: computePayrollTardinessMinutes(totalLateMinutes),
    totalUndertimeMinutes,
    totalMinutes,
    totalAmount: roundMoney(totalAmount),
    rate: rateValues.size === 1 ? Number([...rateValues][0]) : null,
  };
}

function getDefaultOvertimeAccountCode(
  accountCodes: Map<string, typeof accountCode.$inferSelect>
) {
  return [...accountCodes.values()]
    .filter((item) => item.accountType === "Overtime")
    .sort((left, right) => left.accountCode.localeCompare(right.accountCode))[0] ?? null;
}

function buildAttendanceRegularOvertimeLine(args: {
  accountCodes: Map<string, typeof accountCode.$inferSelect>;
  overtimeMinutes: number;
  payComputationMode: PayrollComputationMode;
  hourlyRate: number;
  sourceTable: PayrollLineDraft["sourceTable"];
}) {
  const quantityMinutes = Math.max(0, args.overtimeMinutes);
  if (quantityMinutes <= 0) return null;

  const overtimeAccount = getDefaultOvertimeAccountCode(args.accountCodes);
  if (!overtimeAccount) {
    throw new Error(
      "Create an Overtime Account Code before computing Regular Overtime from DTR."
    );
  }

  const rateContext = {
    payComputationMode: args.payComputationMode,
    hourlyRate: args.hourlyRate,
  };
  const multiplier = getManualPayrollAccountRateMultiplier({
    account: overtimeAccount,
    rateContext,
  });
  const multiplierField =
    args.payComputationMode === "Monthly Rate" ? "Monthly Rate" : "Daily Rate";

  if (multiplier <= 0) {
    throw new Error(
      `Set a ${multiplierField} multiplier greater than zero for Overtime Account Code ${overtimeAccount.accountCode}.`
    );
  }

  if (args.hourlyRate <= 0) {
    throw new Error(
      "Cannot compute Regular Overtime because the employee hourly salary rate is zero."
    );
  }

  const quantityHours = roundMoney(quantityMinutes / 60);
  const overtimeRate = roundMoney(args.hourlyRate * multiplier);
  const amount = roundMoney(quantityHours * overtimeRate);
  if (amount <= 0) return null;

  return {
    lineType: "Earning",
    code: overtimeAccount.accountCode,
    description: "Regular Overtime",
    amount,
    quantity: quantityHours,
    rate: overtimeRate,
    taxable: !overtimeAccount.nonTaxable,
    month13thEligible: overtimeAccount.month13thPay,
    sourceTable: args.sourceTable,
  } satisfies PayrollLineDraft;
}

function buildPayrollExceptionLines(args: {
  attendanceByDate: Map<string, typeof attendanceDailySummaries.$inferSelect>;
  dayTypeByDate: Map<string, AttendanceDtrDayType>;
  exceptionRows: Array<typeof employeePayrollExceptionRows.$inferSelect>;
  overtimeRuleRows: Array<typeof overtimeRules.$inferSelect>;
  dailyRate: number;
  payComputationMode: PayrollComputationMode;
  hourlyRate: number;
  fallbackHoursPerDay: number;
  fallbackMinutesPerDay: number;
  usePerDayPolicyRates?: boolean;
  accountCodes: Map<string, typeof accountCode.$inferSelect>;
}) {
  const lines: PayrollLineDraft[] = [];
  const accountCodesById = new Map(
    [...args.accountCodes.values()].map((item) => [item.id, item] as const)
  );

  for (const row of args.exceptionRows) {
    const summary = args.attendanceByDate.get(row.attendanceDate);
    const accountType = isPayrollExceptionAccountType(row.accountTypeSnapshot)
      ? row.accountTypeSnapshot
      : row.exceptionType === "OVERTIME"
        ? "Overtime"
        : null;
    const mappedAccount =
      (row.accountCodeId != null ? accountCodesById.get(row.accountCodeId) : null) ??
      args.accountCodes.get(row.accountCodeSnapshot) ??
      null;
    const isRestDay = summary?.isRestDay ?? false;
    const effectiveDayType = resolvePayrollExceptionPreviewDayType({
      accountType,
      savedDayType: row.dayType as AttendanceDtrDayType | null,
      fallbackDayType: args.dayTypeByDate.get(row.attendanceDate) ?? null,
      isRestDay,
    });
    const preview = computePayrollExceptionPreview({
      attendanceDate: row.attendanceDate,
      accountCode: row.accountCodeSnapshot,
      accountType,
      accountDescription: row.accountDescriptionSnapshot,
      overtimeCategory: row.overtimeCategory,
      quantityMinutes: row.quantityMinutes,
      amountOverride: row.amountOverride,
      scheduledMinutes: summary?.scheduledMinutes ?? args.fallbackMinutesPerDay,
      dailyRate: args.dailyRate,
      payComputationMode: args.payComputationMode,
      hourlyRate: args.usePerDayPolicyRates && summary && row.remarks?.includes("Explicit shift day") ? args.dailyRate/(summary.calculationPolicy==="eight_hour_day"?8:summary.scheduledMinutes>0?summary.scheduledMinutes/60:args.fallbackHoursPerDay) : args.hourlyRate,
      accountDailyRate: mappedAccount?.dailyRate ?? null,
      accountMonthlyRate: mappedAccount?.monthlyRate ?? null,
      fallbackHoursPerDay: args.fallbackHoursPerDay,
      fallbackMinutesPerDay: args.fallbackMinutesPerDay,
      overtimeRules: args.overtimeRuleRows,
      nonTaxable: row.accountNonTaxableSnapshot,
      month13thPay: row.accountMonth13thPaySnapshot,
      dayType: effectiveDayType,
      isRestDay,
      dtrOverrideSource: row.dtrOverrideSource,
    });
    if(summary?.calculationPolicy==="eight_hour_day" && row.dtrOverrideSource==="DTR_WORKED" && row.remarks?.includes("Explicit shift day") && row.amountOverride==null && !preview.error) {
      const multiplier=getManualPayrollAccountRateMultiplier({account:{accountType,dailyRate:mappedAccount?.dailyRate,monthlyRate:mappedAccount?.monthlyRate},rateContext:{payComputationMode:args.payComputationMode,hourlyRate:args.dailyRate/8}});
      preview.amount=roundMoney((row.quantityMinutes??0)/60*(args.dailyRate/8)*multiplier);
    }
    if(summary?.calculationPolicy==="eight_hour_day" && row.dtrOverrideSource==="DTR_REGULAR_OVERTIME" && row.remarks?.includes("Explicit shift day") && row.amountOverride==null) {
      const rule=findMatchingOvertimeRule(args.overtimeRuleRows,row.overtimeCategory??"REGULAR_DAY",row.quantityMinutes??0);
      const compensation=rule?computeOvertimeCompensation({approvedMinutes:row.quantityMinutes??0,dailyRate:args.dailyRate,scheduledMinutes:summary.scheduledMinutes,fallbackHoursPerDay:8,calculationPolicy:"eight_hour_day",rateMultiplier:rule.rateMultiplier}):null;
      preview.amount=compensation?.amount??0;preview.rate=compensation?.overtimeRate??null;preview.error=null;
    }

    if (preview.error) {
      throw new Error(`${preview.error} (${row.accountCodeSnapshot})`);
    }

    const hasQuantity = preview.quantity != null && preview.quantity > 0;
    const preserveZeroAmountUnpaidLeave =
      accountType === "Unpaid Leaves/Absences" && hasQuantity;
    const preserveZeroAmountDtrQuantityOnly =
      isPayrollExceptionDtrQuantityOnlyDeductionSource(row.dtrOverrideSource) &&
      hasQuantity;
    if (
      preview.amount <= 0 &&
      !preserveZeroAmountUnpaidLeave &&
      !preserveZeroAmountDtrQuantityOnly
    ) {
      continue;
    }

    lines.push({
      accountCodeId: row.accountCodeId,
      accountType,
      lineType: preview.lineType,
      code: preview.code,
      description: preview.description,
      amount: preview.amount,
      quantity: preview.quantity,
      rate: preview.rate,
      taxable: preview.taxable,
      month13thEligible: preview.month13thEligible,
      sourceTable: "employee_payroll_exception_rows",
      sourceId: row.id,
    });
  }

  return lines;
}

function getAccountCodeById(
  accountCodes: Map<string, typeof accountCode.$inferSelect>,
  accountCodeId: number | null | undefined
) {
  if (accountCodeId == null) return null;

  for (const item of accountCodes.values()) {
    if (item.id === accountCodeId) return item;
  }

  return null;
}

function getPayrollLineAccountCode(
  line: PayrollLineDraft,
  accountCodes: Map<string, typeof accountCode.$inferSelect>
) {
  return (
    getAccountCodeById(accountCodes, line.accountCodeId) ??
    accountCodes.get(line.code) ??
    null
  );
}

function resolvePayrollLineBirMetadata(
  line: PayrollLineDraft,
  accountCodes: Map<string, typeof accountCode.$inferSelect>
) {
  const account = getPayrollLineAccountCode(line, accountCodes);
  const category =
    line.birTaxCategory ??
    account?.birTaxCategory ??
    inferBirTaxCategory({
      lineType: line.lineType,
      accountType: line.accountType ?? account?.accountType ?? null,
      code: line.code,
      amount: line.amount,
      taxable: line.taxable,
      nonTaxable: account?.nonTaxable ?? line.taxable === false,
      deminimis: account?.deminimis ?? false,
    });

  return {
    birTaxCategory: category,
    birDeMinimisType:
      category === "DeMinimis"
        ? line.birDeMinimisType ?? account?.birDeMinimisType ?? null
        : null,
  };
}

function buildLoanDeductionLine(args: {
  installment: LoanInstallmentWithLoan;
  accountCodes: Map<string, typeof accountCode.$inferSelect>;
}): PayrollLineDraft | null {
  const { installment } = args;
  const amount = roundMoney(toAmount(installment.scheduledAmount));
  if (amount <= 0) return null;

  const loanAccount = getAccountCodeById(
    args.accountCodes,
    installment.loan.accountCodeId
  );
  const code = loanAccount?.accountCode.trim() || "LOAN";
  const description = loanAccount?.description?.trim() || code;
  const isLoanAccount = loanAccount?.accountType === "Loan";

  return {
    accountCodeId: loanAccount?.id ?? null,
    accountType: loanAccount?.accountType ?? null,
    lineType: "Deduction",
    code,
    description,
    amount,
    taxable: false,
    month13thEligible: false,
    loanRefNo: isLoanAccount ? installment.loan.loanReferenceNumber : null,
    sourceTable: "loan_installments",
    sourceId: installment.id,
  };
}

async function loadCustomPayrollMap(customPayrollIds: number[], database: DbClient = db) {
  if (customPayrollIds.length === 0) {
    return new Map<number, { id: number; code: string; groups: ContributionGroupWithFlags[] }>();
  }

  const definitions = await database.query.customPayrollDefinitions.findMany({
    where: inArray(customPayrollDefinitions.id, customPayrollIds),
    with: {
      contributionGroups: {
        with: {
          flags: true,
        },
      },
    },
  });

  return new Map(
    definitions.map((definition) => [
      definition.id,
      {
        id: definition.id,
        code: definition.code,
        groups: definition.contributionGroups as ContributionGroupWithFlags[],
      },
    ])
  );
}

async function getPriorCycleTaxContext(
  period: typeof payrollPeriods.$inferSelect,
  employeeId: string
) {
  if (period.cycle !== "B") {
    return { previousTaxable: 0, previousTaxWithheld: 0 };
  }

  const priorPeriodCode = `${period.year}-${String(period.month).padStart(2, "0")}-A`;

  const previousRunEmployee = await db
    .select({
      taxablePay: payrollRunEmployees.taxablePay,
      id: payrollRunEmployees.id,
    })
    .from(payrollRunEmployees)
    .innerJoin(payrollRuns, eq(payrollRunEmployees.payrollRunId, payrollRuns.id))
    .innerJoin(payrollPeriods, eq(payrollRuns.payrollPeriodId, payrollPeriods.id))
    .where(
      and(
        eq(payrollRunEmployees.employeeId, employeeId),
        eq(payrollPeriods.code, priorPeriodCode),
        ne(payrollRuns.status, "Void")
      )
    )
    .orderBy(desc(payrollRuns.createdAt))
    .limit(1);

  const priorEmployee = previousRunEmployee[0];
  if (!priorEmployee) {
    return { previousTaxable: 0, previousTaxWithheld: 0 };
  }

  const [previousTax] = await db
    .select({
      amount: payrollRunLines.amount,
    })
    .from(payrollRunLines)
    .where(
      and(
        eq(payrollRunLines.payrollRunEmployeeId, priorEmployee.id),
        eq(payrollRunLines.code, "TAX")
      )
    )
    .limit(1);

  return {
    previousTaxable: toAmount(priorEmployee.taxablePay),
    previousTaxWithheld: toAmount(previousTax?.amount),
  };
}

type PriorCycleTaxContext = { previousTaxable: number; previousTaxWithheld: number };

function emptyBirYearToDateContext(): BirYearToDateTaxContext {
  return {
    priorTaxableCompensation: 0,
    priorTaxWithheld: 0,
    thirteenthMonthOtherBenefits: 0,
    deMinimisByType: {},
  };
}

async function batchLoadPriorCycleTaxContext(
  period: typeof payrollPeriods.$inferSelect,
  employeeIds: string[],
  database: DbClient = db
): Promise<Map<string, PriorCycleTaxContext>> {
  const result = new Map<string, PriorCycleTaxContext>();
  if (period.cycle !== "B" || employeeIds.length === 0) return result;

  const priorPeriodCode = `${period.year}-${String(period.month).padStart(2, "0")}-A`;

  // Single query for all employees' prior-cycle run records
  const priorRunRows = await database
    .select({
      employeeId: payrollRunEmployees.employeeId,
      taxablePay: payrollRunEmployees.taxablePay,
      runEmployeeId: payrollRunEmployees.id,
      runCreatedAt: payrollRuns.createdAt,
    })
    .from(payrollRunEmployees)
    .innerJoin(payrollRuns, eq(payrollRunEmployees.payrollRunId, payrollRuns.id))
    .innerJoin(payrollPeriods, eq(payrollRuns.payrollPeriodId, payrollPeriods.id))
    .where(
      and(
        inArray(payrollRunEmployees.employeeId, employeeIds),
        eq(payrollPeriods.code, priorPeriodCode),
        ne(payrollRuns.status, "Void")
      )
    )
    .orderBy(desc(payrollRuns.createdAt));

  // Keep only the latest run per employee (rows are already ordered by createdAt desc)
  const latestByEmployee = new Map<string, typeof priorRunRows[number]>();
  for (const row of priorRunRows) {
    if (!latestByEmployee.has(row.employeeId)) {
      latestByEmployee.set(row.employeeId, row);
    }
  }

  const runEmployeeIds = [...latestByEmployee.values()].map((r) => r.runEmployeeId);
  if (runEmployeeIds.length === 0) return result;

  // Single query for TAX lines across all prior-cycle run employees
  const taxLines = await database
    .select({
      payrollRunEmployeeId: payrollRunLines.payrollRunEmployeeId,
      amount: payrollRunLines.amount,
    })
    .from(payrollRunLines)
    .where(
      and(
        inArray(payrollRunLines.payrollRunEmployeeId, runEmployeeIds),
        eq(payrollRunLines.code, "TAX")
      )
    );

  const taxByRunEmployeeId = new Map(taxLines.map((t) => [t.payrollRunEmployeeId, t]));

  for (const [employeeId, row] of latestByEmployee) {
    const tax = taxByRunEmployeeId.get(row.runEmployeeId);
    result.set(employeeId, {
      previousTaxable: toAmount(row.taxablePay),
      previousTaxWithheld: toAmount(tax?.amount),
    });
  }

  return result;
}

async function batchLoadBirYearToDateTaxContext(
  period: typeof payrollPeriods.$inferSelect,
  employeeIds: string[],
  database: DbClient = db
): Promise<Map<string, BirYearToDateTaxContext>> {
  const result = new Map<string, BirYearToDateTaxContext>();
  if (employeeIds.length === 0) return result;

  const priorRunRows = await database
    .select({
      employeeId: payrollRunEmployees.employeeId,
      taxablePay: payrollRunEmployees.taxablePay,
      runEmployeeId: payrollRunEmployees.id,
      periodId: payrollPeriods.id,
      runCreatedAt: payrollRuns.createdAt,
    })
    .from(payrollRunEmployees)
    .innerJoin(payrollRuns, eq(payrollRunEmployees.payrollRunId, payrollRuns.id))
    .innerJoin(payrollPeriods, eq(payrollRuns.payrollPeriodId, payrollPeriods.id))
    .where(
      and(
        inArray(payrollRunEmployees.employeeId, employeeIds),
        eq(payrollPeriods.year, period.year),
        lt(payrollPeriods.startDate, period.startDate),
        ne(payrollRuns.status, "Void")
      )
    )
    .orderBy(desc(payrollRuns.createdAt));

  const latestByEmployeePeriod = new Map<string, typeof priorRunRows[number]>();
  for (const row of priorRunRows) {
    const key = `${row.employeeId}:${row.periodId}`;
    if (!latestByEmployeePeriod.has(key)) {
      latestByEmployeePeriod.set(key, row);
    }
  }

  const latestRows = [...latestByEmployeePeriod.values()];
  const runEmployeeIds = latestRows.map((row) => row.runEmployeeId);
  if (runEmployeeIds.length === 0) return result;

  const priorLines = await database
    .select({
      payrollRunEmployeeId: payrollRunLines.payrollRunEmployeeId,
      lineType: payrollRunLines.lineType,
      accountType: sql<string | null>`NULL`,
      code: payrollRunLines.code,
      amount: payrollRunLines.amount,
      taxable: payrollRunLines.taxable,
      month13thEligible: payrollRunLines.month13thEligible,
      birTaxCategory: payrollRunLines.birTaxCategory,
      birDeMinimisType: payrollRunLines.birDeMinimisType,
    })
    .from(payrollRunLines)
    .where(inArray(payrollRunLines.payrollRunEmployeeId, runEmployeeIds));

  const linesByRunEmployee = new Map<string, typeof priorLines>();
  for (const line of priorLines) {
    const current = linesByRunEmployee.get(line.payrollRunEmployeeId) ?? [];
    current.push(line);
    linesByRunEmployee.set(line.payrollRunEmployeeId, current);
  }

  for (const row of latestRows) {
    const context = result.get(row.employeeId) ?? emptyBirYearToDateContext();
    context.priorTaxableCompensation = roundMoney(
      context.priorTaxableCompensation + toAmount(row.taxablePay)
    );

    const lines = linesByRunEmployee.get(row.runEmployeeId) ?? [];
    context.priorTaxWithheld = roundMoney(
      context.priorTaxWithheld +
        lines
          .filter((line) => line.code.toUpperCase() === "TAX")
          .reduce((total, line) => total + toAmount(line.amount), 0)
    );

    const buckets = collectBirGrossBuckets(lines);
    context.thirteenthMonthOtherBenefits = roundMoney(
      context.thirteenthMonthOtherBenefits +
        buckets.thirteenthMonthOtherBenefits
    );

    for (const [type, amount] of Object.entries(buckets.deMinimisByType)) {
      const birType = type as BirDeMinimisType;
      context.deMinimisByType[birType] = roundMoney(
        (context.deMinimisByType[birType] ?? 0) + toAmount(amount)
      );
    }

    result.set(row.employeeId, context);
  }

  return result;
}

export async function computeEmployeePayroll({
  employee,
  resolvedSalary,
  period,
  holidays,
  shiftAssignments,
  weeklyPatterns,
  attendance,
  attendancePeriodOverride,
  attendanceStatusOverridesByDate,
  attendanceDayTypeOverridesByDate,
  calendarDayTypeByDate,
  payrollExceptionRows,
  overtimeRuleRows,
  approvedLeaves,
  leaveTypesByCode,
  recurringEntries,
  dueInstallments,
  accountCodes,
  customPayrollMap,
  statutoryBundle,
  statutoryRules,
  priorCycleTaxContext,
  birYearToDateTaxContext,
  monthlyOnce = false,
}: {
  monthlyOnce?: boolean;
  employee: EmployeeRecord;
  resolvedSalary: ResolvedSalaryForPeriod;
  period: typeof payrollPeriods.$inferSelect;
  holidays: Set<string>;
  shiftAssignments: ShiftAssignmentRecord[];
  weeklyPatterns: WeeklyShiftPatternRecord[];
  attendance: Array<typeof attendanceDailySummaries.$inferSelect>;
  attendancePeriodOverride?: typeof employeeAttendancePeriodOverrides.$inferSelect | null;
  attendanceStatusOverridesByDate: Map<string, AttendanceDtrManualStatus>;
  attendanceDayTypeOverridesByDate: Map<string, AttendanceDtrDayType>;
  calendarDayTypeByDate: Map<string, AttendanceDtrDayType>;
  payrollExceptionRows: Array<typeof employeePayrollExceptionRows.$inferSelect>;
  overtimeRuleRows: Array<typeof overtimeRules.$inferSelect>;
  approvedLeaves: Array<
    typeof employeesLeaveRecords.$inferSelect & {
      leaveTypeLookup: typeof leaveTypes.$inferSelect | null;
      dayDetails?: Array<typeof employeeLeaveRecordDays.$inferSelect>;
    }
  >;
  leaveTypesByCode: Map<string, typeof leaveTypes.$inferSelect>;
  recurringEntries: Array<typeof employeesRecurringEntries.$inferSelect>;
  dueInstallments: LoanInstallmentWithLoan[];
  accountCodes: Map<string, typeof accountCode.$inferSelect>;
  customPayrollMap: Map<number, { id: number; code: string; groups: ContributionGroupWithFlags[] }>;
  statutoryBundle: ActiveStatutoryRuleBundle;
  statutoryRules?: StatutoryCalculationRules;
  priorCycleTaxContext?: Map<string, PriorCycleTaxContext>;
  birYearToDateTaxContext?: Map<string, BirYearToDateTaxContext>;
}): Promise<EmployeePayrollComputation> {
  const salary = resolvedSalary.salary ?? (employee.salary ?? undefined);
  const primaryResolvedSchedule = getPrimaryResolvedScheduleForPeriod({
    assignments: shiftAssignments,
    weeklyPatterns,
    legacyTimekeeping: employee.timekeeping ?? null,
    startDate: period.startDate,
    endDate: period.endDate,
  });
  const hoursPerDay = getHoursPerDay({
    hoursPerDay: primaryResolvedSchedule.hoursPerDay,
    timekeeping: employee.timekeeping,
  });
  const scheduledMinutesPerDay = Math.round(hoursPerDay * 60);
  const dailyRate = getDailyRate(salary);
  const monthlyRate = toAmount(salary?.monthlyRate);
  const monthlyAllowance = toAmount(salary?.monthlyAllowance);
  const dailyAllowance = toAmount(salary?.dailyAllowance);
  const cola = toAmount(salary?.cola);
  const attendanceByDate = new Map(
    attendance.map((summary) => [summary.attendanceDate, summary])
  );
  const periodDates = eachDayOfInterval({
    start: new Date(`${period.startDate}T00:00:00`),
    end: new Date(`${period.endDate}T00:00:00`),
  }).map((currentDate) => format(currentDate, "yyyy-MM-dd"));
  const effectiveDayTypeByDate = new Map<string, AttendanceDtrDayType>();

  for (const attendanceDate of periodDates) {
    const effectiveDayType =
      attendanceDayTypeOverridesByDate.get(attendanceDate) ??
      calendarDayTypeByDate.get(attendanceDate) ??
      "Regular Day";

    effectiveDayTypeByDate.set(attendanceDate, effectiveDayType);
  }

  for (const attendanceDate of attendanceStatusOverridesByDate.keys()) {
    if (attendanceByDate.has(attendanceDate)) continue;

    attendanceByDate.set(attendanceDate, {
      calculationPolicy: resolveEmployeeScheduleForDate({attendanceDate,assignments:shiftAssignments,weeklyPatterns,legacyTimekeeping:employee.timekeeping??null}).shiftWindow.calculationPolicy ?? "legacy",
      id: `manual-${employee.id}-${attendanceDate}`,
      employeeId: employee.id,
      shiftAssignmentId: null,
      sourceBatchId: null,
      attendanceDate,
      firstInAt: null,
      lastOutAt: null,
      scheduledInTime: null,
      scheduledOutTime: null,
      scheduledMinutes: scheduledMinutesPerDay,
      workedMinutes: 0,
      regularMinutes: 0,
      lateMinutes: 0,
      undertimeMinutes: 0,
      overtimeMinutes: 0,
      nightMinutes: 0,
      paidLeaveMinutes: 0,
      unpaidLeaveMinutes: 0,
      absentMinutes: scheduledMinutesPerDay,
      isRestDay: false,
      anomalyFlags: "NO_LOGS",
      remarks: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  }
  const effectiveAttendance = [...attendanceByDate.values()].map((summary) =>
    applyAttendanceDtrEffectiveStatus(
      summary,
      attendanceStatusOverridesByDate.get(summary.attendanceDate) ?? null
    )
  );
  const effectiveAttendanceByDate = new Map(
    effectiveAttendance.map((summary) => [summary.attendanceDate, summary] as const)
  );

  const periodOverride = normalizeAttendanceDtrPeriodOverride(attendancePeriodOverride);
  const attendanceSummary = summarizeAttendanceDays(
    effectiveAttendance,
    scheduledMinutesPerDay
  );
  const lateUndertimeSummary = summarizeLateUndertimeDeduction({
    summaries: effectiveAttendance,
    dailyRate,
    fallbackHoursPerDay: hoursPerDay,
    lateMinutesOverride: periodOverride.lateMinutes,
    undertimeMinutesOverride: periodOverride.undertimeMinutes,
  });
  const resolvedApprovedLeaves = approvedLeaves.map((record) => ({
    record,
    ...resolveLeavePayStatus(record, leaveTypesByCode),
  }));
  // Cache overlap days per leave record — same period bounds for all, avoid repeated eachDayOfInterval calls
  const approvedLeaveOverlapDays = new Map(
    resolvedApprovedLeaves.map(l => [l.record.id, countLeaveOverlapDays(l.record, period.startDate, period.endDate)])
  );
  const unresolvedLeaveCount = resolvedApprovedLeaves.filter(
    (leave) => leave.unresolved
  ).length;
  const paidLeaveDaysFromRecords = resolvedApprovedLeaves
    .filter((leave) => leave.isPaid)
    .reduce(
      (total, leave) => total + (approvedLeaveOverlapDays.get(leave.record.id) ?? 0),
      0
    );
  const unpaidLeaveDaysFromRecords = resolvedApprovedLeaves
    .filter((leave) => !leave.isPaid)
    .reduce(
      (total, leave) => total + (approvedLeaveOverlapDays.get(leave.record.id) ?? 0),
      0
    );
  const paidLeaveTypeDescription = getLeaveTypeDescriptionSuffix({
    leaves: resolvedApprovedLeaves,
    isPaid: true,
    periodStartDate: period.startDate,
    periodEndDate: period.endDate,
  });
  const unpaidLeaveTypeDescription = getLeaveTypeDescriptionSuffix({
    leaves: resolvedApprovedLeaves,
    isPaid: false,
    periodStartDate: period.startDate,
    periodEndDate: period.endDate,
  });

  const computedExpectedWorkingDays = getExpectedWorkingDaysWithResolvedSchedules({
    startDate: period.startDate,
    endDate: period.endDate,
    assignments: shiftAssignments,
    weeklyPatterns,
    legacyTimekeeping: employee.timekeeping ?? null,
    holidays,
    dayTypeByDate: effectiveDayTypeByDate,
  });
  const manualRestDayWorkingDateCount = [
    ...attendanceStatusOverridesByDate.entries(),
  ].filter(
    ([attendanceDate, status]) =>
      (status === "Rest Day" || status === "Rest Day Work") &&
      isExpectedWorkingDateWithResolvedSchedules({
        attendanceDate,
        assignments: shiftAssignments,
        weeklyPatterns,
        legacyTimekeeping: employee.timekeeping ?? null,
        holidays,
        dayTypeByDate: effectiveDayTypeByDate,
      })
  ).length;
  const expectedWorkingDays = Math.max(
    0,
    computedExpectedWorkingDays - manualRestDayWorkingDateCount
  );
  const presentDays = periodOverride.presentDays ?? attendanceSummary.presentDays;
  const regularOvertimeMinutes =
    periodOverride.overtimeMinutes ?? effectiveAttendance.filter(row=>row.calculationPolicy!=="eight_hour_day").reduce((sum,row)=>sum+row.overtimeMinutes,0);
  const effectiveLateMinutes =
    periodOverride.lateMinutes ?? attendanceSummary.lateMinutes;
  const effectiveUndertimeMinutes =
    periodOverride.undertimeMinutes ?? attendanceSummary.undertimeMinutes;
  const partialOverstatement=effectiveAttendance.filter(row=>normalizeAttendanceDtrAnomalyFlags(row.anomalyFlags).includes("PARTIAL_VALID_WORK")).reduce((total,row)=>total+Math.max(0,480-row.lateMinutes-row.undertimeMinutes-row.regularMinutes),0);
  const hasExplicitPolicy = effectiveAttendance.some(row=>row.calculationPolicy==="eight_hour_day");
  if(hasExplicitPolicy && [periodOverride.workedMinutes,periodOverride.lateMinutes,periodOverride.undertimeMinutes,periodOverride.overtimeMinutes].some(value=>value!=null)) throw new PayrollValidationError("This period uses explicit shift definitions. Clear whole-period time overrides and review affected employee-days so normal pay and approved overtime retain their daily policy.");
  const perDayPolicyPay = computePolicyAttendancePay(effectiveAttendance,dailyRate,hoursPerDay);
  const effectiveWorkedMinutes = hasExplicitPolicy ? Math.max(0,periodOverride.workedMinutes ?? perDayPolicyPay.minutes + attendanceSummary.lateMinutes + attendanceSummary.undertimeMinutes - effectiveLateMinutes - effectiveUndertimeMinutes) : Math.max(0,computeNetDtrWorkedMinutes({
    presentDays: attendanceSummary.presentDays,
    lateMinutes: effectiveLateMinutes,
    undertimeMinutes: effectiveUndertimeMinutes,
    workedMinutesOverride: periodOverride.workedMinutes,
  })-(periodOverride.workedMinutes==null?partialOverstatement:0));
  const hasPeriodMinuteOverride = periodOverride.workedMinutes!=null || periodOverride.lateMinutes!=null || periodOverride.undertimeMinutes!=null;
  const regularPayMinutes = Math.max(0, hasExplicitPolicy && !hasPeriodMinuteOverride ? perDayPolicyPay.minutes : effectiveWorkedMinutes);
  const regularPayHours = roundMoney(regularPayMinutes / 60);
  const hourlyRate = hasExplicitPolicy && perDayPolicyPay.minutes>0 ? perDayPolicyPay.amount/(perDayPolicyPay.minutes/60) : primaryResolvedSchedule.shiftWindow.calculationPolicy==="eight_hour_day" ? dailyRate/8 : hoursPerDay > 0 ? dailyRate / hoursPerDay : 0;
  const useRecordBackedLeaveDays = resolvedApprovedLeaves.length > 0;
  const paidLeaveDays = roundMoney(
    useRecordBackedLeaveDays ? paidLeaveDaysFromRecords : attendanceSummary.paidLeaveDays
  );
  const unpaidLeaveDays = roundMoney(
    useRecordBackedLeaveDays
      ? unpaidLeaveDaysFromRecords
      : attendanceSummary.unpaidLeaveDays
  );
  const derivedAbsentDays = Math.max(
    0,
    roundMoney(expectedWorkingDays - presentDays - paidLeaveDays - unpaidLeaveDays)
  );

  const lines: PayrollLineDraft[] = [];
  if (resolvedSalary.adjustmentId != null) {
    lines.push({
      lineType: "Information",
      code: "SAL-ADJ",
      description:
        resolvedSalary.adjustmentMode === "OnePeriodOverride"
          ? "Salary Adjustment Applied (One-Period Override)"
          : resolvedSalary.adjustmentMode === "MultiPeriodOverride"
            ? "Salary Adjustment Applied (Multi-Period Override)"
            : "Salary Adjustment Applied (Forward Effective)",
      amount: 0,
      sourceTable: "employee_salary_changes",
      sourceId: String(resolvedSalary.adjustmentId),
    });
  }
  const isMonthlyEmployee = monthlyRate > 0;
  const ignoreDtrForMonthlyRate =
    isMonthlyEmployee && (monthlyOnce || salary?.ignoreDtrForMonthlyRate === true);
  const ignoreContributionDeduction =
    salary?.ignoreContributionDeduction === true;
  const regularPayLineAmount = isMonthlyEmployee
    ? roundMoney(monthlyRate / (monthlyOnce?1:2))
    : hasExplicitPolicy && !hasPeriodMinuteOverride ? perDayPolicyPay.amount : roundMoney(regularPayHours * hourlyRate);
  const paidLeavePay = isMonthlyEmployee
    ? 0
    : roundMoney(dailyRate * paidLeaveDays);
  const regularPay = isMonthlyEmployee
    ? regularPayLineAmount
    : roundMoney(regularPayLineAmount + paidLeavePay);
  const payComputationMode: PayrollComputationMode = isMonthlyEmployee
    ? "Monthly Rate"
    : "Daily Rate";
  const paidLeaveLineGroups = buildLeavePayrollLineGroups({
    leaves: resolvedApprovedLeaves,
    isPaid: true,
    approvedLeaveOverlapDays,
    accountCodes,
    fallbackCode: "P-LEAVE",
    fallbackDays: paidLeaveDays,
    fallbackDescriptionSuffix: paidLeaveTypeDescription,
    fallbackTaxable: true,
    fallbackMonth13thEligible: true,
  });
  const unpaidLeaveLineGroups = buildLeavePayrollLineGroups({
    leaves: resolvedApprovedLeaves,
    isPaid: false,
    approvedLeaveOverlapDays,
    accountCodes,
    fallbackCode: "U-LEAVE",
    fallbackDays: unpaidLeaveDays,
    fallbackDescriptionSuffix: unpaidLeaveTypeDescription,
    fallbackTaxable: false,
    fallbackMonth13thEligible: false,
  });
  const payrollExceptionRowsForPay = monthlyOnce?payrollExceptionRows.filter(row=>!row.dtrOverrideSource):payrollExceptionRows;
  const hasGeneratedWorkedRow = payrollExceptionRowsForPay.some(
    (row) => row.dtrOverrideSource === "DTR_WORKED"
  );
  const hasGeneratedRegularOvertimeRow = payrollExceptionRowsForPay.some(
    (row) => row.dtrOverrideSource === "DTR_REGULAR_OVERTIME"
  );
  const hasGeneratedTardinessRow = payrollExceptionRowsForPay.some(
    (row) => row.dtrOverrideSource === "DTR_TARDINESS"
  );
  const hasGeneratedUndertimeRow = payrollExceptionRowsForPay.some(
    (row) => row.dtrOverrideSource === "DTR_UNDERTIME"
  );

  if (regularPayLineAmount > 0 && !hasGeneratedWorkedRow) {
    lines.push({
      lineType: "Earning",
      code: "REG",
      description: isMonthlyEmployee
        ? "Regular Pay"
        : "Regular Pay (Worked Hours)",
      amount: regularPayLineAmount,
      quantity: isMonthlyEmployee ? 1 : regularPayHours,
      rate: isMonthlyEmployee ? monthlyRate : hourlyRate,
      taxable: true,
      month13thEligible: true,
      sourceTable: isMonthlyEmployee ? null : "attendance_daily_summaries",
    });
  }

  if (
    !ignoreDtrForMonthlyRate &&
    regularOvertimeMinutes > 0 &&
    !hasGeneratedRegularOvertimeRow
  ) {
    const regularOvertimeLine = buildAttendanceRegularOvertimeLine({
      accountCodes,
      overtimeMinutes: regularOvertimeMinutes,
      payComputationMode,
      hourlyRate,
      sourceTable:
        periodOverride.overtimeMinutes != null
          ? "employee_attendance_period_overrides"
          : "attendance_daily_summaries",
    });

    if (regularOvertimeLine) {
      lines.push(regularOvertimeLine);
    }
  }

  for (const leaveGroup of paidLeaveLineGroups) {
    const paidLeaveGroupPay = roundMoney(dailyRate * leaveGroup.days);

    if (isMonthlyEmployee || paidLeaveGroupPay <= 0) continue;

    lines.push({
      accountCodeId: leaveGroup.accountCodeId,
      accountType: leaveGroup.accountType,
      lineType: "Earning",
      code: leaveGroup.code,
      description: appendLeaveTypeDescription(
        "Paid Leave Compensation",
        leaveGroup.descriptionSuffix
      ),
      amount: paidLeaveGroupPay,
      quantity: leaveGroup.days,
      rate: dailyRate,
      taxable: leaveGroup.taxable,
      month13thEligible: leaveGroup.month13thEligible,
      sourceTable: "employees_leave_records",
    });
  }

  if (isMonthlyEmployee && !ignoreDtrForMonthlyRate) {
    for (const leaveGroup of paidLeaveLineGroups) {
      if (leaveGroup.days <= 0) continue;

      lines.push({
        accountCodeId: leaveGroup.accountCodeId,
        accountType: leaveGroup.accountType,
        lineType: "Information",
        code: leaveGroup.code,
        description: appendLeaveTypeDescription(
          "Paid Leave (Audit Only)",
          leaveGroup.descriptionSuffix
        ),
        amount: 0,
        quantity: leaveGroup.days,
        rate: dailyRate,
        taxable: false,
        month13thEligible: false,
        sourceTable: "employees_leave_records",
      });
    }
  }

  if (!isMonthlyEmployee) {
    for (const leaveGroup of unpaidLeaveLineGroups) {
      if (leaveGroup.days <= 0) continue;

      lines.push({
        accountCodeId: leaveGroup.accountCodeId,
        accountType: leaveGroup.accountType,
        lineType: "Information",
        code: leaveGroup.code,
        description: appendLeaveTypeDescription(
          "Unpaid Leave (Audit Only)",
          leaveGroup.descriptionSuffix
        ),
        amount: 0,
        quantity: leaveGroup.days,
        rate: dailyRate,
        taxable: false,
        month13thEligible: false,
        sourceTable: "employees_leave_records",
      });
    }
  }

  if (isMonthlyEmployee && !ignoreDtrForMonthlyRate) {
    for (const leaveGroup of unpaidLeaveLineGroups) {
      const unpaidLeaveDeduction = roundMoney(leaveGroup.days * dailyRate);

      if (unpaidLeaveDeduction > 0) {
        lines.push({
          accountCodeId: leaveGroup.accountCodeId,
          accountType: leaveGroup.accountType,
          lineType: "Deduction",
          code: leaveGroup.code,
          description: appendLeaveTypeDescription(
            "Unpaid Leave",
            leaveGroup.descriptionSuffix
          ),
          amount: unpaidLeaveDeduction,
          quantity: leaveGroup.days,
          rate: dailyRate,
          taxable: false,
          month13thEligible: false,
          sourceTable: "employees_leave_records",
        });
      }
    }
  }

  if (!ignoreDtrForMonthlyRate || monthlyOnce) {
    lines.push(
      ...buildPayrollExceptionLines({
        attendanceByDate: effectiveAttendanceByDate,
        dayTypeByDate: effectiveDayTypeByDate,
        exceptionRows: payrollExceptionRowsForPay,
        overtimeRuleRows,
        dailyRate,
        payComputationMode,
        hourlyRate,
        fallbackHoursPerDay: hoursPerDay,
        fallbackMinutesPerDay: scheduledMinutesPerDay,
        usePerDayPolicyRates: hasExplicitPolicy,
        accountCodes,
      })
    );
  }

  if (monthlyAllowance > 0) {
    lines.push({
      lineType: "Earning",
      code: "M-ALLOW",
      description: "Monthly Allowance",
      amount: roundMoney(monthlyAllowance / (monthlyOnce?1:2)),
      quantity: 1,
      rate: monthlyAllowance,
      taxable: true,
      month13thEligible: false,
    });
  }

  if (
    !ignoreDtrForMonthlyRate &&
    dailyAllowance > 0 &&
    presentDays + paidLeaveDays > 0
  ) {
    lines.push({
      lineType: "Earning",
      code: "D-ALLOW",
      description: "Daily Allowance",
      amount: roundMoney(dailyAllowance * (presentDays + paidLeaveDays)),
      quantity: presentDays + paidLeaveDays,
      rate: dailyAllowance,
      taxable: false,
      month13thEligible: false,
    });
  }

  if (!ignoreDtrForMonthlyRate && cola > 0 && presentDays + paidLeaveDays > 0) {
    lines.push({
      lineType: "Earning",
      code: "COLA",
      description: "COLA",
      amount: roundMoney(cola * (presentDays + paidLeaveDays)),
      quantity: presentDays + paidLeaveDays,
      rate: cola,
      taxable: false,
      month13thEligible: false,
    });
  }

  const lateUndertimePotentialIncome = lateUndertimeSummary.totalAmount;
  if (
    !ignoreDtrForMonthlyRate &&
    lateUndertimePotentialIncome > 0 &&
    !hasGeneratedTardinessRow &&
    !hasGeneratedUndertimeRow
  ) {
    lines.push({
      lineType: "Information",
      code: "LATE-UT",
      description: "Late / Undertime Potential Income",
      amount: lateUndertimePotentialIncome,
      quantity: lateUndertimeSummary.totalMinutes,
      rate: lateUndertimeSummary.rate,
      sourceTable: "attendance_daily_summaries",
    });
  }

  if (isMonthlyEmployee && !ignoreDtrForMonthlyRate && derivedAbsentDays > 0) {
    const absenceDeduction = roundMoney(derivedAbsentDays * dailyRate);

    if (absenceDeduction > 0) {
      lines.push({
        lineType: "Deduction",
        code: "ABS",
        description: "Absence",
        amount: absenceDeduction,
        quantity: derivedAbsentDays,
        rate: dailyRate,
      });
    }
  }

  for (const entry of recurringEntries) {
    if (!isRecurringEntryActive(entry, period.startDate, period.endDate)) continue;

    const mappedAccount = entry.accountCode ? accountCodes.get(entry.accountCode) : undefined;
    const amount = roundMoney(toAmount(entry.amount));
    if (amount <= 0) continue;

    const accountType = mappedAccount?.accountType ?? "Other Deduction";
    const isEarning = [
      "Regular Hours",
      "Overtime",
      "Night Premium",
      "Sunday/Holiday",
      "Paid Leaves",
      "Other Income",
    ].includes(accountType);

    lines.push({
      accountCodeId: mappedAccount?.id ?? null,
      accountType: mappedAccount?.accountType ?? accountType,
      lineType: isEarning ? "Earning" : "Deduction",
      code: entry.accountCode ?? "RECUR",
      description: entry.description ?? mappedAccount?.description ?? "Recurring Entry",
      amount,
      taxable: mappedAccount ? !mappedAccount.nonTaxable : !isEarning,
      month13thEligible: mappedAccount?.month13thPay ?? false,
      sourceTable: "employees_recurring_entries",
      sourceId: String(entry.id),
    });
  }

  for (const installment of dueInstallments) {
    const loanLine = buildLoanDeductionLine({ installment, accountCodes });
    if (loanLine) lines.push(loanLine);
  }

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    lines[index] = {
      ...line,
      ...resolvePayrollLineBirMetadata(line, accountCodes),
    };
  }

  const customPayroll =
    salary?.customPayrollId != null
      ? customPayrollMap.get(salary.customPayrollId)
      : undefined;
  const grossPay = roundMoney(
    lines
      .filter((line) => line.lineType === "Earning")
      .reduce((total, line) => total + line.amount, 0)
  );
  // Statutory deductions stay on a monthly compensation basis, even when the
  // employee is paid semi-monthly or is on a daily-rate payroll setup.
  const monthlyCompensationBase = monthlyRate || roundMoney(dailyRate * getRateDivisor(salary));
  const philhealthMonthlyCompensation = resolvePhilhealthMonthlyCompensationBase({
    salary,
    dailyRate,
    monthlyRate,
    monthlyCompensationBase,
  });
  const contributionGroups = new Map(
    (customPayroll?.groups ?? []).map((group) => [group.contributionType, group])
  );
  const sssGroup = contributionGroups.get("SSS");
  const phGroup = contributionGroups.get("PHILHEALTH");
  const pgGroup = contributionGroups.get("PAGIBIG");
  const hasCustomFixed = (group: ContributionGroupWithFlags | undefined) =>
    group
      ? [
          group.fixedEmployeeShare,
          group.fixedEmployerShare,
          group.fixedECShare,
        ].some((value) => toAmount(value) > 0)
      : false;
  const contributionBasis: ContributionBasisSnapshot = {};
  for (const contributionType of [
    "SSS",
    "PHILHEALTH",
    "PAGIBIG",
    "TAX",
    "PERAA",
  ] as const satisfies readonly ContributionType[]) {
    if (ignoreContributionDeduction && contributionType !== "PERAA") {
      contributionBasis[contributionType] = 0;
      continue;
    }

    const basis = getCustomContributionBasis({
      group: contributionGroups.get(contributionType),
      grossPay,
      regularPay,
      monthlyCompensationBase,
    });

    if (basis != null) {
      contributionBasis[contributionType] = roundMoney(basis);
    }
  }
  if (
    !ignoreContributionDeduction &&
    philhealthMonthlyCompensation.usesAnnualizedDailyRateBasis &&
    !hasCustomFixed(phGroup)
  ) {
    contributionBasis.PHILHEALTH = philhealthMonthlyCompensation.monthlyCompensationBase;
  }
  let sssEmployee = 0;
  let sssEmployer = 0;
  let sssEc = 0;
  let sssContributionSource: string | null = null;
  let sssSalaryCredit: number | null = null;
  let sssRangeFrom: number | null = null;
  let sssRangeTo: number | null = null;
  let philhealthEmployee = 0;
  let philhealthEmployer = 0;
  let pagibigEmployee = 0;
  let pagibigEmployer = 0;

  const statutoryConfigs = [
    { type: "SSS" as const, versionId: statutoryBundle.sssVersionId },
    { type: "PHILHEALTH" as const, versionId: statutoryBundle.philhealthVersionId },
    { type: "PAGIBIG" as const, versionId: statutoryBundle.pagibigVersionId },
  ];

  // Pre-fetch all three statutory DB lookups in parallel to avoid sequential awaits in the loop
  const [sssStatutoryResult, philhealthStatutoryResult, pagibigStatutoryResult] = await Promise.all([
    !ignoreContributionDeduction && !hasCustomFixed(sssGroup) && statutoryBundle.sssVersionId
      ? computeSssContribution(monthlyCompensationBase, statutoryBundle.sssVersionId, statutoryRules)
      : Promise.resolve(null),
    !ignoreContributionDeduction && !hasCustomFixed(phGroup) && statutoryBundle.philhealthVersionId
      ? computePhilhealthContribution(
          philhealthMonthlyCompensation.monthlyCompensationBase,
          statutoryBundle.philhealthVersionId, statutoryRules
        )
      : Promise.resolve(null),
    !ignoreContributionDeduction && !hasCustomFixed(pgGroup) && statutoryBundle.pagibigVersionId
      ? computePagibigContribution(monthlyCompensationBase, statutoryBundle.pagibigVersionId, statutoryRules)
      : Promise.resolve(null),
  ]);

  for (const config of statutoryConfigs) {
    if (ignoreContributionDeduction) continue;

    const group = contributionGroups.get(config.type);
    const flags = group ? getCustomPayrollScheduleFlags(group) : undefined;
    const hasCustomFixedShares = group
      ? [
          group.fixedEmployeeShare,
          group.fixedEmployerShare,
          group.fixedECShare,
        ].some((value) => toAmount(value) > 0)
      : false;
    let employeeShare = 0;
    let employerShare = 0;
    let ecShare = 0;

    if (group && hasCustomFixedShares) {
      employeeShare = toAmount(group.fixedEmployeeShare);
      employerShare = toAmount(group.fixedEmployerShare);
      ecShare = toAmount(group.fixedECShare);
      if (config.type === "SSS") {
        sssContributionSource = SSS_SOURCE_CUSTOM_FIXED;
      }
    } else if (config.versionId) {
      if (config.type === "SSS" && sssStatutoryResult) {
        employeeShare = sssStatutoryResult.employeeShare;
        employerShare = sssStatutoryResult.employerShare;
        ecShare = sssStatutoryResult.ecShare;
        sssContributionSource = SSS_SOURCE_STATUTORY;
        sssSalaryCredit = sssStatutoryResult.salaryCredit;
        sssRangeFrom = sssStatutoryResult.rangeFrom;
        sssRangeTo = sssStatutoryResult.rangeTo;
      }

      if (config.type === "PHILHEALTH" && philhealthStatutoryResult) {
        employeeShare = philhealthStatutoryResult.employeeShare;
        employerShare = philhealthStatutoryResult.employerShare;
      }

      if (config.type === "PAGIBIG" && pagibigStatutoryResult) {
        employeeShare = pagibigStatutoryResult.employeeShare;
        employerShare = pagibigStatutoryResult.employerShare;
      }
    }

    const distributeContributionAmount = hasCustomFixedShares
      ? distributeCustomFixedPayrollAmount
      : distributeScheduledAmount;
    const employeePeriodShare = monthlyOnce?employeeShare:distributeContributionAmount(employeeShare, period.cycle, flags);
    const employerPeriodShare = monthlyOnce?employerShare:distributeContributionAmount(employerShare, period.cycle, flags);
    const ecPeriodShare = monthlyOnce ? ecShare :
      config.type === "SSS"
        ? isSssEcApplicableForCycle(period.cycle)
          ? roundMoney(ecShare)
          : 0
        : distributeContributionAmount(ecShare, period.cycle, flags);

    if (employeePeriodShare > 0) {
      lines.push({
        lineType: "Deduction",
        code: config.type,
        description: `${config.type} Employee Share`,
        amount: employeePeriodShare,
        sourceTable: group ? "employee_contribution_groups" : "statutory_rule_versions",
        sourceId: group ? group.contributionType : String(config.versionId),
      });
    }

    if (employerPeriodShare > 0) {
      lines.push({
        lineType: "Employer Contribution",
        code: `${config.type}-ER`,
        description: `${config.type} Employer Share`,
        amount: employerPeriodShare,
        sourceTable: group ? "employee_contribution_groups" : "statutory_rule_versions",
        sourceId: group ? group.contributionType : String(config.versionId),
      });
    }

    if (ecPeriodShare > 0) {
      lines.push({
        lineType: "Employer Contribution",
        code: "SSS-EC",
        description: "SSS EC Share",
        amount: ecPeriodShare,
        sourceTable: group ? "employee_contribution_groups" : "statutory_rule_versions",
        sourceId: group ? group.contributionType : String(config.versionId),
      });
    }

    if (config.type === "SSS") {
      sssEmployee = employeePeriodShare;
      sssEmployer = employerPeriodShare;
      sssEc = ecPeriodShare;
    }
    if (config.type === "PHILHEALTH") {
      philhealthEmployee = employeePeriodShare;
      philhealthEmployer = employerPeriodShare;
    }
    if (config.type === "PAGIBIG") {
      pagibigEmployee = employeePeriodShare;
      pagibigEmployer = employerPeriodShare;
    }
  }

  const birYearToDate =
    birYearToDateTaxContext?.get(employee.id) ?? emptyBirYearToDateContext();
  const birTaxBreakdown = computeBirTaxableCompensation({
    lines,
    employeeDeductions: {
      sssEmployee,
      philhealthEmployee,
      pagibigEmployee,
    },
    yearToDate: birYearToDate,
  });
  const taxableCompensation = birTaxBreakdown.taxableCompensation;
  const nonTaxablePay = birTaxBreakdown.nonTaxable;
  const taxGroup = contributionGroups.get("TAX");
  const taxFlags = taxGroup ? getCustomPayrollScheduleFlags(taxGroup) : undefined;
  let taxAmount = 0;
  let withholdingTaxBasis = taxableCompensation;
  const birNotes: string[] = [];

  if (birTaxBreakdown.benefitTaxableExcess > 0) {
    birNotes.push(
      `BIR 13th/Other Benefits Taxable Excess: ${formatPayrollNoteNumber(
        birTaxBreakdown.benefitTaxableExcess
      )}`
    );
  }

  if (birTaxBreakdown.deMinimisExcessToBenefits > 0) {
    birNotes.push(
      `BIR De Minimis Excess Applied To Benefits: ${formatPayrollNoteNumber(
        birTaxBreakdown.deMinimisExcessToBenefits
      )}`
    );
  }

  if (!ignoreContributionDeduction && (monthlyOnce || !taxGroup || isScheduleApplicable(period.cycle, taxFlags))) {
    if (taxGroup?.flags?.taxFixedPercentage) {
      const taxRate =
        toAmount(taxGroup.flags.taxFixedValue) > 0
          ? toAmount(taxGroup.flags.taxFixedValue) / 100
          : toAmount(taxGroup.percentage);
      taxAmount = roundMoney(taxableCompensation * taxRate);
    } else if (taxGroup && toAmount(taxGroup.fixedEmployeeShare) > 0) {
      taxAmount = monthlyOnce ? toAmount(taxGroup.fixedEmployeeShare) : distributeCustomFixedPayrollAmount(
        toAmount(taxGroup.fixedEmployeeShare),
        period.cycle,
        taxFlags
      );
      withholdingTaxBasis = contributionBasis.TAX ?? taxableCompensation;
    } else if (taxGroup && toAmount(taxGroup.percentage) > 0) {
      const basis = getBasisAmount({
        basisOfComputation: taxGroup.basisOfComputation,
        basisValue: toAmount(taxGroup.basisValue),
        grossPay,
        regularPay,
        monthlyRate: monthlyCompensationBase,
      });
      withholdingTaxBasis = basis;
      taxAmount = roundMoney(basis * toAmount(taxGroup.percentage));
    } else if (statutoryBundle.taxVersionId) {
      if (isFinalDecemberSemiMonthlyPayroll(period) || monthlyOnce&&period.month===12) {
        const annualTaxableCompensation = roundMoney(
          birYearToDate.priorTaxableCompensation + taxableCompensation
        );
        const annualTaxDue = computeAnnualBirTax2023Onward(
          annualTaxableCompensation
        );
        taxAmount = roundMoney(
          Math.max(0, annualTaxDue - birYearToDate.priorTaxWithheld)
        );
        birNotes.push(
          `BIR Year-End Annual Taxable Compensation: ${formatPayrollNoteNumber(
            annualTaxableCompensation
          )}`
        );
        birNotes.push(
          `BIR Year-End Annual Tax Due: ${formatPayrollNoteNumber(annualTaxDue)}`
        );
        birNotes.push(
          `BIR Year-End Prior Tax Withheld: ${formatPayrollNoteNumber(
            birYearToDate.priorTaxWithheld
          )}`
        );
      } else if (monthlyOnce) {
        taxAmount = roundMoney((await computeBirWithholding(taxableCompensation / 2, statutoryBundle.taxVersionId, "Semi-Monthly", statutoryRules))*2);
      } else if (taxGroup?.flags?.taxMonthEndAdjustment && period.cycle === "B") {
        const previous =
          priorCycleTaxContext
            ? priorCycleTaxContext.get(employee.id) ?? {previousTaxable:0,previousTaxWithheld:0}
            : await getPriorCycleTaxContext(period, employee.id);
        const monthlyTaxableCompensation = previous.previousTaxable + taxableCompensation;
        const monthlyTax = roundMoney(
          (await computeBirWithholding(
            monthlyTaxableCompensation / 2,
            statutoryBundle.taxVersionId, "Semi-Monthly", statutoryRules
          )) * 2
        );
        taxAmount = roundMoney(
          Math.max(0, monthlyTax - previous.previousTaxWithheld)
        );
      } else if (!(taxGroup?.flags?.taxMonthEndAdjustment && period.cycle === "A")) {
        taxAmount = await computeBirWithholding(
          taxableCompensation,
          statutoryBundle.taxVersionId, "Semi-Monthly", statutoryRules
        );
      }
    }
  }
  contributionBasis.TAX = ignoreContributionDeduction
    ? 0
    : roundMoney(withholdingTaxBasis);

  if (taxAmount > 0) {
    lines.push({
      lineType: "Deduction",
      code: "TAX",
      description: "Withholding Tax",
      amount: taxAmount,
      sourceTable: taxGroup ? "employee_contribution_groups" : "statutory_rule_versions",
      sourceId: taxGroup ? taxGroup.contributionType : String(statutoryBundle.taxVersionId),
    });
  }

  if(!isMonthlyEmployee&&grossPay===0){
    lines.splice(0,lines.length,...lines.filter(line=>line.lineType!=="Deduction"&&line.lineType!=="Employer Contribution"));
    sssEmployee=philhealthEmployee=pagibigEmployee=taxAmount=sssEmployer=sssEc=philhealthEmployer=pagibigEmployer=0;
    birNotes.push("No work — ₱0. Deductions and loan installments remain unpaid.");
  }
  if(monthlyOnce)birNotes.push("Full monthly salary paid once in selected half; missing attendance does not reduce fixed salary.");
  const totalDeductions = roundMoney(
    lines
      .filter((line) => line.lineType === "Deduction")
      .reduce((total, line) => total + line.amount, 0)
  );
  const employeeContributions = roundMoney(
    sssEmployee + philhealthEmployee + pagibigEmployee + taxAmount
  );
  const employerContributions = roundMoney(
    sssEmployer + sssEc + philhealthEmployer + pagibigEmployer
  );
  const netPay = roundMoney(grossPay - totalDeductions);

  return {
    employeeId: employee.id,
    employeeNoSnapshot: formatEmployeeCode({
      employeeType: employee.employeeType,
      employeeNo: employee.employeeNo,
    }),
    employeeNameSnapshot: buildFullName(
      employee.firstName,
      employee.lastName,
      employee.middleName
    ),
    salaryAdjustmentId: resolvedSalary.adjustmentId,
    salaryAdjustmentMode: resolvedSalary.adjustmentMode,
    regularPay,
    grossPay,
    taxablePay: taxableCompensation,
    nonTaxablePay,
    totalDeductions,
    employeeContributions,
    employerContributions,
    netPay,
    payComputationMode,
    breakdownNotes: buildPayrollBreakdownNotes({
      payComputationMode,
      monthlyRateDtrIgnored: ignoreDtrForMonthlyRate,
      derivedAbsentDays,
      hasSeparatePaidLeaveLine: !isMonthlyEmployee && paidLeavePay > 0,
      unresolvedLeaveCount,
      statutoryMonthlyCompensationBase:
        monthlyCompensationBase > 0 ? monthlyCompensationBase : null,
      philhealthMonthlyCompensationBase:
        philhealthMonthlyCompensation.monthlyCompensationBase !== monthlyCompensationBase &&
        philhealthMonthlyCompensation.monthlyCompensationBase > 0
          ? philhealthMonthlyCompensation.monthlyCompensationBase
          : null,
      sssContributionSource,
      sssSalaryCredit,
      sssRangeFrom,
      sssRangeTo,
      birNotes,
    }),
    contributionBasis,
    lines,
  };
}

function buildManualPayrollComputation(
  entry: Awaited<ReturnType<typeof loadManualPayrollEntriesForPeriod>>[number],
  dueInstallments: LoanInstallmentWithLoan[],
  accountCodes: Map<string, typeof accountCode.$inferSelect>,
  cycle: "A" | "B"
): EmployeePayrollComputation {
  const payComputationMode =
    entry.payComputationMode === "Daily Rate" ||
    entry.payComputationMode === "Monthly Rate"
      ? entry.payComputationMode
      : null;
  const lines = buildManualPayrollRunLines(entry, cycle).map((line) => ({
    accountCodeId: line.accountCodeId,
    lineType: line.lineType,
    code: line.code,
    description: line.description,
    amount: line.amount,
    quantity: line.quantity,
    rate: line.rate,
    taxable: line.taxable,
    month13thEligible: line.month13thEligible,
    birTaxCategory: "birTaxCategory" in line ? line.birTaxCategory : null,
    birDeMinimisType: "birDeMinimisType" in line ? line.birDeMinimisType : null,
    loanRefNo: line.loanRefNo,
    sourceTable: line.sourceTable,
    sourceId: line.sourceId,
  }));
  const existingLoanInstallmentIds = new Set(
    lines
      .filter((line) => line.sourceTable === "loan_installments" && line.sourceId)
      .map((line) => line.sourceId!)
  );
  const autoLoanLines = dueInstallments
    .filter((installment) => !existingLoanInstallmentIds.has(installment.id))
    .map((installment) => buildLoanDeductionLine({ installment, accountCodes }))
    .filter((line): line is PayrollLineDraft => line != null);
  const autoLoanDeductionTotal = roundMoney(
    autoLoanLines.reduce((total, line) => total + line.amount, 0)
  );
  const sssEc = isSssEcApplicableForCycle(cycle) ? toAmount(entry.sssEc) : 0;
  const employerContributions = roundMoney(
    toAmount(entry.sssEmployer) +
      sssEc +
      toAmount(entry.philhealthEmployer) +
      toAmount(entry.pagibigEmployer) +
      toAmount(entry.peraaEmployer)
  );
  const breakdownNotes = [
    payComputationMode ? `${PAYROLL_BASIS_NOTE_PREFIX}${payComputationMode}` : null,
    "Manual Payroll Override",
    autoLoanDeductionTotal > 0 ? "Scheduled loan deductions auto-applied" : null,
    entry.remarks?.trim() ? `Remarks: ${entry.remarks.trim()}` : null,
  ]
    .filter(Boolean)
    .join(" | ");

  return {
    employeeId: entry.employeeId,
    employeeNoSnapshot: entry.employeeNoSnapshot,
    employeeNameSnapshot: entry.employeeNameSnapshot,
    salaryAdjustmentId: null,
    salaryAdjustmentMode: null,
    regularPay: toAmount(entry.regularPay),
    grossPay: toAmount(entry.grossPay),
    taxablePay: toAmount(entry.taxablePay),
    nonTaxablePay: toAmount(entry.nonTaxablePay),
    totalDeductions: roundMoney(
      toAmount(entry.totalDeductions) + autoLoanDeductionTotal
    ),
    employeeContributions: toAmount(entry.employeeContributions),
    employerContributions,
    netPay: roundMoney(toAmount(entry.netPay) - autoLoanDeductionTotal),
    payComputationMode,
    breakdownNotes,
    lines: [...lines, ...autoLoanLines],
  };
}

export async function computeManualPayrollLatestBaseline(
  payrollPeriodId: string,
  employeeId: string,
  database: DbClient = db
): Promise<ManualPayrollBaselineSnapshot | null> {
  if (database === db) await ensurePayrollFoundationData();

  let period = await database.query.payrollPeriods.findFirst({where:eq(payrollPeriods.id,payrollPeriodId)});
  if (!period) {
    throw new Error("Payroll period not found.");
  }

  if (period.payrollTerms !== "Semi-Monthly") {
    throw new Error("Only semi-monthly payroll periods are supported in v1.");
  }

  const employee = await database.query.employees.findFirst({
    where: and(
      eq(employees.id, employeeId),
      eq(employees.employeeType, DEFAULT_EMPLOYEE_TYPE),
      isNull(employees.deletedAt)
    ),
    with: {
      generalInfo: true,
      salary: true,
      recurringEntries: true,
      timekeeping: true,
    },
  });

  if (!employee) return null;

  const monthlyOnce=payrollGroup(employee.salary)==="Monthly";
  if(monthlyOnce)period={...period,...monthRange(period)};
  const payrollTerms = employee.generalInfo?.payrollTerms;
  const separated = employee.generalInfo?.separationDate;
  if (
    !isPayrollEligibleEmploymentStatus(employee.generalInfo?.employmentStatus) ||
    !(payrollTerms === "Semi-Monthly" || monthlyOnce&&payrollTerms==="Monthly") ||
    (separated && separated < period.startDate)
  ) {
    return null;
  }

  const holidays = await fetchConfirmedHolidayRowsForRange(
    period.startDate,
    period.endDate, database
  );
  const holidaySet = buildHolidayDateSet(
    holidays.filter((holiday) => holiday.holidayType !== "Special Working") as HolidayLike[]
  );
  const [
    resolvedSalaryByEmployeeId,
    attendance,
    leaves,
    allAccountCodes,
    installments,
    shiftAssignmentRows,
    weeklyPatternRows,
    overtimeRuleRows,
    payrollExceptionRows,
    attendancePeriodOverrideRows,
    attendanceDayStatusOverrideRows,
    attendanceDayTypeOverrideRows,
  ] = await Promise.all([
    buildResolvedSalaryByEmployeeId({
      employees: [
        {
          id: employee.id,
          salary: employee.salary,
        },
      ],
      period, database,
    }),
    database
      .select()
      .from(attendanceDailySummaries)
      .where(
        and(
          eq(attendanceDailySummaries.employeeId, employee.id),
          gte(attendanceDailySummaries.attendanceDate, period.startDate),
          lte(attendanceDailySummaries.attendanceDate, period.endDate)
        )
      ),
    database.query.employeesLeaveRecords.findMany({
      where: and(
        eq(employeesLeaveRecords.employeeId, employee.id),
        eq(employeesLeaveRecords.leaveStatus, "Approved")
      ),
      with: {
        leaveTypeLookup: true,
        dayDetails: true,
      },
    }),
    database.select({
      id: accountCode.id,
      accountCode: accountCode.accountCode,
      accountType: accountCode.accountType,
      description: accountCode.description,
      dailyRate: accountCode.dailyRate,
      monthlyRate: accountCode.monthlyRate,
      nonTaxable: accountCode.nonTaxable,
      deminimis: accountCode.deminimis,
      birTaxCategory: accountCode.birTaxCategory,
      birDeMinimisType: accountCode.birDeMinimisType,
      healthInsurance: accountCode.healthInsurance,
      month13thPay: accountCode.month13thPay,
      createdAt: accountCode.createdAt,
      updatedAt: accountCode.updatedAt,
    }).from(accountCode),
    database
      .select({
        installment: loanInstallments,
        loan: employeesLoans,
      })
      .from(loanInstallments)
      .innerJoin(employeesLoans, eq(loanInstallments.loanId, employeesLoans.id))
      .where(
        and(
          eq(employeesLoans.employeeId, employee.id),
          eq(employeesLoans.status, "Active"),
          isNull(employeesLoans.deletedAt),
          monthlyOnce?inArray(loanInstallments.payrollCode,[`${earningMonth(period)}-A`,`${earningMonth(period)}-B`]):eq(loanInstallments.payrollCode, period.code),
          inArray(loanInstallments.status, ["Pending", "Due"])
        )
      ),
    database
      .select()
      .from(employeeShiftAssignments)
      .where(
        and(
          eq(employeeShiftAssignments.employeeId, employee.id),
          lte(employeeShiftAssignments.effectiveFrom, period.endDate),
          sql`(${employeeShiftAssignments.effectiveTo} is null or ${employeeShiftAssignments.effectiveTo} >= ${period.startDate})`
        )
      ),
    database.query.employeeWeeklyShiftPatterns.findMany({
      where: and(
        eq(employeeWeeklyShiftPatterns.employeeId, employee.id),
        lte(employeeWeeklyShiftPatterns.effectiveFrom, period.endDate),
        or(isNull(employeeWeeklyShiftPatterns.effectiveTo), gte(employeeWeeklyShiftPatterns.effectiveTo, period.startDate))
      ),
      with: {
        days: true,
      },
    }),
    database.select().from(overtimeRules),
    database
      .select()
      .from(employeePayrollExceptionRows)
      .where(
        and(
          monthlyOnce?sql`${employeePayrollExceptionRows.payrollPeriodId} in (select id from payroll_periods where year=${period.year} and month=${period.month})`:eq(employeePayrollExceptionRows.payrollPeriodId, period.id),
          eq(employeePayrollExceptionRows.employeeId, employee.id),
          gte(employeePayrollExceptionRows.attendanceDate, period.startDate),
          lte(employeePayrollExceptionRows.attendanceDate, period.endDate)
        )
      )
      .orderBy(asc(employeePayrollExceptionRows.attendanceDate)),
    database
      .select()
      .from(employeeAttendancePeriodOverrides)
      .where(
        and(
          eq(employeeAttendancePeriodOverrides.payrollPeriodId, period.id),
          eq(employeeAttendancePeriodOverrides.employeeId, employee.id)
        )
      ),
    database
      .select()
      .from(employeeAttendanceDayStatusOverrides)
      .where(
        and(
          eq(employeeAttendanceDayStatusOverrides.payrollPeriodId, period.id),
          eq(employeeAttendanceDayStatusOverrides.employeeId, employee.id),
          gte(employeeAttendanceDayStatusOverrides.attendanceDate, period.startDate),
          lte(employeeAttendanceDayStatusOverrides.attendanceDate, period.endDate)
        )
      ),
    database
      .select()
      .from(employeeAttendanceDayTypeOverrides)
      .where(
        and(
          eq(employeeAttendanceDayTypeOverrides.payrollPeriodId, period.id),
          eq(employeeAttendanceDayTypeOverrides.employeeId, employee.id),
          gte(employeeAttendanceDayTypeOverrides.attendanceDate, period.startDate),
          lte(employeeAttendanceDayTypeOverrides.attendanceDate, period.endDate)
        )
      ),
  ]);

  const customPayrollIds = [...resolvedSalaryByEmployeeId.values()]
    .map((resolvedSalary) => resolvedSalary.salary.customPayrollId)
    .filter((value): value is number => value != null);
  const customPayrollMap = await loadCustomPayrollMap(customPayrollIds, database);
  const leaveTypesByCode = await buildLeaveTypeMapByCode(
    leaves.filter((leave) => leave.leaveTypeLookup == null).map((leave) => leave.leaveType), database
  );
  const holidayTypeByDate = buildHolidayTypeByDate(
    holidays as Array<HolidayLike & { holidayType: OvertimeHolidayType }>
  );
  const calendarDayTypeByDate = new Map(
    [...holidayTypeByDate.entries()].map(([attendanceDate, holidayType]) => [
      attendanceDate,
      getAttendanceDtrDayTypeFromHolidayType(holidayType),
    ])
  );
  const attendanceStatusOverridesByDate = new Map(
    attendanceDayStatusOverrideRows.map((override) => [
      override.attendanceDate,
      override.status as AttendanceDtrManualStatus,
    ])
  );
  const attendanceDayTypeOverridesByDate = new Map(
    attendanceDayTypeOverrideRows.map((override) => [
      override.attendanceDate,
      override.dayType as AttendanceDtrDayType,
    ])
  );
  // Pre-compute leave overlap days once per leave record (same period bounds for all)
  const leaveOverlapCache = new Map<number, number>(
    leaves.map(leave => [leave.id, countLeaveOverlapDays(leave, period.startDate, period.endDate)])
  );
  const approvedLeaves = leaves.filter(leave => (leaveOverlapCache.get(leave.id) ?? 0) > 0);
  const dueInstallments = installments.map((row) => ({
    ...row.installment,
    loan: row.loan,
  }));
  const accountCodeMap = new Map(allAccountCodes.map((item) => [item.accountCode, item]));
  const statutoryBundle = await getActiveStatutoryRuleBundle(period.adjustedPayDate, "Semi-Monthly", database);
  const computation = await computeEmployeePayroll({monthlyOnce,
    employee,
    resolvedSalary:
      resolvedSalaryByEmployeeId.get(employee.id) ??
      ({
        salary: ((employee.salary ?? {}) as ResolvedSalaryRecord),
        adjustmentId: null,
        adjustmentMode: null,
        resolvedFrom: "Base",
      } satisfies ResolvedSalaryForPeriod),
    period,
    holidays: holidaySet,
    shiftAssignments: shiftAssignmentRows,
    weeklyPatterns: weeklyPatternRows,
    attendance,
    attendancePeriodOverride: attendancePeriodOverrideRows[0] ?? null,
    attendanceStatusOverridesByDate,
    attendanceDayTypeOverridesByDate,
    calendarDayTypeByDate,
    payrollExceptionRows,
    overtimeRuleRows,
    approvedLeaves,
    leaveTypesByCode,
    recurringEntries: employee.recurringEntries,
    dueInstallments,
    accountCodes: accountCodeMap,
    customPayrollMap,
    statutoryBundle,
    statutoryRules: await loadStatutoryCalculationRules(statutoryBundle, database),
    priorCycleTaxContext: await batchLoadPriorCycleTaxContext(period,[employee.id],database),
    birYearToDateTaxContext: await batchLoadBirYearToDateTaxContext(period,[employee.id],database),
  });

  return buildManualPayrollBaselineSnapshotFromComputation(computation, {
    accountCodeOptions: allAccountCodes.map((item) => ({
      id: item.id,
      code: item.accountCode,
      accountType: item.accountType,
      description: item.description,
      month13thPay: item.month13thPay,
      nonTaxable: item.nonTaxable,
      deminimis: item.deminimis,
      birTaxCategory: item.birTaxCategory,
      birDeMinimisType: item.birDeMinimisType,
      dailyRate: item.dailyRate,
      monthlyRate: item.monthlyRate,
    })),
  });
}

function isSameStatusTransition(
  currentStatus: string,
  nextStatus: PayrollRunTransitionStatus
) {
  return currentStatus === nextStatus;
}

function ensurePayrollTransitionAllowed(
  currentStatus: string,
  nextStatus: PayrollRunTransitionStatus
) {
  assertPayrollTransition(currentStatus, nextStatus);
}

async function getUnresolvedHeldDtrRowsForPeriod(period: {
  id: string;
  code: string;
  startDate: string;
  endDate: string;
}, database: DbClient = db) {
  const [manualHeldRows, flaggedSummaryRows, approvedHoldRows] =
    await Promise.all([
      database
        .select({
          employeeId: employeeAttendanceDayStatusOverrides.employeeId,
          attendanceDate: employeeAttendanceDayStatusOverrides.attendanceDate,
        })
        .from(employeeAttendanceDayStatusOverrides)
        .where(
          and(
            eq(employeeAttendanceDayStatusOverrides.payrollPeriodId, period.id),
            eq(employeeAttendanceDayStatusOverrides.status, "Hold"),
            gte(employeeAttendanceDayStatusOverrides.attendanceDate, period.startDate),
            lte(employeeAttendanceDayStatusOverrides.attendanceDate, period.endDate)
          )
        ),
      database
        .select({
          employeeId: attendanceDailySummaries.employeeId,
          attendanceDate: attendanceDailySummaries.attendanceDate,
          anomalyFlags: attendanceDailySummaries.anomalyFlags,
        })
        .from(attendanceDailySummaries)
        .where(
          and(
            gte(attendanceDailySummaries.attendanceDate, period.startDate),
            lte(attendanceDailySummaries.attendanceDate, period.endDate),
            or(
              sql`${attendanceDailySummaries.anomalyFlags} like '%ODD_PUNCH_COUNT%'`,
              sql`${attendanceDailySummaries.anomalyFlags} like '%MISSING_OUT%'`,
              sql`${attendanceDailySummaries.anomalyFlags} like '%MISSING_IN%'`
            )
          )
        ),
      database
        .select({
          employeeId: attendanceDtrHoldApprovals.employeeId,
          attendanceDate: attendanceDtrHoldApprovals.attendanceDate,
        })
        .from(attendanceDtrHoldApprovals)
        .where(
          and(
            eq(attendanceDtrHoldApprovals.sourcePayrollPeriodId, period.id),
            eq(attendanceDtrHoldApprovals.status, "Approved")
          )
        ),
    ]);

  const approvedKeys = new Set(
    approvedHoldRows.map((row) => `${row.employeeId}|${row.attendanceDate}`)
  );
  const heldKeys = new Set<string>();

  for (const row of manualHeldRows) {
    heldKeys.add(`${row.employeeId}|${row.attendanceDate}`);
  }

  for (const row of flaggedSummaryRows) {
    const flags = normalizeAttendanceDtrAnomalyFlags(row.anomalyFlags ?? null);
    const requiresHold =
      flags.includes("ODD_PUNCH_COUNT") || flags.includes("MISSING_OUT") || flags.includes("MISSING_IN");

    if (requiresHold && !flags.includes("DOUBLE_PUNCH")) {
      heldKeys.add(`${row.employeeId}|${row.attendanceDate}`);
    }
  }

  return [...heldKeys]
    .filter((key) => !approvedKeys.has(key))
    .map((key) => {
      const [employeeId, attendanceDate] = key.split("|");
      return { employeeId, attendanceDate };
    })
    .sort((left, right) =>
      left.attendanceDate.localeCompare(right.attendanceDate) ||
      left.employeeId.localeCompare(right.employeeId)
    );
}

async function assertNoUnresolvedHeldDtrRowsForPayrollTransition(period: {
  id: string;
  code: string;
  startDate: string;
  endDate: string;
}, database: DbClient = db, members?: Set<string>) {
  if(process.env.ATTENDANCE_WORKBENCH_ENABLED==="true")return; // Missing attendance is a warning, not a payroll veto.
  const unresolvedRows = (await getUnresolvedHeldDtrRowsForPeriod(period, database)).filter(row=>!members || members.has(row.employeeId));

  if (unresolvedRows.length === 0) return;

  const sample = unresolvedRows
    .slice(0, 5)
    .map((row) => `${row.employeeId}:${row.attendanceDate}`)
    .join(", ");

  throw new PayrollValidationError(
    `Payroll period ${period.code} has ${unresolvedRows.length} unresolved held DTR row(s). Resolve or approve held DTR before reviewing, approving, or posting payroll. Sample: ${sample}.`
  );
}

export async function ensureSemiMonthlyPayrollPeriods(year: number) {
  await ensurePayrollFoundationData();

  const holidays = await fetchConfirmedHolidayRowsForYear(year);
  const seeds = getCalendarYearSeeds(year, holidays as HolidayLike[]);
  const existing = await db
    .select({ code: payrollPeriods.code })
    .from(payrollPeriods)
    .where(eq(payrollPeriods.year, year));
  const existingCodes = new Set(existing.map((period) => period.code));

  const missingSeeds = seeds.filter((seed) => !existingCodes.has(seed.code));

  if (missingSeeds.length > 0) {
    await db.insert(payrollPeriods).values(missingSeeds);
  }

  await refreshOpenPayrollPeriodsForHolidayYear(year);

  return db
    .select()
    .from(payrollPeriods)
    .where(eq(payrollPeriods.year, year))
    .orderBy(asc(payrollPeriods.startDate));
}

export async function getPayrollPeriod(periodId: string) {
  return db.query.payrollPeriods.findFirst({
    where: eq(payrollPeriods.id, periodId),
  });
}

export async function loadPayrollCalculation(period: typeof payrollPeriods.$inferSelect, selectedGroup: "Daily" | "Monthly", database: DbClient = db, options: {employeeId?:string;departmentId?:number;employeeIds?:string[];allowUnavailable?:boolean} = {}) {
  const holidays = await fetchConfirmedHolidayRowsForRange(
    period.startDate,
    period.endDate, database
  );
  const holidaySet = buildHolidayDateSet(
    holidays.filter((holiday) => holiday.holidayType !== "Special Working") as HolidayLike[]
  );

  const employeesForPayroll = await database.query.employees.findMany({
    where: and(
      eq(employees.employeeType, DEFAULT_EMPLOYEE_TYPE),
      isNull(employees.deletedAt),
      options.employeeId ? eq(employees.id, options.employeeId) : undefined,
      options.employeeIds ? inArray(employees.id,options.employeeIds) : undefined,
    ),
    with: {
      generalInfo: true,
      salary: true,
      recurringEntries: true,
      timekeeping: true,
    },
  });

  const payouts=await monthlyPayouts(earningMonth(period), database);
  const eligibleEmployees = employeesForPayroll.filter((employee) => {
    const payrollTerms = employee.generalInfo?.payrollTerms;
    const separated = employee.generalInfo?.separationDate;
    return (
      (options.departmentId == null || employee.generalInfo?.departmentId === options.departmentId) &&
      isPayrollEligibleEmploymentStatus(employee.generalInfo?.employmentStatus) &&
      (payrollTerms === "Semi-Monthly" || selectedGroup==="Monthly"&&payrollTerms==="Monthly") &&
      payrollGroup(employee.salary)===selectedGroup && (selectedGroup!=="Monthly"||(payouts.get(employee.id)??"B")===period.cycle) &&
      (!separated || separated >= period.startDate)
    );
  });

  const eligibleIds=new Set(eligibleEmployees.map(e=>e.id));
  const earningPeriods=selectedGroup==="Monthly"?await database.select({id:payrollPeriods.id}).from(payrollPeriods).where(and(eq(payrollPeriods.year,period.year),eq(payrollPeriods.month,period.month))):[{id:period.id}];
  const manualPayrollEntryRows=(await Promise.all(earningPeriods.map(p=>loadManualPayrollEntriesForPeriod(p.id, database)))).flat().filter(e=>eligibleIds.has(e.employeeId));
  const duplicateManualIds=new Set(manualPayrollEntryRows.filter((entry,index)=>manualPayrollEntryRows.findIndex(other=>other.employeeId===entry.employeeId)!==index).map(entry=>entry.employeeId));
  if(!options.allowUnavailable&&selectedGroup==="Monthly"&&duplicateManualIds.size)throw new PayrollValidationError("A monthly employee has manual payroll overrides in both halves. Retain one explicit monthly override before calculation so amounts are not silently selected or paid twice.");
  const manualPayrollEmployeeIds = new Set(
    manualPayrollEntryRows.map((entry) => entry.employeeId)
  );
  const employeesToCompute = eligibleEmployees.filter(
    (employee) => options.allowUnavailable || !manualPayrollEmployeeIds.has(employee.id)
  );
  const employeeIds = employeesToCompute.map((employee) => employee.id);
  const loanEmployeeIds = [...new Set([...employeeIds, ...manualPayrollEmployeeIds])];
  const [
    resolvedSalaryByEmployeeId,
    attendance,
    leaves,
    allAccountCodes,
    installments,
    shiftAssignmentRows,
    weeklyPatternRows,
    overtimeRuleRows,
    payrollExceptionRows,
    attendancePeriodOverrideRows,
    attendanceDayStatusOverrideRows,
    attendanceDayTypeOverrideRows,
  ] =
    await Promise.all([
      buildResolvedSalaryByEmployeeId({
        employees: employeesToCompute.map((employee) => ({
          id: employee.id,
          salary: employee.salary,
        })),
        period, database,
      }),
      employeeIds.length === 0
        ? Promise.resolve([])
        : database
            .select()
            .from(attendanceDailySummaries)
            .where(
              and(
                inArray(attendanceDailySummaries.employeeId, employeeIds),
                gte(attendanceDailySummaries.attendanceDate, period.startDate),
                lte(attendanceDailySummaries.attendanceDate, period.endDate)
              )
            ),
      employeeIds.length === 0
        ? Promise.resolve([])
        : database.query.employeesLeaveRecords.findMany({
            where: and(
              inArray(employeesLeaveRecords.employeeId, employeeIds),
              eq(employeesLeaveRecords.leaveStatus, "Approved")
            ),
            with: {
              leaveTypeLookup: true,
              dayDetails: true,
            },
          }),
      database.select({
      id: accountCode.id,
      accountCode: accountCode.accountCode,
      accountType: accountCode.accountType,
      description: accountCode.description,
      dailyRate: accountCode.dailyRate,
      monthlyRate: accountCode.monthlyRate,
      nonTaxable: accountCode.nonTaxable,
      deminimis: accountCode.deminimis,
      birTaxCategory: accountCode.birTaxCategory,
      birDeMinimisType: accountCode.birDeMinimisType,
      healthInsurance: accountCode.healthInsurance,
      month13thPay: accountCode.month13thPay,
      createdAt: accountCode.createdAt,
      updatedAt: accountCode.updatedAt,
    }).from(accountCode),
      loanEmployeeIds.length === 0
        ? Promise.resolve([])
        : database
            .select({
              installment: loanInstallments,
              loan: employeesLoans,
            })
            .from(loanInstallments)
            .innerJoin(employeesLoans, eq(loanInstallments.loanId, employeesLoans.id))
            .where(
              and(
                inArray(employeesLoans.employeeId, loanEmployeeIds),
                eq(employeesLoans.status, "Active"),
                isNull(employeesLoans.deletedAt),
                selectedGroup==="Monthly"?inArray(loanInstallments.payrollCode,[`${earningMonth(period)}-A`,`${earningMonth(period)}-B`]):eq(loanInstallments.payrollCode, period.code),
                inArray(loanInstallments.status, ["Pending", "Due"])
              )
            ),
      employeeIds.length === 0
        ? Promise.resolve([])
        : database
            .select()
            .from(employeeShiftAssignments)
            .where(
              and(
                inArray(employeeShiftAssignments.employeeId, employeeIds),
                lte(employeeShiftAssignments.effectiveFrom, period.endDate),
                sql`(${employeeShiftAssignments.effectiveTo} is null or ${employeeShiftAssignments.effectiveTo} >= ${period.startDate})`
              )
            ),
      employeeIds.length === 0
        ? Promise.resolve([])
        : database.query.employeeWeeklyShiftPatterns.findMany({
            where: and(
              inArray(employeeWeeklyShiftPatterns.employeeId, employeeIds),
              lte(employeeWeeklyShiftPatterns.effectiveFrom, period.endDate),
              or(isNull(employeeWeeklyShiftPatterns.effectiveTo), gte(employeeWeeklyShiftPatterns.effectiveTo, period.startDate))
            ),
            with: {
              days: true,
            },
          }),
      database.select().from(overtimeRules),
      employeeIds.length === 0
        ? Promise.resolve([])
        : database
            .select()
            .from(employeePayrollExceptionRows)
            .where(
              and(
                inArray(employeePayrollExceptionRows.payrollPeriodId,earningPeriods.map(p=>p.id)),
                inArray(employeePayrollExceptionRows.employeeId, employeeIds),
                gte(employeePayrollExceptionRows.attendanceDate, period.startDate),
                lte(employeePayrollExceptionRows.attendanceDate, period.endDate)
              )
            )
            .orderBy(asc(employeePayrollExceptionRows.attendanceDate)),
      employeeIds.length === 0
        ? Promise.resolve([])
        : database
            .select()
            .from(employeeAttendancePeriodOverrides)
            .where(
              and(
                eq(employeeAttendancePeriodOverrides.payrollPeriodId, period.id),
                inArray(employeeAttendancePeriodOverrides.employeeId, employeeIds)
              )
            ),
      employeeIds.length === 0
        ? Promise.resolve([])
        : database
            .select()
            .from(employeeAttendanceDayStatusOverrides)
            .where(
              and(
                eq(employeeAttendanceDayStatusOverrides.payrollPeriodId, period.id),
                inArray(employeeAttendanceDayStatusOverrides.employeeId, employeeIds),
                gte(employeeAttendanceDayStatusOverrides.attendanceDate, period.startDate),
                lte(employeeAttendanceDayStatusOverrides.attendanceDate, period.endDate)
              )
            ),
      employeeIds.length === 0
        ? Promise.resolve([])
        : database
            .select()
            .from(employeeAttendanceDayTypeOverrides)
            .where(
              and(
                eq(employeeAttendanceDayTypeOverrides.payrollPeriodId, period.id),
                inArray(employeeAttendanceDayTypeOverrides.employeeId, employeeIds),
                gte(employeeAttendanceDayTypeOverrides.attendanceDate, period.startDate),
                lte(employeeAttendanceDayTypeOverrides.attendanceDate, period.endDate)
              )
            ),
    ]);

  const customPayrollIds = [...resolvedSalaryByEmployeeId.values()]
    .map((resolvedSalary) => resolvedSalary.salary.customPayrollId)
    .filter((value): value is number => value != null);
  const customPayrollMap = await loadCustomPayrollMap(customPayrollIds, database);
  const leaveTypesByCode = await buildLeaveTypeMapByCode(
    leaves.filter((leave) => leave.leaveTypeLookup == null).map((leave) => leave.leaveType), database
  );
  const holidayTypeByDate = buildHolidayTypeByDate(
    holidays as Array<HolidayLike & { holidayType: OvertimeHolidayType }>
  );
  const calendarDayTypeByDate = new Map(
    [...holidayTypeByDate.entries()].map(([attendanceDate, holidayType]) => [
      attendanceDate,
      getAttendanceDtrDayTypeFromHolidayType(holidayType),
    ])
  );

  const [statutoryBundle, priorCycleTaxContextMap, birYearToDateTaxContextMap] = await Promise.all([
    getActiveStatutoryRuleBundle(period.adjustedPayDate, "Semi-Monthly", database),
    // Batch-load Cycle A tax data for all employees in a single pass (eliminates N×2 queries on Cycle B runs)
    batchLoadPriorCycleTaxContext(period, employeesToCompute.map((e) => e.id), database),
    batchLoadBirYearToDateTaxContext(period, employeesToCompute.map((e) => e.id), database),
  ]);

  const statutoryRules=await loadStatutoryCalculationRules(statutoryBundle, database);
  const priorPaid=await postedMonthPayments(period,eligibleEmployees.map(e=>e.id), database);
  if(selectedGroup==="Monthly")for(const [id,context] of birYearToDateTaxContextMap){
    const prior=priorPaid.employees.filter(e=>e.employeeId===id),ids=new Set(prior.map(e=>e.id));
    context.priorTaxableCompensation=Math.max(0,context.priorTaxableCompensation-prior.reduce((n,e)=>n+Number(e.taxablePay),0));
    context.priorTaxWithheld=Math.max(0,context.priorTaxWithheld-priorPaid.lines.filter(l=>ids.has(l.payrollRunEmployeeId)&&l.code==="TAX").reduce((n,l)=>n+Number(l.amount),0));
  }

  const loadedAttendance=attendance, loadedExceptions=payrollExceptionRows, loadedLeaves=leaves;
  return { period, selectedGroup, employeesForPayroll, eligibleEmployees, payouts, employeesToCompute, manualPayrollEntryRows, resolvedSalaryByEmployeeId, shiftAssignmentRows, weeklyPatternRows, leaves, leaveTypesByCode, holidays, attendance, payrollExceptionRows, attendancePeriodOverrideRows, attendanceDayStatusOverrideRows, attendanceDayTypeOverrideRows, allAccountCodes, statutoryRules, priorPaid, inputRevisionData:{resolvedSalaryByEmployeeId,customPayrollMap,installments,priorCycleTaxContextMap,birYearToDateTaxContextMap,overtimeRuleRows,leaveTypesByCode},
    async calculate(overrides: { attendance?: typeof attendance; payrollExceptionRows?: typeof payrollExceptionRows; leaves?: typeof leaves; cutoff?:string; ignorePeriodOverrides?:boolean; projectManual?: (entry: typeof manualPayrollEntryRows[number], computation: EmployeePayrollComputation) => Promise<typeof manualPayrollEntryRows[number]> } = {}) {
      const attendance = overrides.attendance ?? loadedAttendance;
      const payrollExceptionRows = overrides.payrollExceptionRows ?? loadedExceptions;
      const leaves = overrides.leaves ?? loadedLeaves;
  const attendanceDayStatusOverridesByEmployee = new Map<
    string,
    Map<string, AttendanceDtrManualStatus>
  >();
  for (const override of attendanceDayStatusOverrideRows) {
    if(overrides.cutoff && override.attendanceDate > overrides.cutoff) continue;
    const current =
      attendanceDayStatusOverridesByEmployee.get(override.employeeId) ?? new Map();
    current.set(override.attendanceDate, override.status as AttendanceDtrManualStatus);
    attendanceDayStatusOverridesByEmployee.set(override.employeeId, current);
  }
  const attendanceDayTypeOverridesByEmployee = new Map<
    string,
    Map<string, AttendanceDtrDayType>
  >();
  for (const override of attendanceDayTypeOverrideRows) {
    if(overrides.cutoff && override.attendanceDate > overrides.cutoff) continue;
    const current =
      attendanceDayTypeOverridesByEmployee.get(override.employeeId) ?? new Map();
    current.set(override.attendanceDate, override.dayType as AttendanceDtrDayType);
    attendanceDayTypeOverridesByEmployee.set(override.employeeId, current);
  }
  const attendanceByEmployee = new Map<string, Array<typeof attendanceDailySummaries.$inferSelect>>();
  for (const summary of attendance) {
    const current = attendanceByEmployee.get(summary.employeeId) ?? [];
    current.push(summary);
    attendanceByEmployee.set(summary.employeeId, current);
  }

  const attendancePeriodOverrideByEmployee = new Map(
    attendancePeriodOverrideRows.map((override) => [override.employeeId, override])
  );

  const payrollExceptionRowsByEmployee = new Map<
    string,
    Array<typeof employeePayrollExceptionRows.$inferSelect>
  >();
  for (const row of payrollExceptionRows) {
    const current = payrollExceptionRowsByEmployee.get(row.employeeId) ?? [];
    current.push(row);
    payrollExceptionRowsByEmployee.set(row.employeeId, current);
  }

  // Pre-compute leave overlap for all employees' leaves once (avoids N eachDayOfInterval calls in the loop below)
  const leaveOverlapBulkCache = new Map<number, number>(
    leaves.map(leave => [leave.id, countLeaveOverlapDays(leave, period.startDate, period.endDate)])
  );
  const leavesByEmployee = new Map<
    string,
    Array<
      typeof employeesLeaveRecords.$inferSelect & {
        leaveTypeLookup: typeof leaveTypes.$inferSelect | null;
        dayDetails?: Array<typeof employeeLeaveRecordDays.$inferSelect>;
      }
    >
  >();
  for (const leave of leaves) {
    const overlapDays = leaveOverlapBulkCache.get(leave.id) ?? 0;
    if (overlapDays <= 0) continue;

    const current = leavesByEmployee.get(leave.employeeId) ?? [];
    current.push(leave);
    leavesByEmployee.set(leave.employeeId, current);
  }

  const installmentsByEmployee = new Map<string, LoanInstallmentWithLoan[]>();
  for (const row of installments) {
    const current = installmentsByEmployee.get(row.loan.employeeId) ?? [];
    current.push({ ...row.installment, loan: row.loan });
    installmentsByEmployee.set(row.loan.employeeId, current);
  }

  const shiftAssignmentsByEmployee = new Map<string, ShiftAssignmentRecord[]>();
  for (const assignment of shiftAssignmentRows) {
    const current = shiftAssignmentsByEmployee.get(assignment.employeeId) ?? [];
    current.push(assignment);
    shiftAssignmentsByEmployee.set(assignment.employeeId, current);
  }

  const weeklyPatternsByEmployee = new Map<string, WeeklyShiftPatternRecord[]>();
  for (const pattern of weeklyPatternRows) {
    const current = weeklyPatternsByEmployee.get(pattern.employeeId) ?? [];
    current.push(pattern);
    weeklyPatternsByEmployee.set(pattern.employeeId, current);
  }

  const accountCodeMap = new Map(allAccountCodes.map((item) => [item.accountCode, item]));
  const computations: EmployeePayrollComputation[] = [];
  const unavailable = new Map<string,string>([...duplicateManualIds].map(id=>[id,"Manual payroll overrides exist in both halves. Retain one explicit monthly override before estimating this employee."]));
  const attendanceLine=createAttendanceRefreshableManualLinePredicate({refreshableExceptionRowIds:loadedExceptions.filter(row=>row.dtrOverrideSource).map(row=>row.id)});
  for (const employeeChunk of chunk(employeesToCompute, PAYROLL_COMPUTATION_CONCURRENCY)) {
    const chunkComputations = await Promise.all(
      employeeChunk.map(async (employee) => {
        const manual = manualPayrollEntryRows.find(entry=>entry.employeeId===employee.id);
        if(duplicateManualIds.has(employee.id) || manual && (selectedGroup === "Monthly" || !manual.lines.some(attendanceLine))) return null;
        const rate = resolvedSalaryByEmployeeId.get(employee.id)?.salary;
        if(options.allowUnavailable && rate?.ignoreContributionDeduction !== true && (!statutoryBundle.sssVersionId || !statutoryBundle.philhealthVersionId || !statutoryBundle.pagibigVersionId || !statutoryBundle.taxVersionId || !statutoryRules.sss.length || !statutoryRules.philhealth.length || !statutoryRules.pagibig.length || !statutoryRules.tax.length)) { unavailable.set(employee.id,"Published contribution or withholding rules are missing or empty. Complete payroll calculation setup before using this estimate."); return null; }
        if(options.allowUnavailable && !(selectedGroup === "Monthly" ? Number(rate?.monthlyRate) > 0 : getDailyRate(rate) > 0)) { unavailable.set(employee.id, "Salary rate is missing. Set an approved salary rate to calculate this estimate."); return null; }
        try { return await computeEmployeePayroll({
          employee,
          monthlyOnce:selectedGroup==="Monthly",
          resolvedSalary:
            resolvedSalaryByEmployeeId.get(employee.id) ??
            ({
              salary: ((employee.salary ?? {}) as ResolvedSalaryRecord),
              adjustmentId: null,
              adjustmentMode: null,
              resolvedFrom: "Base",
            } satisfies ResolvedSalaryForPeriod),
          period,
          holidays: holidaySet,
          shiftAssignments: shiftAssignmentsByEmployee.get(employee.id) ?? [],
          weeklyPatterns: weeklyPatternsByEmployee.get(employee.id) ?? [],
          attendance: attendanceByEmployee.get(employee.id) ?? [],
          attendancePeriodOverride:
            overrides.ignorePeriodOverrides ? null : attendancePeriodOverrideByEmployee.get(employee.id) ?? null,
          attendanceStatusOverridesByDate:
            attendanceDayStatusOverridesByEmployee.get(employee.id) ?? new Map(),
          attendanceDayTypeOverridesByDate:
            attendanceDayTypeOverridesByEmployee.get(employee.id) ?? new Map(),
          calendarDayTypeByDate,
          payrollExceptionRows:
            payrollExceptionRowsByEmployee.get(employee.id) ?? [],
          overtimeRuleRows,
          approvedLeaves: leavesByEmployee.get(employee.id) ?? [],
          leaveTypesByCode,
          recurringEntries: employee.recurringEntries,
          dueInstallments: installmentsByEmployee.get(employee.id) ?? [],
          accountCodes: accountCodeMap,
          customPayrollMap,
          statutoryBundle,
          statutoryRules,
          priorCycleTaxContext: priorCycleTaxContextMap,
          birYearToDateTaxContext: new Map([...birYearToDateTaxContextMap].map(([id,value]) => [id, {...value, deMinimisByType: {...value.deMinimisByType}}])),
        }); } catch(error) { if(!options.allowUnavailable) throw error; unavailable.set(employee.id, error instanceof Error ? error.message : "Calculation unavailable. Review payroll setup."); return null; }
      })
    );
    computations.push(...chunkComputations.filter((value): value is EmployeePayrollComputation => value !== null));
  }
  const baselineComputations = new Map(computations.map(row=>[row.employeeId,row]));
  const materializedManualEntries = overrides.projectManual ? await Promise.all(manualPayrollEntryRows.map(async entry => { const computation=baselineComputations.get(entry.employeeId); return computation ? overrides.projectManual!(entry,computation) : entry; })) : manualPayrollEntryRows;
  for(let index=computations.length-1;index>=0;index--)if(manualPayrollEmployeeIds.has(computations[index].employeeId))computations.splice(index,1);
  computations.push(
    ...materializedManualEntries.filter(entry=>!duplicateManualIds.has(entry.employeeId)).map((entry) =>
      buildManualPayrollComputation(
        entry,
        installmentsByEmployee.get(entry.employeeId) ?? [],
        accountCodeMap,
        period.cycle
      )
    )
  );

  if(selectedGroup==="Daily")for(const computation of computations){
    if(computation.grossPay===0){computation.lines=computation.lines.filter(l=>l.lineType!=="Deduction"&&l.lineType!=="Employer Contribution");computation.totalDeductions=0;computation.employeeContributions=0;computation.employerContributions=0;computation.netPay=0;computation.breakdownNotes=[computation.breakdownNotes,"No work — ₱0. Deductions and loan installments remain unpaid."].filter(Boolean).join(" | ");}
  }
  if(selectedGroup==="Monthly")for(const computation of computations){
    const prior=priorPaid.employees.filter(e=>e.employeeId===computation.employeeId),ids=new Set(prior.map(e=>e.id));
    const regularPaid=prior.reduce((n,e)=>n+Number(e.regularPay),0);
    const paidLines=priorPaid.lines.filter(l=>ids.has(l.payrollRunEmployeeId)).map(l=>({...l,amount:Number(l.amount)}));
    const remaining=remainingMonthlyLines(computation.lines,paidLines,regularPaid);
    computation.lines=remaining.lines.filter(l=>!(l.sourceTable==="loan_installments"&&l.amount===0));
    computation.regularPay=Math.max(0,computation.regularPay-regularPaid);
    computation.grossPay=remaining.lines.filter(l=>l.lineType==="Earning").reduce((n,l)=>n+l.amount,0);
    computation.taxablePay=Math.max(0,computation.taxablePay-prior.reduce((n,e)=>n+Number(e.taxablePay),0));
    computation.nonTaxablePay=Math.max(0,computation.nonTaxablePay-prior.reduce((n,e)=>n+Number(e.nonTaxablePay),0));
    computation.totalDeductions=remaining.lines.filter(l=>l.lineType==="Deduction").reduce((n,l)=>n+l.amount,0);
    computation.employeeContributions=remaining.lines.filter(l=>l.lineType==="Deduction"&&["SSS","PHILHEALTH","PAGIBIG","TAX"].includes(l.code)).reduce((n,l)=>n+l.amount,0);
    computation.employerContributions=remaining.lines.filter(l=>l.lineType==="Employer Contribution").reduce((n,l)=>n+l.amount,0);
    computation.netPay=computation.grossPay-computation.totalDeductions;
    if(remaining.credited||remaining.excess)computation.breakdownNotes=[computation.breakdownNotes,`Posted amounts credited: ${remaining.credited.toFixed(2)}. Unrecovered excess: ${remaining.excess.toFixed(2)}; review explicitly.`].filter(Boolean).join("\n");
  }
  for (let index = 0; index < computations.length; index += 1) {
    computations[index] = reconcileStoredPayrollAmounts(computations[index]);
  }
  const shortfallLedger = await loadShortfallBalances(computations.map(row => row.employeeId), period.startDate, database);
  for (let index = 0; index < computations.length; index += 1) {
    const computation = computations[index];
    const recovery = allocateShortfallRecovery(shortfallLedger.balances, computation.employeeId, computation.netPay);
    computation.lines.push(...recovery.map(recoveryLine));
    computations[index] = reconcileStoredPayrollAmounts(computation);
  }
  const inputSnapshot={payrollGroup:selectedGroup,earningMonth:earningMonth(period),payoutHalf:period.cycle,postedPaymentDigest:priorPaid.digest,payouts:eligibleEmployees.map(e=>[e.id,payouts.get(e.id)??"B"]),shortfallPolicy:SHORTFALL_POLICY,shortfallDigest:shortfallLedger.digest,shortfallBalances:shortfallLedger.balances};
  return { computations, unavailable, eligibleEmployees, payouts, priorPaid, shortfallLedger, inputSnapshot };

    }
  };
}

export async function createOrRecomputePayrollRun(
  payrollPeriodId: string,
  actorUserId: string,
  options: Pick<PayrollPreflightOptions, "bypassTemporaryReadinessCategories" | "payrollGroup" | "branchIds"> & {requestId?:string;expectedRunId?:string|null} = {}
) {
  const selectedGroup=options.payrollGroup??"Daily";
  const request=options.requestId?validateComputeRequest({requestId:options.requestId,branchIds:options.branchIds,expectedRunId:options.expectedRunId,periodId:payrollPeriodId,group:selectedGroup,bypass:options.bypassTemporaryReadinessCategories===true}):null;
  if(request){const receipt=await findComputeReceipt(actorUserId,request);if(receipt)return db.query.payrollRuns.findFirst({where:eq(payrollRuns.id,receipt.runId),with:{payrollPeriod:true,employees:{with:{lines:true}}}});}
  if(selectedGroup==="Monthly"&&!await payrollGroupsInstalled())throw new PayrollValidationError("Install the payroll-group migration before computing monthly salary.");
  if(options.branchIds!==undefined && (selectedGroup!=="Daily" || !Array.isArray(options.branchIds)))throw new PayrollValidationError("Invalid Daily payroll branches.");
  const members=options.branchIds?Object.keys((await selectDailyBranches(payrollPeriodId,options.branchIds)).assignments):undefined;
  const attendanceSourceInput = selectedGroup==="Monthly"?null:await assertAttendanceSourceReady(payrollPeriodId,db,members);
  await ensurePayrollFoundationData();

  const storedPeriod = await getPayrollPeriod(payrollPeriodId);
  const period=storedPeriod&&selectedGroup==="Monthly"?{...storedPeriod,...monthRange(storedPeriod)}:storedPeriod;
  if (!period) {
    throw new Error("Payroll period not found.");
  }

  if (period.payrollTerms !== "Semi-Monthly") {
    throw new Error("Only semi-monthly payroll periods are supported in v1.");
  }

  const preflight = await preflightPayroll(payrollPeriodId, options);
  if (!preflight.canCompute) {
    const blockerCount =
      preflight.statutoryBlockers.length +
      preflight.employeeReadiness.reduce(
        (total, employee) => total + employee.blockers.length,
        0
      );
    throw new Error(
      `Payroll preflight failed with ${blockerCount} blocker(s). Resolve payroll readiness checks before computing ${period.code}.`
    );
  }

  await assertRequiredStatutoryRulesPublished({
    asOfDate: period.adjustedPayDate,
    payrollTerms: "Semi-Monthly",
  });

  return db.transaction(async (tx) => {
    await lockAttendancePayrollInput(tx);
    if(request){const receipt=await findComputeReceipt(actorUserId,request,tx);if(receipt)return tx.query.payrollRuns.findFirst({where:eq(payrollRuns.id,receipt.runId),with:{payrollPeriod:true,employees:{with:{lines:true}}}});}
    // Read and calculate under the same lock as manager input saves and payroll
    // transitions. An earlier calculation must not overwrite a newer input save.
    const scope=options.branchIds ? await selectDailyBranches(payrollPeriodId,options.branchIds,tx) : undefined;
    if(scope){
      const check=await tx.execute(sql`select to_regclass('public.daily_payroll_posting_claims') is not null as installed`);
      if(!check.rows[0]?.installed) throw new PayrollValidationError("Install the Daily branch payroll migration before computing.");
      if((await dailyProtection(tx,payrollPeriodId)).whole) throw new PayrollValidationError("This period already has a company-wide posting.");
      const readyIds=new Set(preflight.employeeReadiness.map(e=>e.employeeId));
      if(readyIds.size!==Object.keys(scope.assignments).length || Object.keys(scope.assignments).some(id=>!readyIds.has(id))) throw new PayrollValidationError("Employee assignments changed. Run readiness again.");
    }
    const calculator = await loadPayrollCalculation(period, selectedGroup, tx, {employeeIds:scope?Object.keys(scope.assignments):undefined});
    const { computations, eligibleEmployees, payouts, priorPaid, shortfallLedger, inputSnapshot:baseSnapshot } = await calculator.calculate();
    if(scope)await verifyBranchRun(tx,payrollPeriodId,scope,computations.map(row=>row.employeeId));
    const inputSnapshot=scope?{...baseSnapshot,branchScope:scope}:baseSnapshot;
    if(selectedGroup==="Daily")await confirmAttendanceSourcePayrollInput(tx, payrollPeriodId, attendanceSourceInput,scope?Object.keys(scope.assignments):undefined);
    const currentShortfalls = await loadShortfallBalances(computations.map(row => row.employeeId), period.startDate, tx);
    if (currentShortfalls.digest !== shortfallLedger.digest) throw new PayrollValidationError("Shortfall balances changed during calculation. Recompute to use the latest balances.");
    const currentPaid=await postedMonthPayments(period,eligibleEmployees.map(e=>e.id),tx);
    if(currentPaid.digest!==priorPaid.digest)throw new PayrollValidationError("Posted payments changed during calculation. Recompute to credit the latest payments.");
    const [latest] = await tx
      .select()
      .from(payrollRuns)
      .where(and(eq(payrollRuns.payrollPeriodId, payrollPeriodId),eq(payrollRuns.runType,"Regular"),sql`coalesce(${payrollRuns.inputSnapshot}->>'payrollGroup','Legacy')=${selectedGroup}`))
      .orderBy(desc(payrollRuns.createdAt))
      .limit(1);

    const latestRunForPeriod=scope && latest?.status==="Posted" ? undefined : latest;
    const active=latestRunForPeriod && latestRunForPeriod.status!=="Void" ? latestRunForPeriod : null;
    if(scope && (options.expectedRunId??null)!==(active?.id??null))throw new PayrollValidationError("The active payroll run changed. Reload before calculating.");
    if(!scope && selectedGroup==="Daily" && (savedBranches(latest?.inputSnapshot) || (await dailyProtection(tx,payrollPeriodId)).ids.size))
      throw new PayrollValidationError("Select remaining branches in Daily payroll before computing.");
    if(latestRunForPeriod?.status==="Posted")throw new PayrollValidationError("This payroll group is already posted. Use an explicit adjustment instead of another regular payout.");
    if(selectedGroup==="Monthly"){
      const currentPayouts=await monthlyPayouts(earningMonth(period),tx);
      if(eligibleEmployees.some(e=>(currentPayouts.get(e.id)??"B")!==(payouts.get(e.id)??"B")))throw new PayrollValidationError("Payout settings changed during calculation. Recompute this group.");
    }
    const [highestRun]=await tx.select({number:sql<number>`coalesce(max(${payrollRuns.runNumber}),0)::int`}).from(payrollRuns).where(eq(payrollRuns.payrollPeriodId,payrollPeriodId));
    let runId: string;

    if (
      !latestRunForPeriod ||
      latestRunForPeriod.status === "Void"
    ) {
      const [createdRun] = await tx
        .insert(payrollRuns)
        .values({
          payrollPeriodId,
          runNumber: (highestRun?.number ?? 0) + 1,
          status: "Draft",
          inputSnapshot,
          computedAt: new Date(),
          computedByUserId: actorUserId,
        })
        .returning();
      runId = createdRun.id;
    } else {
      if (
        latestRunForPeriod.status !== "Draft" &&
        latestRunForPeriod.status !== "Stale"
      ) {
        throw new Error(
          `Payroll period ${period.code} already has a ${latestRunForPeriod.status.toLowerCase()} run. Recompute is only allowed from Draft or Stale.`
        );
      }

      runId = latestRunForPeriod.id;
      const existingRunEmployees = await tx
        .select({ id: payrollRunEmployees.id })
        .from(payrollRunEmployees)
        .where(eq(payrollRunEmployees.payrollRunId, runId));

      const existingRunEmployeeIds = existingRunEmployees.map((item) => item.id);
      if (existingRunEmployeeIds.length > 0) {
        await tx
          .delete(payrollRunLines)
          .where(inArray(payrollRunLines.payrollRunEmployeeId, existingRunEmployeeIds));
      }
      await tx
        .delete(payrollRunEmployees)
        .where(eq(payrollRunEmployees.payrollRunId, runId));
      await tx
        .update(payrollRuns)
        .set({
          inputSnapshot,
          status: "Draft",
          computedAt: new Date(),
          computedByUserId: actorUserId,
          reviewedAt: null,
          reviewedByUserId: null,
          approvedAt: null,
          approvedByUserId: null,
          postedAt: null,
          postedByUserId: null,
          voidedByUserId: null,
          voidReason: null,
        })
        .where(eq(payrollRuns.id, runId));
    }

    const insertedRunEmployees =
      computations.length === 0
        ? []
        : await tx
            .insert(payrollRunEmployees)
            .values(
              computations.map((computation) => ({
                payrollRunId: runId,
                employeeId: computation.employeeId,
                employeeNoSnapshot: computation.employeeNoSnapshot,
                employeeNameSnapshot: computation.employeeNameSnapshot,
                salaryAdjustmentId: computation.salaryAdjustmentId,
                salaryAdjustmentMode: computation.salaryAdjustmentMode,
                regularPay: computation.regularPay.toFixed(2),
                grossPay: computation.grossPay.toFixed(2),
                taxablePay: computation.taxablePay.toFixed(2),
                nonTaxablePay: computation.nonTaxablePay.toFixed(2),
                totalDeductions: computation.totalDeductions.toFixed(2),
                employeeContributions: computation.employeeContributions.toFixed(2),
                employerContributions: computation.employerContributions.toFixed(2),
                netPay: computation.netPay.toFixed(2),
                breakdownNotes: computation.breakdownNotes,
              }))
            )
            .returning({
              id: payrollRunEmployees.id,
              employeeId: payrollRunEmployees.employeeId,
            });

    const runEmployeeIdByEmployeeId = new Map(
      insertedRunEmployees.map((employee) => [employee.employeeId, employee.id])
    );
    const lineRows = computations.flatMap((computation) => {
      const payrollRunEmployeeId = runEmployeeIdByEmployeeId.get(
        computation.employeeId
      );

      if (!payrollRunEmployeeId) return [];

      return computation.lines.map((line) => ({
        payrollRunEmployeeId,
        lineType: line.lineType,
        code: line.code,
        description: line.description,
        amount: line.amount.toFixed(2),
        quantity: line.quantity != null ? line.quantity.toFixed(2) : null,
        rate: line.rate != null ? line.rate.toFixed(4) : null,
        taxable: line.taxable ?? false,
        month13thEligible: line.month13thEligible ?? false,
        birTaxCategory: line.birTaxCategory ?? null,
        birDeMinimisType: line.birDeMinimisType ?? null,
        sourceTable: line.sourceTable ?? null,
        sourceId: line.sourceId ?? null,
      }));
    });

    for (const rows of chunk(lineRows, 500)) {
      if (rows.length === 0) continue;
      await tx.insert(payrollRunLines).values(rows);
    }

    await recordPayrollRunEvent({
      payrollRunId: runId,
      actorUserId,
      eventType: "Computed",
      notes: JSON.stringify({ attendanceSourceInputRunId: await runAttendanceVersion(tx, payrollPeriodId,scope?Object.keys(scope.assignments):undefined) }),
      fromStatus: latestRunForPeriod?.status ?? null,
      toStatus: "Draft",
      database: tx,
    });

    if(request)await recordComputeReceipt(actorUserId,request,runId,tx);
    return tx.query.payrollRuns.findFirst({
      where: eq(payrollRuns.id, runId),
      with: {
        payrollPeriod: true,
        employees: {
          with: {
            lines: true,
          },
        },
      },
    });
  });
}

export async function transitionPayrollRunStatus(
  payrollRunId: string,
  nextStatus: PayrollRunTransitionStatus,
  actorUserId: string,
  notes?: string | null,
  database: typeof db = db,
  authorization: { actorRole?: string | null; acknowledgeShortfalls?: boolean } = {}
) {
  return database.transaction(async tx => {
    await lockAttendancePayrollInput(tx);
    await tx.execute(sql`select id from payroll_periods where id = (select payroll_period_id from payroll_runs where id = ${payrollRunId}) for update`);
    await tx.execute(sql`select id from payroll_runs where id = ${payrollRunId} for update`);
    const run = await tx.query.payrollRuns.findFirst({
      where: eq(payrollRuns.id, payrollRunId),
      with: {
        payrollPeriod: true,
        employees: {
          with: {
            lines: true,
          },
        },
      },
    });

    if (!run) {
      throw new Error("Payroll run not found.");
    }

    if (isSameStatusTransition(run.status, nextStatus)) {
      return run;
    }

    ensurePayrollTransitionAllowed(run.status, nextStatus);
    const operatorNote = assertPayrollOperator({nextStatus, actorUserId, actorRole: authorization.actorRole, reviewedByUserId: run.reviewedByUserId, approvedByUserId: run.approvedByUserId});
    if (operatorNote) notes = [notes, operatorNote].filter(Boolean).join(" ");
    const shortfalls = run.runType === "Regular" ? run.employees.filter(employee => payrollCents(employee.netPay) < 0) : [];
    if (nextStatus === "Approved" && shortfalls.length) {
      if (!authorization.acknowledgeShortfalls) throw new PayrollValidationError("Review deduction shortfalls before approving. These employees receive no transfer; posting will carry their shortfalls forward for automatic deduction from future positive pay.");
      notes = [notes, `Deduction shortfalls acknowledged: ${shortfalls.map(employee => `${employee.employeeNoSnapshot} PHP ${(-payrollCents(employee.netPay) / 100).toFixed(2)}`).join(", ")}. Calculated deductions retained; zero transfer; automatic future deduction from available positive pay after current deductions, oldest shortfall first, starting only on posting.`].filter(Boolean).join(" ");
    }
    if (nextStatus !== "Void") {
      if (!run.payrollPeriod) {
        throw new Error("Payroll period not found.");
      }
      const scope=savedBranches(run.inputSnapshot);
      if(scope && run.runType==="Regular")await verifyBranchRun(tx,run.payrollPeriodId,scope,run.employees.map(e=>e.employeeId));
      run.inputSnapshot = await assertShortfallRecoveryCurrent(run, tx);
      if (nextStatus === "Posted") await assertShortfallReversal(run, tx);
      const group=runPayrollGroup(run.inputSnapshot);
      if(group!=="Monthly"){
        await assertNoUnresolvedHeldDtrRowsForPayrollTransition(run.payrollPeriod, tx,scope?new Set(run.employees.map(e=>e.employeeId)):undefined);
        await assertAttendancePayrollSnapshot(tx, run.payrollPeriodId, run.id,scope?run.employees.map(e=>e.employeeId):undefined);
      }else{
        const paid=await postedMonthPayments(run.payrollPeriod,run.employees.map(e=>e.employeeId),tx);
        if(paid.digest!==run.inputSnapshot?.postedPaymentDigest)throw new PayrollValidationError("Posted monthly payments changed. Recompute to credit payments before continuing.");
        const settings=await monthlyPayouts(earningMonth(run.payrollPeriod),tx);
        if(run.employees.some(e=>(settings.get(e.employeeId)??"B")!==run.payrollPeriod!.cycle))throw new PayrollValidationError("Monthly payout settings changed. Recompute this group.");
      }
    }

    if (nextStatus === "Posted") {
      const lockedRun = run;
      if(runPayrollGroup(run.inputSnapshot)!=="Monthly"&&run.runType==="Regular"&&run.employees.length){
        const overlap=await tx.select({id:payrollRunEmployees.id}).from(payrollRunEmployees).innerJoin(payrollRuns,eq(payrollRuns.id,payrollRunEmployees.payrollRunId)).where(and(or(eq(payrollRuns.payrollPeriodId,run.payrollPeriodId),and(sql`${payrollRuns.payrollPeriodId} in (select id from payroll_periods where year=${run.payrollPeriod!.year} and month=${run.payrollPeriod!.month})`,or(sql`${payrollRuns.inputSnapshot}->>'payrollGroup'='Monthly'`,sql`coalesce(${payrollRuns.inputSnapshot}->>'payrollGroup','Legacy')='Legacy' and ${payrollRunEmployees.breakdownNotes} like '%Monthly Rate%'`))),eq(payrollRuns.status,"Posted"),eq(payrollRuns.runType,"Regular"),inArray(payrollRunEmployees.employeeId,run.employees.map(e=>e.employeeId))));
        if(overlap.length)throw new PayrollValidationError("An employee already has posted regular pay in this period, including legacy payroll. Use an adjustment to avoid paying twice.");
      }
      const loanLines =
        lockedRun.runType === "Reversal"
          ? []
          : lockedRun.employees.flatMap((employeeRun) =>
              employeeRun.lines
                .filter(
                  (line) =>
                    line.sourceTable === "loan_installments" &&
                    line.sourceId
                )
                .map((line) => ({
                  employeeRunId: employeeRun.id,
                  installmentId: line.sourceId!,
                  amount: line.amount,
                }))
            );
      const installmentIds = [
        ...new Set(loanLines.map((line) => line.installmentId)),
      ];

      if (installmentIds.length > 0) {
        const [installmentRows, existingPayrollPayments] = await Promise.all([
          tx.query.loanInstallments.findMany({
            where: inArray(loanInstallments.id, installmentIds),
          }),
          tx.query.loanPayments.findMany({
            where: and(
              inArray(loanPayments.installmentId, installmentIds),
              eq(loanPayments.source, "Payroll")
            ),
          }),
        ]);
        const installmentById = new Map(
          installmentRows.map((installment) => [installment.id, installment])
        );
        const existingPayrollPaymentIds = new Set(
          existingPayrollPayments
            .map((payment) => payment.installmentId)
            .filter((id): id is string => Boolean(id))
        );
        const loanIds = [
          ...new Set(installmentRows.map((installment) => installment.loanId)),
        ];
        const loanRows =
          loanIds.length === 0
            ? []
            : await tx.query.employeesLoans.findMany({
                where: inArray(employeesLoans.id, loanIds),
              });
        const inactiveLoan = loanRows.find(
          (loan) => loan.status !== "Active" || loan.deletedAt
        );
        if (inactiveLoan) {
          throw new Error(
            `Payroll run contains a scheduled loan deduction for inactive loan ${inactiveLoan.loanReferenceNumber}. Recompute payroll before posting.`
          );
        }
        const loanById = new Map(loanRows.map((loan) => [loan.id, loan]));
        const today = format(new Date(), "yyyy-MM-dd");
        const now = new Date();

        // Collect all writes first, then batch-execute to avoid serial round-trips per loan
        const installmentIdsToMark: string[] = [];
        const paymentRowsToInsert: Parameters<typeof tx.insert>[0] extends never
          ? never[]
          : Array<{
              loanId: string;
              installmentId: string;
              payrollRunEmployeeId: string;
              paymentDate: string;
              amountPaid: string;
              source: "Payroll";
              remarks: string;
            }> = [];
        const loanUpdatesByLoanId = new Map<
          string,
          { loanBalance: string; status: "Active" | "Paid" | "Inactive"; loanPaymentDate: string | null; updatedAt: Date }
        >();

        for (const loanLine of loanLines) {
          if (existingPayrollPaymentIds.has(loanLine.installmentId)) continue;

          const installment = installmentById.get(loanLine.installmentId);
          if (!installment) continue;

          const loan = loanById.get(installment.loanId);
          if (!loan) continue;

          const nextBalance = applyLoanPaymentToBalance({
            currentBalance: toAmount(loan.loanBalance),
            amountPaid: toAmount(loanLine.amount),
          });

          installmentIdsToMark.push(installment.id);

          paymentRowsToInsert.push({
            loanId: loan.id,
            installmentId: installment.id,
            payrollRunEmployeeId: loanLine.employeeRunId,
            paymentDate: today,
            amountPaid: toAmount(loanLine.amount).toFixed(2),
            source: "Payroll",
            remarks: `Auto-posted from payroll run ${lockedRun.id}`,
          });

          const updatedLoan = {
            loanBalance: nextBalance.toFixed(2),
            status: (nextBalance <= 0 ? "Paid" : loan.status) as "Active" | "Paid" | "Inactive",
            loanPaymentDate: nextBalance <= 0 ? today : loan.loanPaymentDate,
            updatedAt: now,
          };
          loanUpdatesByLoanId.set(loan.id, updatedLoan);

          // Track running balance so multi-installment loans accumulate correctly
          loanById.set(loan.id, { ...loan, ...updatedLoan });
          existingPayrollPaymentIds.add(loanLine.installmentId);
        }

        // Batch execute: single UPDATE for all installments, single INSERT for all payments,
        // concurrent UPDATEs per unique loan (usually just a few)
        if (installmentIdsToMark.length > 0) {
          await Promise.all([
            tx
              .update(loanInstallments)
              .set({ status: "Paid", updatedAt: now })
              .where(inArray(loanInstallments.id, installmentIdsToMark)),
            tx.insert(loanPayments).values(paymentRowsToInsert),
            ...Array.from(loanUpdatesByLoanId.entries()).map(([loanId, updates]) =>
              tx.update(employeesLoans).set(updates).where(eq(employeesLoans.id, loanId))
            ),
          ]);
        }
      }

      await tx
        .update(payrollRuns)
        .set({
          status: nextStatus,
          inputSnapshot: run.inputSnapshot,
          postedAt: new Date(),
          postedByUserId: actorUserId,
          updatedAt: new Date(),
        })
        .where(eq(payrollRuns.id, payrollRunId));

      const grouped=runPayrollGroup(lockedRun.inputSnapshot)!=="Legacy";
      const monthChoices=grouped?await monthlyPayouts(earningMonth(lockedRun.payrollPeriod!),tx):new Map();
      const monthlyEmployees=grouped?(await tx.query.employees.findMany({where:and(isNull(employees.deletedAt),eq(employees.employeeType,DEFAULT_EMPLOYEE_TYPE)),with:{salary:true,generalInfo:true}})).filter(e=>payrollGroup(e.salary)==="Monthly"&&isPayrollEligibleEmploymentStatus(e.generalInfo?.employmentStatus)&&["Monthly","Semi-Monthly"].includes(e.generalInfo?.payrollTerms??"")&&(!e.generalInfo?.separationDate||e.generalInfo.separationDate>=monthRange(lockedRun.payrollPeriod!).startDate)):[];
      const monthlyDue=monthlyEmployees.some(e=>(monthChoices.get(e.id)??"B")===lockedRun.payrollPeriod!.cycle);
      const postedGroups=grouped?(await tx.select({snapshot:payrollRuns.inputSnapshot}).from(payrollRuns).where(and(eq(payrollRuns.payrollPeriodId,lockedRun.payrollPeriodId),eq(payrollRuns.status,"Posted")))).map(r=>runPayrollGroup(r.snapshot)):[];
      const daily=await dailyProtection(tx,lockedRun.payrollPeriodId);
      const dailyComplete=postedGroups.includes("Daily") && (daily.whole || !(await dailyRoster(lockedRun.payrollPeriodId,tx)).remaining.size);
      if (lockedRun.runType === "Regular" && (!grouped||dailyComplete&&(!monthlyDue||postedGroups.includes("Monthly")))) {
        await tx
          .update(payrollPeriods)
          .set({ status: "Processed", updatedAt: new Date() })
          .where(eq(payrollPeriods.id, lockedRun.payrollPeriodId));
      }

      await recordPayrollRunEvent({
        payrollRunId,
        actorUserId,
        eventType: "Posted",
        fromStatus: lockedRun.status,
        toStatus: nextStatus,
        notes,
        database: tx,
      });

      return tx.query.payrollRuns.findFirst({
        where: eq(payrollRuns.id, payrollRunId),
        with: {
          payrollPeriod: true,
          employees: {
            with: {
              lines: true,
            },
          },
        },
      });
    }

    const eventType =
      nextStatus === "Reviewed"
        ? "Reviewed"
        : nextStatus === "Approved"
          ? "Approved"
          : "Voided";

    const now = new Date();

    await tx
      .update(payrollRuns)
      .set({
        status: nextStatus,
        inputSnapshot: run.inputSnapshot,
        reviewedAt: nextStatus === "Reviewed" ? now : run.reviewedAt,
        reviewedByUserId: nextStatus === "Reviewed" ? actorUserId : run.reviewedByUserId,
        approvedAt: nextStatus === "Approved" ? now : run.approvedAt,
        approvedByUserId: nextStatus === "Approved" ? actorUserId : run.approvedByUserId,
        voidedByUserId: nextStatus === "Void" ? actorUserId : run.voidedByUserId,
        voidReason: nextStatus === "Void" ? notes ?? null : run.voidReason,
        updatedAt: now,
      })
      .where(eq(payrollRuns.id, payrollRunId));

    if (nextStatus === "Void") {
      const retainedHeldAccountCodeRows = await tx
        .select({
          id: employeePayrollExceptionRows.id,
          employeeId: employeePayrollExceptionRows.employeeId,
        })
        .from(employeePayrollExceptionRows)
        .where(
          and(
            eq(employeePayrollExceptionRows.payrollPeriodId, run.payrollPeriodId),
            inArray(
              employeePayrollExceptionRows.dtrOverrideSource,
              HELD_DTR_EXCEPTION_SOURCES
            )
          )
        );
      const deletedAccountCodeRows = await tx
        .delete(employeePayrollExceptionRows)
        .where(
          and(
            eq(employeePayrollExceptionRows.payrollPeriodId, run.payrollPeriodId),
            or(
              isNull(employeePayrollExceptionRows.dtrOverrideSource),
              notInArray(
                employeePayrollExceptionRows.dtrOverrideSource,
                HELD_DTR_EXCEPTION_SOURCES
              )
            )
          )
        )
        .returning({
          id: employeePayrollExceptionRows.id,
          employeeId: employeePayrollExceptionRows.employeeId,
        });
      const affectedEmployeeIds = [
        ...new Set(deletedAccountCodeRows.map((row) => row.employeeId)),
      ];
      const activeImportBatches = await tx
        .select({ id: payrollAccountCodeImportBatches.id })
        .from(payrollAccountCodeImportBatches)
        .where(
          and(
            eq(payrollAccountCodeImportBatches.payrollPeriodId, run.payrollPeriodId),
            isNull(payrollAccountCodeImportBatches.revertedAt)
          )
        );
      const activeImportBatchIds = activeImportBatches.map((batch) => batch.id);

      if (activeImportBatchIds.length > 0) {
        await tx
          .update(payrollAccountCodeImportItems)
          .set({
            revertedAt: now,
            revertedByUserId: actorUserId,
            updatedAt: now,
          })
          .where(
            and(
              inArray(payrollAccountCodeImportItems.batchId, activeImportBatchIds),
              isNull(payrollAccountCodeImportItems.revertedAt)
            )
          );
        await tx
          .update(payrollAccountCodeImportBatches)
          .set({
            revertedAt: now,
            revertedByUserId: actorUserId,
            updatedAt: now,
          })
          .where(inArray(payrollAccountCodeImportBatches.id, activeImportBatchIds));
      }

      await recordAdminAuditEvent({
        actorUserId,
        entityType: "employee_payroll_exception_rows",
        entityId: `${run.payrollPeriodId}:void:${payrollRunId}`,
        action: "payroll.exception_rows.cleared_for_voided_run",
        details: {
          payrollRunId,
          payrollPeriodId: run.payrollPeriodId,
          payrollPeriodCode: run.payrollPeriod?.code ?? null,
          deletedNonHeldAccountCodeRowCount: deletedAccountCodeRows.length,
          retainedHeldAccountCodeRowCount: retainedHeldAccountCodeRows.length,
          affectedEmployeeCount: affectedEmployeeIds.length,
          clearedImportBatchCount: activeImportBatchIds.length,
        },
        database: tx,
      });
    }

    await recordPayrollRunEvent({
      payrollRunId,
      actorUserId,
      eventType,
      fromStatus: run.status,
      toStatus: nextStatus,
      notes,
      database: tx,
    });

    return tx.query.payrollRuns.findFirst({
      where: eq(payrollRuns.id, payrollRunId),
      with: {
        payrollPeriod: true,
        employees: {
          with: {
            lines: true,
          },
        },
      },
    });
  });
}

export async function getPayrollRun(runId: string) {
  return db.query.payrollRuns.findFirst({
    where: eq(payrollRuns.id, runId),
    with: {
      payrollPeriod: true,
      employees: {
        with: {
          lines: true,
        },
      },
    },
  });
}
