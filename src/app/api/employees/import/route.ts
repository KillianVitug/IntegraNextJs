import { NextRequest } from "next/server";
import {
  EmployeeCsvImportError,
  importEmployeesFromCsv,
  parseCsv,
} from "@/app/actions/employeeCSVImport";
import { AUTH_PERMISSIONS } from "@/lib/auth/permissions";
import { authorizeApi, privateJson } from "@/lib/auth/http";

export async function POST(req: NextRequest) {
  try {
    const authorization = await authorizeApi([AUTH_PERMISSIONS.EMPLOYEE_MANAGE]);
    if (authorization.error) return authorization.error;

    const formData = await req.formData();
    const file = formData.get("file") as File;

    if (!file) {
      return privateJson(
        { success: false, error: "No file uploaded", errors: ["No file uploaded"] },
        { status: 400 },
      );
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const rows = parseCsv(buffer);
    const result = await importEmployeesFromCsv(rows);

    return privateJson(result);
  } catch (err) {
    if (err instanceof EmployeeCsvImportError) {
      return privateJson(
        {
          success: false,
          error: err.message,
          errors: err.errors,
        },
        { status: 400 },
      );
    }

    console.error("CSV IMPORT ERROR:", err);
    return privateJson(
      {
        success: false,
        error: err instanceof Error ? err.message : "Import failed",
        errors: [err instanceof Error ? err.message : "Import failed"],
      },
      { status: 500 },
    );
  }
}
  
