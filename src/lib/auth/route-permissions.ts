import { AUTH_PERMISSIONS, type AuthPermission } from "./permissions";

export type AdminNavigationItem = {
  title: string;
  href: string;
  permission: AuthPermission;
};

export const ADMIN_ROUTE_PERMISSIONS: ReadonlyArray<{
  prefix: string;
  permission: AuthPermission;
}> = [
  { prefix: "/access-management", permission: AUTH_PERMISSIONS.ACCESS_MANAGE },
  { prefix: "/employeeReadiness", permission: AUTH_PERMISSIONS.EMPLOYEE_READINESS_VIEW },
  { prefix: "/employeeMaster/profile-change-requests", permission: AUTH_PERMISSIONS.EMPLOYEE_PROFILE_CHANGES_REVIEW },
  { prefix: "/employeeMaster", permission: AUTH_PERMISSIONS.EMPLOYEE_MANAGE },
  { prefix: "/employeeFiles", permission: AUTH_PERMISSIONS.FILES_MANAGE },
  { prefix: "/loans", permission: AUTH_PERMISSIONS.LOANS_MANAGE },
  { prefix: "/leaves", permission: AUTH_PERMISSIONS.LEAVE_MANAGE },
  { prefix: "/branchCalendar", permission: AUTH_PERMISSIONS.ATTENDANCE_MANAGE },
  { prefix: "/shiftAssignments", permission: AUTH_PERMISSIONS.ATTENDANCE_MANAGE },
  { prefix: "/weeklyShiftPatterns", permission: AUTH_PERMISSIONS.ATTENDANCE_MANAGE },
  { prefix: "/constants", permission: AUTH_PERMISSIONS.CONSTANTS_MANAGE },
];

export const EMPLOYEE_ADMIN_NAVIGATION: AdminNavigationItem[] = [
  {
    title: "Employee Readiness",
    href: "/employeeReadiness",
    permission: AUTH_PERMISSIONS.EMPLOYEE_READINESS_VIEW,
  },
  {
    title: "Profile Change Requests",
    href: "/employeeMaster/profile-change-requests",
    permission: AUTH_PERMISSIONS.EMPLOYEE_PROFILE_CHANGES_REVIEW,
  },
];

export function getAdminRoutePermission(pathname: string) {
  return ADMIN_ROUTE_PERMISSIONS.find(
    ({ prefix }) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  )?.permission ?? null;
}
