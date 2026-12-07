import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "../db/schema.js";
import { createBrief } from "./create-brief.js";
import { briefScopeFor } from "./brief-queries.js";
import { listPreviousBriefsForCustomer } from "./previous-briefs.js";

const databaseUrl = process.env.DATABASE_URL;
const describeIfDb = databaseUrl ? describe : describe.skip;
type Db = ReturnType<typeof drizzle<typeof schema>>;
class Rollback extends Error {}

describeIfDb("previous briefs for a customer (each test rolls back)", () => {
  let client: ReturnType<typeof postgres>;
  let db: Db;
  beforeAll(() => {
    client = postgres(databaseUrl!);
    db = drizzle(client, { schema });
  });
  afterAll(async () => {
    await client.end();
  });

  async function inRollback(fn: (tx: Db) => Promise<void>) {
    try {
      await db.transaction(async (tx) => {
        await fn(tx as unknown as Db);
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    }
  }
  const tag = () => Math.random().toString(36).slice(2, 9);
  const daysAhead = (n: number) => {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() + n);
    return d;
  };
  async function person(tx: Db, name: string) {
    const t = tag();
    const [u] = await tx
      .insert(schema.users)
      .values({
        entraObjectId: `prev-${t}`,
        upn: `${t}@prev.example`,
        displayName: name,
        email: `${t}@prev.example`,
        active: true,
      })
      .returning();
    return u!;
  }
  function submission(submittedBy: string, customerReference: string, over = {}) {
    return {
      customerReference,
      tier: "A",
      valuePotentialGbp: 250_000,
      newRework: "New",
      briefType: "Exclusive",
      customerApproval: "Direct",
      nicheFfPreApproved: false,
      strategicPriority: false,
      creativeApproach: "Library Only",
      marketingFlag: true,
      ppdFlag: false,
      gcmsFlag: false,
      deadline: daysAhead(60),
      submittedBy,
      pvReference: "PV-123",
      ...over,
    } as Parameters<typeof createBrief>[1];
  }
  const scopeOf = (userId: string) =>
    briefScopeFor({ userId, accessRoles: ["account_manager"], approvalAuthorityRoles: [] });

  it("lists only this customer's briefs that the user can see, newest first, ignoring case", async () => {
    await inRollback(async (tx) => {
      const sam = await person(tx, "Sam");
      const other = await person(tx, "Other AM");
      const cust = `CUST-${tag()}`;
      await createBrief(tx, submission(sam.id, cust, { valuePotentialGbp: 111_000 }));
      await createBrief(tx, submission(sam.id, ` ${cust.toLowerCase()} `, { valuePotentialGbp: 222_000, newRework: "Rework (Of Selling)" }));
      await createBrief(tx, submission(sam.id, `OTHER-${tag()}`));
      await createBrief(tx, submission(other.id, cust));

      const list = await listPreviousBriefsForCustomer(tx, scopeOf(sam.id), cust.toUpperCase());
      expect(list).toHaveLength(2);
      expect(list[0]!.values.valuePotentialGbp).toBe("222000");
      expect(list[1]!.values.valuePotentialGbp).toBe("111000");
      expect(list.every((b) => b.finalStatus)).toBe(true);
    });
  });

  it("copies the scoring and routing fields but never the deadline or PV reference", async () => {
    await inRollback(async (tx) => {
      const sam = await person(tx, "Sam");
      const cust = `CUST-${tag()}`;
      await createBrief(tx, submission(sam.id, cust, { marketingFlag: true, ppdFlag: true }));
      const [b] = await listPreviousBriefsForCustomer(tx, scopeOf(sam.id), cust);
      expect(b!.values).toMatchObject({
        customerReference: cust,
        tier: "A",
        briefType: "Exclusive",
        customerApproval: "Direct",
        creativeApproach: "Library Only",
        marketingFlag: true,
        ppdFlag: true,
        deadline: "",
        pvReference: "",
      });
    });
  });

  it("returns nothing for a blank name or a user with no briefs for the customer", async () => {
    await inRollback(async (tx) => {
      const sam = await person(tx, "Sam");
      const other = await person(tx, "Other AM");
      const cust = `CUST-${tag()}`;
      await createBrief(tx, submission(other.id, cust));
      expect(await listPreviousBriefsForCustomer(tx, scopeOf(sam.id), "   ")).toEqual([]);
      expect(await listPreviousBriefsForCustomer(tx, scopeOf(sam.id), cust)).toEqual([]);
    });
  });

  it("matches % and _ literally (no wildcard leak)", async () => {
    await inRollback(async (tx) => {
      const sam = await person(tx, "Sam");
      await createBrief(tx, submission(sam.id, `ACME-${tag()}`));
      expect(await listPreviousBriefsForCustomer(tx, scopeOf(sam.id), "%")).toEqual([]);
    });
  });
});
