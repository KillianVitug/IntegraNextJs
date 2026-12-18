import { sql } from "drizzle-orm";
import { pgTable } from "drizzle-orm/pg-core";
import type { DbClient } from "@/db";
import { baseAccountColumns } from "@/db/schema";

// Drizzle names even defaulted columns in INSERT. Let Postgres apply the
// permission default when present so account creation works before 0131 too.
export const accountInsertTable = pgTable("auth_accounts", baseAccountColumns());

export async function hasDtrAccessColumn(tx: Pick<DbClient, "select">) {
  const [column] = await tx.select({ present: sql<boolean>`true` })
    .from(sql`pg_catalog.pg_attribute`)
    .where(sql`attrelid = 'auth_accounts'::regclass
      and attname = 'can_manage_dtr_corrections' and not attisdropped`)
    .limit(1);
  return column?.present === true;
}
