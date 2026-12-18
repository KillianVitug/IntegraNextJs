import "server-only";
import type { AttendanceTransaction } from "@/lib/payroll/generatedDtrCalculation";
import { workTreatments } from "@/db/attendanceWorkbenchSchema";
import { loadEffectiveAttendanceRawLogs, loadEffectiveAttendanceCorrections } from "@/lib/payroll/effectiveAttendanceInputs";
import { managerDecisionVersion } from "@/lib/payroll/attendanceSourceGuard";
import { db } from "@/db";
import { attendanceDailySummaries, attendanceDtrCorrections, attendanceRawLogs, employeeAttendanceDayStatusOverrides, employeeAttendanceDayMetricOverrides, employeeAttendanceDayTypeOverrides, employeeAttendancePeriodOverrides, employeeShiftAssignments, employeeWeeklyShiftPatterns, employees, employeesGeneralInfo, employeesLeaveRecords, employeesTimekeeping, leaveTypes, payrollPeriods, shiftTableBreaks } from "@/db/schema";
import { and, asc, desc, eq, gte, inArray, isNull, lte } from "drizzle-orm";
import { isPayrollEligibleEmploymentStatus } from "@/lib/employmentStatus";
import { loadEmployeeDepartmentMetadataByEmployeeId, type EmployeeDepartmentMetadata } from "@/lib/payroll/employeeDepartment";
import { type ParsedAttendanceLog } from "@/lib/payroll/attendance";
import { type AttendanceApprovedCorrectionRecord, type ShiftTableBreakRecord } from "@/lib/payroll/attendanceSync";
import { fetchConfirmedHolidayRowsForRange } from "@/lib/holidays";
import { buildLeaveTypeMapByCode, resolveLeavePayStatus } from "@/lib/payroll/leave";
import { DEFAULT_EMPLOYEE_TYPE } from "@/utils/employeeCode";
import { type OvertimeHolidayType } from "@/lib/payroll/overtime";
import { type AttendanceDtrCorrectionType } from "@/lib/payroll/attendanceCorrections";
import type { ShiftAssignmentRecord, WeeklyShiftPatternRecord } from "@/lib/payroll/scheduleResolver";

export type AttendancePeriodRawLogRow = Pick<
  typeof attendanceRawLogs.$inferSelect,
  | "id"
  | "employeeId"
  | "employeeNo"
  | "batchId"
  | "loggedAt"
  | "logDate"
  | "logTime"
  | "direction"
  | "sourceLine"
  | "rawText"
  | "deviceId"
  | "siteCode"
> & {
  sourceFileName: string;
};

export type AttendancePeriodEmployeeRecord = typeof employees.$inferSelect & {
  timekeeping: typeof employeesTimekeeping.$inferSelect | null;
};

export type AttendancePeriodEligibleEmployeeRecord = AttendancePeriodEmployeeRecord & {
  generalInfo: typeof employeesGeneralInfo.$inferSelect | null;
};

export type AttendancePeriodLeaveRecord = Pick<
  typeof employeesLeaveRecords.$inferSelect,
  "employeeId" | "leaveStartDate" | "leaveEndDate" | "dateFiled" | "leaveType"
> & {
  leaveTypeLookup: typeof leaveTypes.$inferSelect | null;
};

export type AttendancePeriodSourceData = {
  payrollPeriod: typeof payrollPeriods.$inferSelect;
  rawLogs: AttendancePeriodRawLogRow[];
  employeeRecords: AttendancePeriodEmployeeRecord[];
  departmentByEmployeeId: Map<string, EmployeeDepartmentMetadata>;
  approvedLeaves: AttendancePeriodLeaveRecord[];
  shiftAssignments: ShiftAssignmentRecord[];
  weeklyPatterns: WeeklyShiftPatternRecord[];
  shiftTableBreaksByShiftTableId: Map<number, ShiftTableBreakRecord[]>;
  approvedCorrections: Array<typeof attendanceDtrCorrections.$inferSelect>;
  periodOverrides: Array<typeof employeeAttendancePeriodOverrides.$inferSelect>;
  dayStatusOverrides: Array<typeof employeeAttendanceDayStatusOverrides.$inferSelect>;
  dayMetricOverrides: Array<typeof employeeAttendanceDayMetricOverrides.$inferSelect>;
  dayTypeOverrides: Array<typeof employeeAttendanceDayTypeOverrides.$inferSelect>;
  holidayRows: Array<{
    holidayDate: string;
    holidayDate2: string | null;
    checkDate1?: string | null;
    checkDate2?: string | null;
    requireCheckDate1?: boolean | null;
    requireCheckDate2?: boolean | null;
    holidayType: OvertimeHolidayType;
  }>;
};

export type AttendanceDatabase = typeof db | AttendanceTransaction;

export function collectShiftTableIds(args: {
  shiftAssignments: Array<{ shiftTableId: number | null }>;
  weeklyPatterns: Array<{
    days: Array<{ shiftTableId: number | null }>;
  }>;
}) {
  return [...new Set(
    [
      ...args.shiftAssignments.map((assignment) => assignment.shiftTableId),
      ...args.weeklyPatterns.flatMap((pattern) =>
        pattern.days.map((day) => day.shiftTableId)
      ),
    ].filter((shiftTableId): shiftTableId is number => typeof shiftTableId === "number" && shiftTableId > 0)
  )];
}

export function buildShiftTableBreakLookup(breakRows: ShiftTableBreakRecord[]) {
  const breaksByShiftTableId = new Map<number, ShiftTableBreakRecord[]>();

  for (const breakRow of breakRows) {
    const current = breaksByShiftTableId.get(breakRow.shiftTableId) ?? [];
    current.push(breakRow);
    breaksByShiftTableId.set(breakRow.shiftTableId, current);
  }

  return breaksByShiftTableId;
}

export type AttendanceRawLogComputationRow = Pick<
  typeof attendanceRawLogs.$inferSelect,
  | "id"
  | "employeeId"
  | "employeeNo"
  | "batchId"
  | "loggedAt"
  | "logDate"
  | "logTime"
  | "direction"
  | "sourceLine"
  | "rawText"
  | "deviceId"
  | "siteCode"
>;

export function mapAttendanceRawRowsToParsedLogs(
  rows: AttendanceRawLogComputationRow[]
): ParsedAttendanceLog[] {
  return rows.map((row) => ({
    rawLogId: row.id > 0 ? row.id : null,
    employeeNo: row.employeeNo,
    employeeId: row.employeeId ?? null,
    batchId: row.batchId,
    loggedAt: row.loggedAt,
    logDate: row.logDate,
    logTime: row.logTime,
    direction: row.direction,
    sourceLine: row.sourceLine ?? 0,
    rawText: row.rawText ?? "",
    deviceId: row.deviceId ?? null,
    siteCode: row.siteCode ?? null,
  }));
}

export function mapApprovedCorrectionRows(
  rows: Array<typeof attendanceDtrCorrections.$inferSelect>
): AttendanceApprovedCorrectionRecord[] {
  return rows.map((row) => ({
    employeeId: row.employeeId,
    attendanceDate: row.attendanceDate,
    correctionType: row.correctionType as AttendanceDtrCorrectionType,
    payload: row.payload,
  }));
}

export async function resolveApprovedLeaveFlags<T extends AttendancePeriodLeaveRecord>(
  approvedLeaves: T[],
  database: Parameters<typeof buildLeaveTypeMapByCode>[1] = db,
  options?: { initializeDefaults?: boolean }
) {
  const leaveTypesByCode = await buildLeaveTypeMapByCode(
    approvedLeaves
      .filter((leave) => leave.leaveTypeLookup == null)
      .map((leave) => leave.leaveType),
    database, options
  );

  return approvedLeaves.map((leave) => ({
    employeeId: leave.employeeId,
    leaveStartDate: leave.leaveStartDate,
    leaveEndDate: leave.leaveEndDate,
    dateFiled: leave.dateFiled,
    isPaid: resolveLeavePayStatus(leave, leaveTypesByCode).isPaid,
  }));
}

export async function loadAttendancePeriodSourceData(
  database: AttendanceDatabase,
  payrollPeriodId: string,
  employeeId?: string,
  options?: { employeeIds?: string[] }
): Promise<AttendancePeriodSourceData> {
  const payrollPeriod = await database.query.payrollPeriods.findFirst({
    where: eq(payrollPeriods.id, payrollPeriodId),
  });

  if (!payrollPeriod) {
    throw new Error("Payroll period not found.");
  }

  const scopedEmployeeIds = options?.employeeIds
    ? [...new Set(options.employeeIds)]
    : undefined;
  if (scopedEmployeeIds && scopedEmployeeIds.length === 0) {
    return {
      payrollPeriod,
      rawLogs: [],
      employeeRecords: [],
      departmentByEmployeeId: new Map(),
      approvedLeaves: [],
      shiftAssignments: [],
      weeklyPatterns: [],
      shiftTableBreaksByShiftTableId: new Map(),
      approvedCorrections: [],
      periodOverrides: [],
      dayStatusOverrides: [],
      dayMetricOverrides: [],
      dayTypeOverrides: [],
      holidayRows: (await fetchConfirmedHolidayRowsForRange(
        payrollPeriod.startDate,
        payrollPeriod.endDate, database
      )) as AttendancePeriodSourceData["holidayRows"],
    };
  }

  const includeDecisions = process.env.ATTENDANCE_WORKBENCH_ENABLED==="true" || !!await managerDecisionVersion(payrollPeriodId,database);
  const rawLogs: AttendancePeriodRawLogRow[] = await loadEffectiveAttendanceRawLogs(database, {
    payrollPeriodId, employeeIds: employeeId ? [employeeId] : scopedEmployeeIds,
    startDate: payrollPeriod.startDate, endDate: payrollPeriod.endDate,
    neighborDays: includeDecisions || process.env.ATTENDANCE_SOURCE_ENABLED === "true" ? "api" : "none",
  });

  const rawEmployeeIds: string[] = [
    ...new Set(
      rawLogs
        .map((row) => row.employeeId)
        .filter((employeeId): employeeId is string => Boolean(employeeId))
    ),
  ];
  if(includeDecisions){
    const prior=await database.select({employeeId:attendanceDailySummaries.employeeId}).from(attendanceDailySummaries).where(and(gte(attendanceDailySummaries.attendanceDate,payrollPeriod.startDate),lte(attendanceDailySummaries.attendanceDate,payrollPeriod.endDate)));
    const decided=await database.select({employeeId:workTreatments.employeeId}).from(workTreatments).where(and(eq(workTreatments.periodId,payrollPeriodId),eq(workTreatments.active,true)));
    for(const row of [...prior,...decided])if(!rawEmployeeIds.includes(row.employeeId)&&(!employeeId||row.employeeId===employeeId)&&(!scopedEmployeeIds||scopedEmployeeIds.includes(row.employeeId)))rawEmployeeIds.push(row.employeeId);
  }
  const employeeRecords: AttendancePeriodEmployeeRecord[] =
    rawEmployeeIds.length === 0
      ? []
      : (
          await database.query.employees.findMany({
          where: and(
            inArray(employees.id, rawEmployeeIds),
            eq(employees.employeeType, DEFAULT_EMPLOYEE_TYPE),
            isNull(employees.deletedAt),
          ),
          with: {
            generalInfo: true,
            timekeeping: true,
          },
        })
        ).filter((employee) =>
          isPayrollEligibleEmploymentStatus(employee.generalInfo?.employmentStatus)
        );
  const employeeIds = employeeRecords.map((employee) => employee.id);
  const departmentByEmployeeId = await loadEmployeeDepartmentMetadataByEmployeeId(
    employeeIds,
    database
  );
  const approvedLeaves: AttendancePeriodLeaveRecord[] =
    employeeIds.length === 0
      ? []
      : await database.query.employeesLeaveRecords.findMany({
          where: and(
            inArray(employeesLeaveRecords.employeeId, employeeIds),
            eq(employeesLeaveRecords.leaveStatus, "Approved")
          ),
          with: {
            leaveTypeLookup: true,
          },
        });
  const shiftAssignments: ShiftAssignmentRecord[] =
    employeeIds.length === 0
      ? []
      : (
          await database
            .select()
            .from(employeeShiftAssignments)
            .where(
              and(
                inArray(employeeShiftAssignments.employeeId, employeeIds),
                lte(employeeShiftAssignments.effectiveFrom, payrollPeriod.endDate)
              )
            )
            .orderBy(
              desc(employeeShiftAssignments.effectiveFrom),
              desc(employeeShiftAssignments.id)
            )
        ).filter(
          (assignment: typeof employeeShiftAssignments.$inferSelect) =>
            !assignment.effectiveTo || assignment.effectiveTo >= payrollPeriod.startDate
        );
  const weeklyPatterns: WeeklyShiftPatternRecord[] =
    employeeIds.length === 0
      ? []
      : ((
          await database.query.employeeWeeklyShiftPatterns.findMany({
            where: and(
              inArray(employeeWeeklyShiftPatterns.employeeId, employeeIds),
              lte(employeeWeeklyShiftPatterns.effectiveFrom, payrollPeriod.endDate)
            ),
            with: {
              days: true,
            },
          })
        ) as WeeklyShiftPatternRecord[])
          .filter(
            (pattern: WeeklyShiftPatternRecord) =>
              !pattern.effectiveTo || pattern.effectiveTo >= payrollPeriod.startDate
          )
          .sort((left: WeeklyShiftPatternRecord, right: WeeklyShiftPatternRecord) => {
            const employeeComparison = left.employeeId.localeCompare(right.employeeId);
            if (employeeComparison !== 0) return employeeComparison;
            const fromComparison = right.effectiveFrom.localeCompare(left.effectiveFrom);
            if (fromComparison !== 0) return fromComparison;
            return right.id - left.id;
          });
  const shiftTableIds = collectShiftTableIds({
    shiftAssignments,
    weeklyPatterns,
  });
  const shiftTableBreakRows: ShiftTableBreakRecord[] =
    shiftTableIds.length === 0
      ? []
      : await database
          .select()
          .from(shiftTableBreaks)
          .where(inArray(shiftTableBreaks.shiftTableId, shiftTableIds))
          .orderBy(asc(shiftTableBreaks.shiftTableId), asc(shiftTableBreaks.sortOrder));
  const periodOverrides: Array<typeof employeeAttendancePeriodOverrides.$inferSelect> =
    employeeIds.length === 0
      ? []
      : await database
          .select()
          .from(employeeAttendancePeriodOverrides)
          .where(
            and(
              eq(employeeAttendancePeriodOverrides.payrollPeriodId, payrollPeriodId),
              inArray(employeeAttendancePeriodOverrides.employeeId, employeeIds)
            )
          );
  const dayStatusOverrides: Array<
    typeof employeeAttendanceDayStatusOverrides.$inferSelect
  > =
    employeeIds.length === 0
      ? []
      : await database
          .select()
          .from(employeeAttendanceDayStatusOverrides)
          .where(
            and(
              eq(employeeAttendanceDayStatusOverrides.payrollPeriodId, payrollPeriodId),
              inArray(employeeAttendanceDayStatusOverrides.employeeId, employeeIds),
              gte(employeeAttendanceDayStatusOverrides.attendanceDate, payrollPeriod.startDate),
              lte(employeeAttendanceDayStatusOverrides.attendanceDate, payrollPeriod.endDate)
            )
          );
  const dayTypeOverrides: Array<
    typeof employeeAttendanceDayTypeOverrides.$inferSelect
  > =
    employeeIds.length === 0
      ? []
      : await database
          .select()
          .from(employeeAttendanceDayTypeOverrides)
          .where(
            and(
              eq(employeeAttendanceDayTypeOverrides.payrollPeriodId, payrollPeriodId),
              inArray(employeeAttendanceDayTypeOverrides.employeeId, employeeIds),
              gte(employeeAttendanceDayTypeOverrides.attendanceDate, payrollPeriod.startDate),
              lte(employeeAttendanceDayTypeOverrides.attendanceDate, payrollPeriod.endDate)
            )
          );
  const dayMetricOverrides: Array<
    typeof employeeAttendanceDayMetricOverrides.$inferSelect
  > =
    employeeIds.length === 0
      ? []
      : await database
          .select()
          .from(employeeAttendanceDayMetricOverrides)
          .where(
            and(
              eq(employeeAttendanceDayMetricOverrides.payrollPeriodId, payrollPeriodId),
              inArray(employeeAttendanceDayMetricOverrides.employeeId, employeeIds),
              gte(employeeAttendanceDayMetricOverrides.attendanceDate, payrollPeriod.startDate),
              lte(employeeAttendanceDayMetricOverrides.attendanceDate, payrollPeriod.endDate)
            )
          );
  const approvedCorrections = await loadEffectiveAttendanceCorrections(database, {
    payrollPeriodId, employeeIds, startDate: payrollPeriod.startDate, endDate: payrollPeriod.endDate,
  });
  const holidayRows = await fetchConfirmedHolidayRowsForRange(
    payrollPeriod.startDate,
    payrollPeriod.endDate, database
  );

  return {
    payrollPeriod,
    rawLogs,
    employeeRecords,
    departmentByEmployeeId,
    approvedLeaves,
    shiftAssignments,
    weeklyPatterns,
    shiftTableBreaksByShiftTableId: buildShiftTableBreakLookup(shiftTableBreakRows),
    approvedCorrections,
    periodOverrides,
    dayStatusOverrides,
    dayMetricOverrides,
    dayTypeOverrides,
    holidayRows: holidayRows as AttendancePeriodSourceData["holidayRows"],
  };
}
