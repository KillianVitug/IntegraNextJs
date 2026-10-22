import { PermissionLayout } from "@/components/auth/PermissionLayout";
import { AUTH_PERMISSIONS } from "@/lib/auth/permissions";

export default function Layout({ children }: { children: React.ReactNode }) {
  return <PermissionLayout permission={AUTH_PERMISSIONS.EMPLOYEE_READINESS_VIEW}>{children}</PermissionLayout>;
}
