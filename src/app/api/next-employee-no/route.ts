import { AUTH_PERMISSIONS } from "@/lib/auth/permissions";
import { authorizeApi, PRIVATE_API_HEADERS } from "@/lib/auth/http";
import { getNextEmployeeNoPreview } from "@/lib/queries/getNextEmployeeNoPreview";
import { normalizeEmployeeType } from "@/utils/employeeCode";

export async function GET(request: Request) {
  const authorization = await authorizeApi([AUTH_PERMISSIONS.EMPLOYEE_MANAGE]);
  if (authorization.error) return authorization.error;

  const employeeType = normalizeEmployeeType(
    new URL(request.url).searchParams.get("type"),
  );
  const next = await getNextEmployeeNoPreview(employeeType);
  return new Response(next, {
    headers: { ...PRIVATE_API_HEADERS, "Content-Type": "text/plain" },
  });
}
