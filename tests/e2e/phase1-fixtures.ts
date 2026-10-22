import { randomBytes } from "node:crypto";
import { and, inArray, like, or } from "drizzle-orm";
import { db } from "@/db";
import {
  adminAuditEvents,
  authAccounts,
  department,
  employees,
  employeesGeneralInfo,
  employeesOtherReferences,
} from "@/db/schema";
import { hashPassword } from "@/lib/auth/crypto";
import { deriveEmployeeInitialPassword } from "@/lib/auth/employeeInitialPassword";
import {
  ensureDefaultPermissionGroupsTx,
  setAccountGroupsTx,
  setManagerDepartmentsTx,
} from "@/lib/auth/group-sync";
import { AUTH_GROUP_KEYS, type AuthGroupKey } from "@/lib/auth/permissions";

type PersonaKey =
  | "employee"
  | "manager"
  | "hr"
  | "system"
  | "pending"
  | "throttle";

export type Phase1Persona = {
  accountId: string;
  employeeId: string;
  email: string;
  password: string;
};

export type Phase1Fixtures = {
  prefix: string;
  departmentId: number;
  personas: Record<PersonaKey, Phase1Persona>;
};

const personaDefinitions: Array<{
  key: PersonaKey;
  employeeType: "EMP" | "ADMIN";
  confidentialityLevel: "Rank and File" | "Supervisory" | "Managerial";
  groupKey: AuthGroupKey;
  status: "PendingSetup" | "Active";
}> = [
  {
    key: "employee",
    employeeType: "EMP",
    confidentialityLevel: "Rank and File",
    groupKey: AUTH_GROUP_KEYS.EMPLOYEE,
    status: "Active",
  },
  {
    key: "manager",
    employeeType: "ADMIN",
    confidentialityLevel: "Supervisory",
    groupKey: AUTH_GROUP_KEYS.MANAGER,
    status: "Active",
  },
  {
    key: "hr",
    employeeType: "ADMIN",
    confidentialityLevel: "Supervisory",
    groupKey: AUTH_GROUP_KEYS.HR_ADMIN,
    status: "Active",
  },
  {
    key: "system",
    employeeType: "ADMIN",
    confidentialityLevel: "Managerial",
    groupKey: AUTH_GROUP_KEYS.SYSTEM_ADMIN,
    status: "Active",
  },
  {
    key: "pending",
    employeeType: "EMP",
    confidentialityLevel: "Rank and File",
    groupKey: AUTH_GROUP_KEYS.EMPLOYEE,
    status: "PendingSetup",
  },
  {
    key: "throttle",
    employeeType: "EMP",
    confidentialityLevel: "Rank and File",
    groupKey: AUTH_GROUP_KEYS.EMPLOYEE,
    status: "PendingSetup",
  },
];

export async function cleanupPhase1Fixtures(prefix: string) {
  const employeeRows = await db
    .select({ id: employees.id })
    .from(employees)
    .where(like(employees.employeeNo, `${prefix}%`));
  const employeeIds = employeeRows.map((row) => row.id);
  if (employeeIds.length > 0) {
    const accountRows = await db
      .select({ id: authAccounts.id })
      .from(authAccounts)
      .where(inArray(authAccounts.employeeId, employeeIds));
    const accountIds = accountRows.map((row) => row.id);
    const auditFilters = [inArray(adminAuditEvents.subjectEmployeeId, employeeIds)];
    if (accountIds.length > 0) {
      auditFilters.push(inArray(adminAuditEvents.actorUserId, accountIds));
      auditFilters.push(inArray(adminAuditEvents.entityId, accountIds));
    }
    await db.delete(adminAuditEvents).where(or(...auditFilters));
    await db.delete(employees).where(inArray(employees.id, employeeIds));
  }

  await db
    .delete(department)
    .where(
      and(
        like(department.code, `${prefix}%`),
        like(department.name, `${prefix}%`),
      ),
    );
}

export async function seedPhase1Fixtures(projectName: string) {
  const runKey = randomBytes(5).toString("hex");
  const prefix = `P1${projectName.slice(0, 3).toUpperCase()}${runKey}`;
  const password = `Phase1-${randomBytes(12).toString("base64url")}!`;
  const passwordHash = await hashPassword(password);

  return db.transaction(async (tx): Promise<Phase1Fixtures> => {
    await ensureDefaultPermissionGroupsTx(tx);
    const [fixtureDepartment] = await tx
      .insert(department)
      .values({ name: `${prefix} Department`, code: `${prefix}D` })
      .returning({ id: department.id });

    const personas = {} as Record<PersonaKey, Phase1Persona>;
    for (const [index, definition] of personaDefinitions.entries()) {
      const employeeNo = `${prefix}-${String(index + 1).padStart(2, "0")}`;
      const email = `${definition.key}.${runKey}@phase1.example.test`;
      const [employee] = await tx
        .insert(employees)
        .values({
          employeeType: definition.employeeType,
          employeeNo,
          firstName: `Phase1${definition.key}`,
          lastName: "Acceptance",
        })
        .returning({ id: employees.id });
      await tx.insert(employeesGeneralInfo).values({
        employeeId: employee.id,
        dateHired: "2020-01-01",
        employmentStatus: "Regular",
        payrollMode: "Bank",
        payrollTerms: "Semi-Monthly",
        confidentialityLevel: definition.confidentialityLevel,
        departmentId: fixtureDepartment.id,
        taxIdNumber: `${prefix}TIN${index}`,
        sssNumber: `${prefix}SSS${index}`,
        philhealthNumber: `${prefix}PH${index}`,
        pagIbigNumber: `${prefix}PI${index}`,
        taxStatus: "S",
      });
      await tx.insert(employeesOtherReferences).values({
        employeeId: employee.id,
        email,
        bankAccountNo: `${prefix}${index}`,
        address: "Phase 1 acceptance fixture",
      });
      const [account] = await tx
        .insert(authAccounts)
        .values({
          employeeId: employee.id,
          email,
          passwordHash:
            definition.status === "Active" ? passwordHash : null,
          status: definition.status,
          mustSetPassword: definition.status !== "Active",
        })
        .returning({ id: authAccounts.id });
      await setAccountGroupsTx(tx, account.id, [definition.groupKey]);
      if (definition.key === "manager") {
        await setManagerDepartmentsTx(tx, account.id, [fixtureDepartment.id]);
      }
      personas[definition.key] = {
        accountId: account.id,
        employeeId: employee.id,
        email,
        password:
          definition.status === "Active"
            ? password
            : deriveEmployeeInitialPassword({
                lastName: "Acceptance",
                employeeNo,
              }),
      };
    }

    return {
      prefix,
      departmentId: fixtureDepartment.id,
      personas,
    };
  });
}
