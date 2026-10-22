import { z } from "zod";
import { AUTH_PERMISSIONS } from "@/lib/auth/permissions";
import { authorizeApi, privateJson } from "@/lib/auth/http";
import { getEmployeeFile } from "@/lib/queries/getEmployeeFiles";

export async function GET(req: Request) {
  const authorization = await authorizeApi([AUTH_PERMISSIONS.FILES_MANAGE]);
  if (authorization.error) return authorization.error;

  const fileId = z
    .string()
    .uuid()
    .safeParse(new URL(req.url).searchParams.get("groupId"));
  if (!fileId.success) {
    return privateJson({ error: "Invalid file ID." }, { status: 400 });
  }

  const result = await getEmployeeFile(fileId.data);
  if (!result) return privateJson({ error: "Not found." }, { status: 404 });
  return privateJson(result);
}
