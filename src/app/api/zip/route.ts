import fs from "fs";
import path from "path";
import JSZip from "jszip";
import { NextRequest } from "next/server";
import { z } from "zod";
import { AUTH_PERMISSIONS } from "@/lib/auth/permissions";
import {
  authorizeApi,
  PRIVATE_API_HEADERS,
  privateJson,
} from "@/lib/auth/http";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const authorization = await authorizeApi([AUTH_PERMISSIONS.FILES_MANAGE]);
  if (authorization.error) return authorization.error;

  const parsed = z
    .object({ files: z.array(z.string().min(1)).min(1).max(100) })
    .safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return privateJson({ error: "Invalid file list." }, { status: 400 });
  }

  const zip = new JSZip();
  const uploadsRoot = path.resolve(process.cwd(), "public", "uploads");

  for (const requestedPath of parsed.data.files) {
    const relativePath = requestedPath.replace(/^[/\\]+/, "");
    const fullPath = path.resolve(process.cwd(), "public", relativePath);
    if (
      !fullPath.startsWith(`${uploadsRoot}${path.sep}`) ||
      !fs.existsSync(fullPath) ||
      !fs.statSync(fullPath).isFile()
    ) {
      continue;
    }

    zip.file(path.basename(fullPath), fs.readFileSync(fullPath));
  }

  const buffer = await zip.generateAsync({ type: "nodebuffer" });
  return new Response(new Uint8Array(buffer), {
    status: 200,
    headers: {
      ...PRIVATE_API_HEADERS,
      "Content-Type": "application/zip",
      "Content-Disposition": 'attachment; filename="files.zip"',
    },
  });
}
