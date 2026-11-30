/**
 * Prepares the two configuration changes from the Nov 2026 amendments as
 * DRAFTS. Nothing is published: an Admin opens each draft, runs the replay and
 * publishes it, as for any other change.
 *
 *  1. Rule set: short-deadline window 14 -> 21 days (3 weeks).
 *  2. Niche framework: reviewer role Commercial Director -> General Manager
 *     (Pauline reviews Niche Brand Protocol assessments).
 *
 * Usage: DATABASE_URL=... tsx src/db/seed/prepare-amendments-drafts.ts <admin-upn>
 */
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { desc, eq } from "drizzle-orm";
import * as schema from "../schema.js";
import type { RuleSetPayload } from "../../engine/scoring.js";
import type { NicheFrameworkPayload } from "../../engine/niche-assessment.js";
import { createDraftRuleSet, updateDraftPayload } from "../../services/rule-set-editor.js";

async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL must be set");
  const upn = process.argv[2];
  if (!upn) throw new Error("Usage: prepare-amendments-drafts.ts <admin-upn>");

  const sql = postgres(databaseUrl);
  const db = drizzle(sql, { schema });
  try {
    const [user] = await db.select().from(schema.users).where(eq(schema.users.upn, upn));
    if (!user) throw new Error(`No user with upn ${upn} (they must have signed in once)`);

    // 1. Rule set
    const [published] = await db
      .select()
      .from(schema.ruleSets)
      .where(eq(schema.ruleSets.status, "published"))
      .orderBy(desc(schema.ruleSets.version))
      .limit(1);
    if (!published) throw new Error("No published rule set");
    const payload = published.payload as RuleSetPayload;
    if (payload.deadlineWindowDays === 21) {
      console.log(`Rule set v${published.version} already has a 21-day window.`);
    } else {
      const [existingDraft] = await db
        .select()
        .from(schema.ruleSets)
        .where(eq(schema.ruleSets.status, "draft"));
      if (existingDraft) {
        console.log(
          `Rule set draft v${existingDraft.version} already exists; set its deadline window to 21 in the editor.`,
        );
      } else {
        const draft = await createDraftRuleSet(db, { createdBy: user.id });
        await updateDraftPayload(db, {
          ruleSetId: draft.id,
          payload: { ...payload, deadlineWindowDays: 21 },
        });
        console.log(`Created rule set draft v${draft.version} (deadline window 21 days).`);
      }
    }

    // 2. Niche framework
    const [fw] = await db
      .select()
      .from(schema.nicheFrameworks)
      .where(eq(schema.nicheFrameworks.status, "published"));
    if (!fw) {
      console.log("No published niche framework; nothing to change.");
    } else if ((fw.payload as NicheFrameworkPayload).reviewerRoleKey === "general_manager") {
      console.log(`Niche framework v${fw.version} already uses the General Manager.`);
    } else {
      const [existing] = await db
        .select()
        .from(schema.nicheFrameworks)
        .where(eq(schema.nicheFrameworks.status, "draft"));
      if (existing) {
        console.log(
          `Niche framework draft v${existing.version} already exists; set its reviewer role to General Manager in the editor.`,
        );
      } else {
        const all = await db.select().from(schema.nicheFrameworks);
        const version = Math.max(...all.map((f) => f.version)) + 1;
        await db.insert(schema.nicheFrameworks).values({
          version,
          status: "draft",
          payload: { ...(fw.payload as NicheFrameworkPayload), reviewerRoleKey: "general_manager" },
          sourceNote: `Draft based on version ${fw.version}: reviewer role is now the General Manager`,
          createdBy: user.id,
        });
        console.log(`Created niche framework draft v${version} (reviewer: General Manager).`);
      }
    }
  } finally {
    await sql.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
