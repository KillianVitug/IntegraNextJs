import { z } from "zod";
import { AUTH_PERMISSIONS } from "@/lib/auth/permissions";
import { authorizeApi, privateJson } from "@/lib/auth/http";
import { getFilesByGroup } from "@/lib/queries/getEmployeeFiles";

export async function GET(req: Request) {
  const authorization = await authorizeApi([AUTH_PERMISSIONS.FILES_MANAGE]);
  if (authorization.error) return authorization.error;

  const groupId = z
    .string()
    .uuid()
    .safeParse(new URL(req.url).searchParams.get("groupId"));
  if (!groupId.success) {
    return privateJson({ error: "Invalid folder ID." }, { status: 400 });
  }

  return privateJson(await getFilesByGroup(groupId.data));
}
