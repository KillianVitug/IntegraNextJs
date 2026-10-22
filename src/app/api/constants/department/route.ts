import { fetchDepartments } from "@/lib/queries/fetchLookupData";
import { authorizeApi, privateJson } from "@/lib/auth/http";

export async function GET() {
  const authorization = await authorizeApi();
  if (authorization.error) return authorization.error;
  const departments = await fetchDepartments();
  return privateJson(departments);
}
