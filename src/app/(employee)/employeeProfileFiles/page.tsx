import { Download, FileText, FolderOpen } from "lucide-react";
import { PageHeader, PageShell } from "@/components/layout/page-layout";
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
import { requireEmployee } from "@/lib/auth/server";
import { getEmployeeFilePageData } from "@/lib/queries/employeeSelfService";

export const metadata = { title: "My Employee Files" };

const dateFormatter = new Intl.DateTimeFormat("en-PH", { dateStyle: "medium" });

function formatBytes(value: number | null) {
  if (value == null || value < 0) return "-";
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

export default async function EmployeeProfileFilesPage() {
  const auth = await requireEmployee({ redirectTo: "/" });
  const folders = await getEmployeeFilePageData(auth.employeeId);
  const fileCount = folders.reduce((total, folder) => total + folder.files.length, 0);

  return (
    <PageShell>
      <PageHeader
        title="My Employee Files"
        description="Secure, read-only access to documents attached to your employee record."
      />

      <div className="grid gap-4 sm:grid-cols-2">
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Folders</CardDescription>
            <CardTitle className="text-3xl tabular-nums">{folders.length}</CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Available files</CardDescription>
            <CardTitle className="text-3xl tabular-nums">{fileCount}</CardTitle>
          </CardHeader>
        </Card>
      </div>

      <div className="space-y-4">
        {folders.map((folder) => (
          <Card key={folder.id}>
            <CardHeader>
              <div className="flex items-start gap-3">
                <FolderOpen className="mt-0.5 h-5 w-5 text-sky-700 dark:text-sky-300" />
                <div>
                  <CardTitle className="text-lg">{folder.name}</CardTitle>
                  <CardDescription>
                    {folder.type} · {folder.description ?? "No folder description"}
                  </CardDescription>
                </div>
              </div>
            </CardHeader>
            <CardContent className="p-0">
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>File</TableHead>
                      <TableHead>Description</TableHead>
                      <TableHead>Type</TableHead>
                      <TableHead>Size</TableHead>
                      <TableHead>Added</TableHead>
                      <TableHead className="text-right">Action</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {folder.files.map((file) => (
                      <TableRow key={file.id}>
                        <TableCell>
                          <div className="flex items-center gap-2 font-medium">
                            <FileText className="h-4 w-4 text-muted-foreground" />
                            {file.name}
                          </div>
                        </TableCell>
                        <TableCell>{file.description ?? file.remarks ?? "-"}</TableCell>
                        <TableCell>{file.extension ?? file.mimeType ?? "-"}</TableCell>
                        <TableCell>{formatBytes(file.size)}</TableCell>
                        <TableCell>{dateFormatter.format(file.createdAt)}</TableCell>
                        <TableCell className="text-right">
                          <Button asChild size="sm" variant="outline">
                            <a href={`/api/employee-profile-files/${file.id}`} target="_blank" rel="noreferrer">
                              <Download className="mr-2 h-4 w-4" />
                              Open
                            </a>
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                    {folder.files.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={6} className="py-8 text-center text-muted-foreground">
                          This folder does not contain any available files.
                        </TableCell>
                      </TableRow>
                    ) : null}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>
        ))}

        {folders.length === 0 ? (
          <Card>
            <CardContent className="py-10 text-center text-muted-foreground">
              No employee file folders are available for your account.
            </CardContent>
          </Card>
        ) : null}
      </div>
    </PageShell>
  );
}
