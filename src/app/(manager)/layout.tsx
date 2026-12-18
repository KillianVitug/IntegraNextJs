import { ReactNode } from "react";
import { requireManager } from "@/lib/auth/server";
import { SideBar, SidebarItem } from "@/components/SideBar";
import { PageShell } from "@/components/layout/page-layout";
import { connection } from "next/server";
import { ModeToggle } from "@/components/ModeToggle";
import { ManagerMobileNav } from "./ManagerMobileNav";

const sidebarItems: SidebarItem[] = [
  { label: "Dashboard", href: "/managerHome", icon: "home" },
  { label: "Attendance", href: "/managerDtrFiles", icon: "file" },
  { label: "Schedules", href: "/schedules", icon: "file" },
  { label: "Leave Requests", href: "/managerLeaves", icon: "calendar" },
  { label: "Provisional Payroll", href: "/managerProvisional", icon: "file" },
  { label: "Calendar", href: "/managerCalendar", icon: "calendar" },
];

export default async function ManagerLayout({ children }: { children: ReactNode }) {
  await connection();
  const auth = await requireManager({ redirectTo: "/" });
  const userLabel =
    [auth.employeeFirstName, auth.employeeLastName].filter(Boolean).join(" ") ||
    auth.email;

  return (
    <div className="flex min-h-[100svh] bg-background">
      <div className="hidden md:flex">
        <SideBar items={sidebarItems} userLabel={userLabel} showLogout />
      </div>
      <main className="min-w-0 flex-1 overflow-auto">
        <PageShell size="full" className="pb-24 md:pb-4">
          <div className="flex justify-end md:hidden"><ModeToggle /></div>
          {children}
        </PageShell>
      </main>
      <ManagerMobileNav />
    </div>
  );
}
