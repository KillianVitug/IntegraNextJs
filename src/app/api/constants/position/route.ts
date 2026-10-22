import { fetchPositions } from "@/lib/queries/fetchLookupData";
import { authorizeApi, privateJson } from "@/lib/auth/http";

export async function GET() {
  const authorization = await authorizeApi();
  if (authorization.error) return authorization.error;
  const positions = await fetchPositions();
  return privateJson(positions);
}
