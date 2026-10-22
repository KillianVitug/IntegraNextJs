import { readFile, stat } from "fs/promises";
import path from "path";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { employeeFiles, employeeFolders } from "@/db/schema";
import { authorizeApi, PRIVATE_API_HEADERS, privateJson } from "@/lib/auth/http";
import { AUTH_PERMISSIONS } from "@/lib/auth/permissions";
import { hasPermission } from "@/lib/auth/server";

export const runtime = "nodejs";

function safeDownloadName(value: string) {
  return path.basename(value).replace(/["\r\n]/g, "_");
}

export async function GET(
  _request: Request,
  context: { params: Promise<{ fileId: string }> },
) {
  const authorization = await authorizeApi();
  if (authorization.error) return authorization.error;

  const parsedId = z.string().uuid().safeParse((await context.params).fileId);
  if (!parsedId.success) {
    return privateJson({ error: "Not found." }, { status: 404 });
  }

  const [record] = await db
    .select({
      employeeId: employeeFolders.employeeId,
      fileName: employeeFiles.fileName,
      filePath: employeeFiles.filePath,
      mimeType: employeeFiles.mimeType,
    })
    .from(employeeFiles)
    .innerJoin(employeeFolders, eq(employeeFiles.groupId, employeeFolders.id))
    .where(
      and(
        eq(employeeFiles.id, parsedId.data),
        isNull(employeeFiles.deletedAt),
        isNull(employeeFolders.deletedAt),
      ),
    )
    .limit(1);

  const canManageFiles = hasPermission(
    authorization.auth,
    AUTH_PERMISSIONS.FILES_MANAGE,
  );
  if (
    !record ||
    (record.employeeId !== authorization.auth.employeeId && !canManageFiles)
  ) {
    return privateJson({ error: "Not found." }, { status: 404 });
  }

  const uploadsRoot = path.resolve(process.cwd(), "public", "uploads");
  const relativePath = record.filePath.replace(/^[/\\]+/, "");
  const fullPath = path.resolve(process.cwd(), "public", relativePath);
  if (!fullPath.startsWith(`${uploadsRoot}${path.sep}`)) {
    return privateJson({ error: "Not found." }, { status: 404 });
  }

  try {
    const fileStat = await stat(fullPath);
    if (!fileStat.isFile()) {
      return privateJson({ error: "Not found." }, { status: 404 });
    }

    const content = await readFile(fullPath);
    const downloadName = safeDownloadName(record.fileName);
    return new Response(new Uint8Array(content), {
      status: 200,
      headers: {
        ...PRIVATE_API_HEADERS,
        "Content-Type": record.mimeType || "application/octet-stream",
        "Content-Length": String(content.byteLength),
        "Content-Disposition": `inline; filename="${downloadName}"; filename*=UTF-8''${encodeURIComponent(downloadName)}`,
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return privateJson({ error: "Not found." }, { status: 404 });
  }
}
