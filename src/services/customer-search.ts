import { and, asc, eq, sql } from "drizzle-orm";
import * as schema from "../db/schema.js";
import type { getDb } from "../lib/db.js";

type Db = ReturnType<typeof getDb>;

export interface CustomerMatch {
  name: string;
  tier: string | null;
}

/** Escape LIKE wildcards so user input is matched literally. */
function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/**
 * Customers matching what the user has typed: names that START with the text
 * come first, then names containing it (so "ineos" finds "INEOS" and
 * "ald" finds "ALDI"). Case-insensitive; at most `limit` rows.
 */
export async function searchCustomers(
  db: Db,
  rawQuery: string,
  limit = 8,
): Promise<CustomerMatch[]> {
  const q = rawQuery.replace(/\s+/g, " ").trim();
  if (q.length === 0) return [];
  const like = escapeLike(q.toLowerCase());
  const nameLower = sql`lower(${schema.customers.name})`;

  return db
    .select({ name: schema.customers.name, tier: schema.customers.tier })
    .from(schema.customers)
    .where(
      and(
        eq(schema.customers.active, true),
        sql`${nameLower} like ${"%" + like + "%"} escape '\\'`,
      ),
    )
    .orderBy(
      sql`case when ${nameLower} like ${like + "%"} escape '\\' then 0 else 1 end`,
      asc(nameLower),
    )
    .limit(Math.min(Math.max(limit, 1), 20));
}
