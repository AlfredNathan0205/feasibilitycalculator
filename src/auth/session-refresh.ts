import { eq } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as schema from "../db/schema.js";
import { resolveSessionRoles } from "./resolve-session-roles.js";

/** A signed-in session is trusted for this long before roles are looked up again. */
export const ROLE_REFRESH_MS = 5 * 60 * 1000;

/** Longest a sign-in lasts before the person must sign in again. */
export const SESSION_MAX_AGE_SECONDS = 12 * 60 * 60;

export function rolesAreStale(checkedAt: unknown, now: number = Date.now()): boolean {
  return typeof checkedAt !== "number" || now - checkedAt > ROLE_REFRESH_MS;
}

/**
 * Current roles for a signed-in user. A person who has since been
 * deactivated (or removed) keeps no roles, so every permission check fails
 * within minutes instead of lasting as long as their sign-in cookie.
 */
export async function refreshSessionRoles(
  db: PostgresJsDatabase<typeof schema>,
  userId: string,
  asOf: Date = new Date(),
): Promise<{ accessRoles: string[]; approvalAuthorityRoles: string[] }> {
  const [user] = await db
    .select({ active: schema.users.active })
    .from(schema.users)
    .where(eq(schema.users.id, userId));
  if (!user || !user.active) return { accessRoles: [], approvalAuthorityRoles: [] };
  return resolveSessionRoles(db, userId, asOf);
}
