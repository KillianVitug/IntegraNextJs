import Link from "next/link";
import { ArrowRight, CalendarClock, FilePenLine, UserRoundPen } from "lucide-react";
import { PageHeader } from "@/components/layout/page-layout";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { getApplicationQueueData } from "@/lib/queries/applicationQueue";
import { formatEmployeeNoDisplay } from "@/utils/employeeDisplay";

export const metadata = {
  title: "Applications",
};

const dateTimeFormatter = new Intl.DateTimeFormat("en-PH", {
  dateStyle: "medium",
  timeStyle: "short",
});

function typeClasses(type: string) {
  if (type === "Leave") {
    return "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300";
  }
  if (type === "Schedule") {
    return "bg-sky-100 text-sky-700 dark:bg-sky-950/40 dark:text-sky-300";
  }
  return "bg-violet-100 text-violet-700 dark:bg-violet-950/40 dark:text-violet-300";
}

export default async function ApplicationsPage() {
  const data = await getApplicationQueueData();
  const summaries = [
    {
      label: "Leave requests",
      value: data.counts.leave,
      href: "/home/leaves",
      icon: FilePenLine,
    },
    {
      label: "Schedule requests",
      value: data.counts.schedule,
      href: "/home/schedule-requests",
      icon: CalendarClock,
    },
    {
      label: "Profile changes",
      value: data.counts.profile,
      href: "/employeeMaster/profile-change-requests",
      icon: UserRoundPen,
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Applications"
        description="A single queue for pending employee leave, manager schedule, and personal-profile requests."
      />

      <div className="grid gap-4 md:grid-cols-3">
        {summaries.map((summary) => {
          const Icon = summary.icon;
          return (
            <Link key={summary.href} href={summary.href} className="group">
              <Card className="h-full transition group-hover:-translate-y-0.5 group-hover:border-sky-500/50 group-hover:shadow-md">
                <CardHeader className="pb-2">
                  <div className="flex items-center justify-between">
                    <CardDescription>{summary.label}</CardDescription>
                    <Icon className="h-4 w-4 text-muted-foreground" />
                  </div>
                  <CardTitle className="text-3xl tabular-nums">{summary.value}</CardTitle>
                </CardHeader>
                <CardContent>
                  <span className="inline-flex items-center text-sm font-medium text-sky-700 dark:text-sky-300">
                    Open review queue <ArrowRight className="ml-1 h-4 w-4" />
                  </span>
                </CardContent>
              </Card>
            </Link>
          );
        })}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Pending application queue</CardTitle>
          <CardDescription>
            {data.total} pending application{data.total === 1 ? "" : "s"}. The newest 100 requests are shown.
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Type</TableHead>
                  <TableHead>Employee</TableHead>
                  <TableHead>Employee No.</TableHead>
                  <TableHead>Summary</TableHead>
                  <TableHead>Submitted</TableHead>
                  <TableHead className="text-right">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.items.map((item) => (
                  <TableRow key={item.key}>
                    <TableCell>
                      <span className={`inline-flex rounded-full px-2 py-1 text-xs font-medium ${typeClasses(item.type)}`}>
                        {item.type}
                      </span>
                    </TableCell>
                    <TableCell className="font-medium">{item.employeeName}</TableCell>
                    <TableCell>{formatEmployeeNoDisplay(item.employeeNo)}</TableCell>
                    <TableCell>
                      <div className="max-w-[340px] truncate" title={item.summary}>
                        {item.summary}
                      </div>
                    </TableCell>
                    <TableCell>{dateTimeFormatter.format(item.submittedAt)}</TableCell>
                    <TableCell className="text-right">
                      <Button asChild size="sm" variant="outline">
                        <Link href={item.href}>Review</Link>
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
                {data.items.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={6} className="py-10 text-center text-muted-foreground">
                      There are no pending applications.
                    </TableCell>
                  </TableRow>
                ) : null}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
