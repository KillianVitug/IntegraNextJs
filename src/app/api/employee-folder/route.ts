import { z } from "zod";
import { db } from "@/db";
import { employeeFileTypeEnum, employeeFolders } from "@/db/schema";
import { AUTH_PERMISSIONS } from "@/lib/auth/permissions";
import { authorizeApi, privateJson } from "@/lib/auth/http";
import { recordAdminAuditEvent } from "@/lib/admin";

const createFolderSchema = z.object({
  employeeId: z.string().uuid(),
  folderName: z.string().trim().min(1).max(200),
  folderType: z.enum(employeeFileTypeEnum.enumValues),
  description: z.string().trim().max(1_000).nullish(),
  remarks: z.string().trim().max(1_000).nullish(),
});

export async function POST(req: Request) {
  const authorization = await authorizeApi([AUTH_PERMISSIONS.FILES_MANAGE]);
  if (authorization.error) return authorization.error;

  const parsed = createFolderSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return privateJson(
      { error: "Invalid folder data.", issues: parsed.error.flatten() },
      { status: 400 },
    );
  }

  const id = crypto.randomUUID();
  await db.transaction(async (tx) => {
    await tx.insert(employeeFolders).values({ id, ...parsed.data });
    await recordAdminAuditEvent({
      actorUserId: authorization.auth.accountId,
      subjectEmployeeId: parsed.data.employeeId,
      entityType: "employee_folder",
      entityId: id,
      action: "employee_folder.created",
      afterSnapshot: parsed.data,
      database: tx,
    });
  });

  return privateJson({ id }, { status: 201 });
}
