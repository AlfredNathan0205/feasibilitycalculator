import { and, desc, eq, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as schema from "../db/schema.js";
import { scopeCondition, type BriefScope } from "./brief-queries.js";
import { briefToFormValues, type BriefFormValues } from "./brief-form-values.js";

type Db = PostgresJsDatabase<typeof schema>;

export interface PreviousBrief {
  id: string;
  submittedAt: Date;
  newRework: string;
  briefType: string;
  tier: string;
  finalStatus: "pending" | "approved" | "declined" | "amendments_required";
  approvalCode: string | null;
  /** What the form is filled with if this brief is chosen (deadline and PV reference left blank). */
  values: BriefFormValues;
}

const normalise = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

/**
 * Earlier briefs for a customer that this user may already see, newest first.
 * Matches the customer name exactly (ignoring case and extra spaces), so a
 * lookup for "ALDI" never offers briefs for another customer.
 */
export async function listPreviousBriefsForCustomer(
  db: Db,
  scope: BriefScope,
  customer: string,
  limit = 15,
): Promise<PreviousBrief[]> {
  const name = normalise(customer);
  if (!name) return [];

  const rows = await db
    .select({
      brief: schema.briefs,
      nicheBrandName: schema.nicheBrands.name,
      finalStatus: schema.decisions.finalStatus,
      approvalCode: schema.decisions.approvalCode,
    })
    .from(schema.briefs)
    .innerJoin(schema.decisions, eq(schema.decisions.briefId, schema.briefs.id))
    .leftJoin(schema.nicheBrands, eq(schema.nicheBrands.id, schema.briefs.nicheBrandId))
    .where(
      and(
        sql`lower(regexp_replace(btrim(${schema.briefs.customerReference}), '\\s+', ' ', 'g')) = ${name}`,
        scopeCondition(scope),
      ),
    )
    .orderBy(desc(schema.briefs.submittedAt))
    .limit(Math.min(Math.max(limit, 1), 30));

  return rows.map((r) => ({
    id: r.brief.id,
    submittedAt: r.brief.submittedAt,
    newRework: r.brief.newRework,
    briefType: r.brief.briefType,
    tier: r.brief.tier,
    finalStatus: r.finalStatus,
    approvalCode: r.approvalCode,
    values: briefToFormValues(r.brief, r.nicheBrandName, "copy"),
  }));
}
