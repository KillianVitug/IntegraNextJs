import { randomUUID } from "crypto";
import { mkdir, writeFile } from "fs/promises";
import path from "path";
import { AUTH_PERMISSIONS } from "@/lib/auth/permissions";
import { authorizeApi, privateJson } from "@/lib/auth/http";

const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

export async function POST(req: Request) {
  try {
    const authorization = await authorizeApi([AUTH_PERMISSIONS.FILES_MANAGE]);
    if (authorization.error) return authorization.error;

    const formData = await req.formData();
    const file = formData.get("file");
    if (!(file instanceof File) || file.size === 0) {
      return privateJson({ error: "No file uploaded." }, { status: 400 });
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      return privateJson(
        { error: "File exceeds the 20 MB limit." },
        { status: 413 },
      );
    }

    const bytes = await file.arrayBuffer();
    const uploadDir = path.join(process.cwd(), "public", "uploads");
    await mkdir(uploadDir, { recursive: true });

    const extension = path.extname(path.basename(file.name)).slice(0, 20);
    const serverFileName = `${randomUUID()}${extension}`;
    await writeFile(path.join(uploadDir, serverFileName), Buffer.from(bytes));

    return privateJson({
      success: true,
      filePath: `/uploads/${serverFileName}`,
      originalName: path.basename(file.name),
      size: file.size,
      extension: extension.replace(/^\./, ""),
      mime: file.type,
    });
  } catch (error) {
    console.error("UPLOAD ERROR:", error);
    return privateJson({ error: "Upload failed." }, { status: 500 });
  }
}
