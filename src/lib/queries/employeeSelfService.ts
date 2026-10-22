import "server-only";

import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  accountCode,
  department,
  employeeFiles,
  employeeFolders,
  employeeProfileChangeRequests,
  employees,
  employeesGeneralInfo,
  employeesLeaveRecords,
  employeesLoans,
  employeesOtherReferences,
  position,
} from "@/db/schema";

function toNumber(value: unknown) {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

export async function getEmployeeHomeData(employeeId: string) {
  const [profileRows, leaveSummaryRows, loanSummaryRows, fileSummaryRows, profileRequestRows, recentLeaves] =
    await Promise.all([
      db
        .select({
          employeeNo: employees.employeeNo,
          firstName: employees.firstName,
          lastName: employees.lastName,
          employmentStatus: employeesGeneralInfo.employmentStatus,
          departmentName: department.name,
          positionName: position.name,
        })
        .from(employees)
        .leftJoin(
          employeesGeneralInfo,
          eq(employees.id, employeesGeneralInfo.employeeId),
        )
        .leftJoin(department, eq(employeesGeneralInfo.departmentId, department.id))
        .leftJoin(
          employeesOtherReferences,
          eq(employees.id, employeesOtherReferences.employeeId),
        )
        .leftJoin(position, eq(employeesOtherReferences.positionId, position.id))
        .where(and(eq(employees.id, employeeId), isNull(employees.deletedAt)))
        .limit(1),
      db
        .select({
          total: sql<number>`count(*)`,
          pending: sql<number>`count(*) filter (where ${employeesLeaveRecords.leaveStatus} = 'Pending')`,
        })
        .from(employeesLeaveRecords)
        .where(
          and(
            eq(employeesLeaveRecords.employeeId, employeeId),
            isNull(employeesLeaveRecords.deletedAt),
          ),
        ),
      db
        .select({
          active: sql<number>`count(*) filter (where ${employeesLoans.status} = 'Active')`,
          balance: sql<string>`coalesce(sum(case when ${employeesLoans.status} = 'Active' then ${employeesLoans.loanBalance} else 0 end), 0)::text`,
        })
        .from(employeesLoans)
        .where(
          and(
            eq(employeesLoans.employeeId, employeeId),
            isNull(employeesLoans.deletedAt),
          ),
        ),
      db
        .select({ count: sql<number>`count(${employeeFiles.id})` })
        .from(employeeFolders)
        .leftJoin(
          employeeFiles,
          and(
            eq(employeeFiles.groupId, employeeFolders.id),
            isNull(employeeFiles.deletedAt),
          ),
        )
        .where(
          and(
            eq(employeeFolders.employeeId, employeeId),
            isNull(employeeFolders.deletedAt),
          ),
        ),
      db
        .select({ count: sql<number>`count(*)` })
        .from(employeeProfileChangeRequests)
        .where(
          and(
            eq(employeeProfileChangeRequests.employeeId, employeeId),
            eq(employeeProfileChangeRequests.status, "Pending"),
          ),
        ),
      db
        .select({
          id: employeesLeaveRecords.id,
          leaveType: employeesLeaveRecords.leaveType,
          leaveStartDate: employeesLeaveRecords.leaveStartDate,
          leaveEndDate: employeesLeaveRecords.leaveEndDate,
          dateFiled: employeesLeaveRecords.dateFiled,
          noOfDays: employeesLeaveRecords.noOfDays,
          status: employeesLeaveRecords.leaveStatus,
        })
        .from(employeesLeaveRecords)
        .where(
          and(
            eq(employeesLeaveRecords.employeeId, employeeId),
            isNull(employeesLeaveRecords.deletedAt),
          ),
        )
        .orderBy(desc(employeesLeaveRecords.dateFiled), desc(employeesLeaveRecords.id))
        .limit(5),
    ]);

  const profile = profileRows[0] ?? null;
  const leaveSummary = leaveSummaryRows[0];
  const loanSummary = loanSummaryRows[0];

  return {
    profile,
    summary: {
      leaveRequests: toNumber(leaveSummary?.total),
      pendingLeaveRequests: toNumber(leaveSummary?.pending),
      activeLoans: toNumber(loanSummary?.active),
      outstandingLoanBalance: toNumber(loanSummary?.balance),
      files: toNumber(fileSummaryRows[0]?.count),
      pendingProfileChanges: toNumber(profileRequestRows[0]?.count),
    },
    recentLeaves,
  };
}

export async function getEmployeeLoanPageData(employeeId: string) {
  const [loans, summaryRows] = await Promise.all([
    db
      .select({
        id: employeesLoans.id,
        loanReferenceNumber: employeesLoans.loanReferenceNumber,
        accountCode: accountCode.accountCode,
        accountDescription: accountCode.description,
        loanDate: employeesLoans.loanDate,
        amountGranted: employeesLoans.amountGranted,
        loanTotalCredit: employeesLoans.loanTotalCredit,
        amortization: employeesLoans.amortization,
        loanBalance: employeesLoans.loanBalance,
        paymentTerms: employeesLoans.paymentTerms,
        termMonths: employeesLoans.termMonths,
        payrollDateDeduction: employeesLoans.payrollDateDeduction,
        loanPaymentDate: employeesLoans.loanPaymentDate,
        status: employeesLoans.status,
      })
      .from(employeesLoans)
      .leftJoin(accountCode, eq(employeesLoans.accountCodeId, accountCode.id))
      .where(
        and(
          eq(employeesLoans.employeeId, employeeId),
          isNull(employeesLoans.deletedAt),
        ),
      )
      .orderBy(desc(employeesLoans.loanDate), desc(employeesLoans.createdAt))
      .limit(100),
    db
      .select({
        total: sql<number>`count(*)`,
        active: sql<number>`count(*) filter (where ${employeesLoans.status} = 'Active')`,
        balance: sql<string>`coalesce(sum(case when ${employeesLoans.status} = 'Active' then ${employeesLoans.loanBalance} else 0 end), 0)::text`,
      })
      .from(employeesLoans)
      .where(
        and(
          eq(employeesLoans.employeeId, employeeId),
          isNull(employeesLoans.deletedAt),
        ),
      ),
  ]);

  return {
    loans,
    summary: {
      total: toNumber(summaryRows[0]?.total),
      active: toNumber(summaryRows[0]?.active),
      balance: toNumber(summaryRows[0]?.balance),
    },
  };
}

export async function getEmployeeFilePageData(employeeId: string) {
  const rows = await db
    .select({
      folderId: employeeFolders.id,
      folderName: employeeFolders.folderName,
      folderType: employeeFolders.folderType,
      folderDescription: employeeFolders.description,
      folderRemarks: employeeFolders.remarks,
      folderCreatedAt: employeeFolders.createdAt,
      fileId: employeeFiles.id,
      fileName: employeeFiles.fileName,
      fileExtension: employeeFiles.fileExtension,
      mimeType: employeeFiles.mimeType,
      fileSize: employeeFiles.fileSize,
      fileDescription: employeeFiles.description,
      fileRemarks: employeeFiles.remarks,
      fileCreatedAt: employeeFiles.createdAt,
    })
    .from(employeeFolders)
    .leftJoin(
      employeeFiles,
      and(
        eq(employeeFiles.groupId, employeeFolders.id),
        isNull(employeeFiles.deletedAt),
      ),
    )
    .where(
      and(
        eq(employeeFolders.employeeId, employeeId),
        isNull(employeeFolders.deletedAt),
      ),
    )
    .orderBy(
      asc(employeeFolders.folderType),
      asc(employeeFolders.folderName),
      desc(employeeFiles.createdAt),
    );

  const folders = new Map<
    string,
    {
      id: string;
      name: string;
      type: (typeof rows)[number]["folderType"];
      description: string | null;
      remarks: string | null;
      createdAt: Date;
      files: Array<{
        id: string;
        name: string;
        extension: string | null;
        mimeType: string | null;
        size: number | null;
        description: string | null;
        remarks: string | null;
        createdAt: Date;
      }>;
    }
  >();

  for (const row of rows) {
    let folder = folders.get(row.folderId);
    if (!folder) {
      folder = {
        id: row.folderId,
        name: row.folderName,
        type: row.folderType,
        description: row.folderDescription,
        remarks: row.folderRemarks,
        createdAt: row.folderCreatedAt,
        files: [],
      };
      folders.set(row.folderId, folder);
    }

    if (row.fileId && row.fileName && row.fileCreatedAt) {
      folder.files.push({
        id: row.fileId,
        name: row.fileName,
        extension: row.fileExtension,
        mimeType: row.mimeType,
        size: row.fileSize,
        description: row.fileDescription,
        remarks: row.fileRemarks,
        createdAt: row.fileCreatedAt,
      });
    }
  }

  return [...folders.values()];
}
