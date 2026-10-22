import { db } from "@/db";
import {
  authAccounts,
  department,
  employeeTaxProfiles,
  employees,
  employeesGeneralInfo,
  employeesOtherReferences,
  employeesSalary,
  employeesTimekeeping,
  payrollPeriods,
} from "@/db/schema";
import {
  evaluateEmployeeReadiness,
  type EmployeeReadinessStatus,
  type ReadinessPeriod,
} from "@/lib/readiness/employee";
import { and, asc, eq, ilike, isNull, or, sql } from "drizzle-orm";

export const EMPLOYEE_READINESS_PAGE_SIZE = 50;
const MAX_DASHBOARD_EMPLOYEES = 10_001;

export type EmployeeReadinessDashboardFilters = {
  periodId?: string;
  search?: string;
  departmentId?: number;
  readiness?: EmployeeReadinessStatus;
  employmentStatus?: string;
  accountStatus?: string;
  page?: number;
};

function todayInManila() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

export async function listReadinessPeriods(database: typeof db = db) {
  return database
    .select({
      id: payrollPeriods.id,
      code: payrollPeriods.code,
      startDate: payrollPeriods.startDate,
      endDate: payrollPeriods.endDate,
      status: payrollPeriods.status,
    })
    .from(payrollPeriods)
    .where(eq(payrollPeriods.payrollTerms, "Semi-Monthly"))
    .orderBy(asc(payrollPeriods.startDate));
}

export async function getEmployeeReadinessDashboard(
  filters: EmployeeReadinessDashboardFilters,
  options: { database?: typeof db; onQuery?: (name: string) => void } = {},
) {
  const database = options.database ?? db;
  options.onQuery?.("readiness-periods");
  const periods = await listReadinessPeriods(database);
  const today = todayInManila();
  const selectedPeriod =
    periods.find((period) => period.id === filters.periodId) ??
    periods.find(
      (period) => period.status === "Open" && period.endDate >= today,
    ) ??
    periods.at(-1) ??
    null;

  if (!selectedPeriod) {
    return {
      periods,
      selectedPeriod: null,
      rows: [],
      total: 0,
      page: 1,
      pageCount: 1,
      truncated: false,
      counts: { Ready: 0, Warning: 0, Blocked: 0, Ineligible: 0 },
    };
  }

  const conditions = [
    eq(employees.employeeType, "EMP" as const),
    isNull(employees.deletedAt),
  ];
  const search = filters.search?.trim();
  if (search) {
    const pattern = `%${search}%`;
    conditions.push(
      or(
        ilike(employees.employeeNo, pattern),
        ilike(employees.firstName, pattern),
        ilike(employees.lastName, pattern),
        ilike(employeesOtherReferences.email, pattern),
        ilike(
          sql<string>`concat_ws(' ', ${employees.firstName}, ${employees.middleName}, ${employees.lastName})`,
          pattern,
        ),
      )!,
    );
  }

  options.onQuery?.("employee-readiness-source");
  const sourceRows = await database
    .select({
      employeeId: employees.id,
      employeeNo: employees.employeeNo,
      firstName: employees.firstName,
      middleName: employees.middleName,
      lastName: employees.lastName,
      dateHired: employeesGeneralInfo.dateHired,
      separationDate: employeesGeneralInfo.separationDate,
      employmentStatus: employeesGeneralInfo.employmentStatus,
      payrollMode: employeesGeneralInfo.payrollMode,
      payrollTerms: employeesGeneralInfo.payrollTerms,
      departmentId: employeesGeneralInfo.departmentId,
      departmentName: department.name,
      taxIdNumber: employeesGeneralInfo.taxIdNumber,
      sssNumber: employeesGeneralInfo.sssNumber,
      philhealthNumber: employeesGeneralInfo.philhealthNumber,
      pagIbigNumber: employeesGeneralInfo.pagIbigNumber,
      legacyTaxStatus: employeesGeneralInfo.taxStatus,
      dailyRate: employeesSalary.dailyRate,
      monthlyRate: employeesSalary.monthlyRate,
      bankAccountNo: employeesOtherReferences.bankAccountNo,
      positionId: employeesOtherReferences.positionId,
      email: employeesOtherReferences.email,
      timekeepingId: employeesTimekeeping.timekeepingId,
      taxProfileId: employeeTaxProfiles.id,
      taxProfileStatus: employeeTaxProfiles.taxStatus,
      accountStatus: authAccounts.status,
    })
    .from(employees)
    .leftJoin(
      employeesGeneralInfo,
      and(
        eq(employees.id, employeesGeneralInfo.employeeId),
        isNull(employeesGeneralInfo.deletedAt),
      ),
    )
    .leftJoin(
      employeesSalary,
      and(
        eq(employees.id, employeesSalary.employeeId),
        isNull(employeesSalary.deletedAt),
      ),
    )
    .leftJoin(
      employeesOtherReferences,
      and(
        eq(employees.id, employeesOtherReferences.employeeId),
        isNull(employeesOtherReferences.deletedAt),
      ),
    )
    .leftJoin(
      employeesTimekeeping,
      and(
        eq(employees.id, employeesTimekeeping.employeeId),
        isNull(employeesTimekeeping.deletedAt),
      ),
    )
    .leftJoin(department, eq(employeesGeneralInfo.departmentId, department.id))
    .leftJoin(employeeTaxProfiles, eq(employees.id, employeeTaxProfiles.employeeId))
    .leftJoin(authAccounts, eq(employees.id, authAccounts.employeeId))
    .where(and(...conditions))
    .orderBy(
      asc(employees.lastName),
      asc(employees.firstName),
      asc(employees.employeeNo),
    )
    .limit(MAX_DASHBOARD_EMPLOYEES);

  const period: ReadinessPeriod = selectedPeriod;
  const evaluated = sourceRows.map((row) => ({
    source: row,
    readiness: evaluateEmployeeReadiness(
      {
        employeeId: row.employeeId,
        employeeNo: row.employeeNo,
        firstName: row.firstName,
        middleName: row.middleName,
        lastName: row.lastName,
        generalInfo: {
          dateHired: row.dateHired,
          separationDate: row.separationDate,
          employmentStatus: row.employmentStatus,
          payrollMode: row.payrollMode,
          payrollTerms: row.payrollTerms,
          departmentId: row.departmentId,
          taxIdNumber: row.taxIdNumber,
          sssNumber: row.sssNumber,
          philhealthNumber: row.philhealthNumber,
          pagIbigNumber: row.pagIbigNumber,
          taxStatus: row.legacyTaxStatus,
        },
        salary: { dailyRate: row.dailyRate, monthlyRate: row.monthlyRate },
        references: {
          bankAccountNo: row.bankAccountNo,
          positionId: row.positionId,
          email: row.email,
        },
        timekeeping: { timekeepingId: row.timekeepingId },
        taxProfile: row.taxProfileId
          ? { taxStatus: row.taxProfileStatus }
          : null,
        accountStatus: row.accountStatus,
      },
      period,
    ),
  }));

  const filtered = evaluated.filter(({ source, readiness }) => {
    if (filters.departmentId && source.departmentId !== filters.departmentId) return false;
    if (filters.readiness && readiness.status !== filters.readiness) return false;
    if (
      filters.employmentStatus &&
      source.employmentStatus !== filters.employmentStatus
    ) return false;
    if (filters.accountStatus === "NotProvisioned" && source.accountStatus !== null) {
      return false;
    }
    if (
      filters.accountStatus &&
      filters.accountStatus !== "NotProvisioned" &&
      source.accountStatus !== filters.accountStatus
    ) return false;
    return true;
  });

  const counts = { Ready: 0, Warning: 0, Blocked: 0, Ineligible: 0 };
  for (const item of filtered) counts[item.readiness.status] += 1;

  const pageCount = Math.max(
    1,
    Math.ceil(filtered.length / EMPLOYEE_READINESS_PAGE_SIZE),
  );
  const page = Math.min(Math.max(1, filters.page ?? 1), pageCount);
  const start = (page - 1) * EMPLOYEE_READINESS_PAGE_SIZE;

  return {
    periods,
    selectedPeriod,
    rows: filtered.slice(start, start + EMPLOYEE_READINESS_PAGE_SIZE),
    total: filtered.length,
    page,
    pageCount,
    truncated: sourceRows.length === MAX_DASHBOARD_EMPLOYEES,
    counts,
  };
}
