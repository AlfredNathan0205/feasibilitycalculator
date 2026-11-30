import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { and, eq, inArray, isNull } from "drizzle-orm";
import * as schema from "../db/schema.js";
import { createBrief, ValidationError } from "./create-brief.js";
import {
  decideRequirement,
  listPendingRequirementsForRoles,
  ValidationError as DecideValidationError,
} from "./decide-requirement.js";
import { AmendmentNotAllowedError, resubmitBrief, type AmendBriefInput } from "./amend-brief.js";

const databaseUrl = process.env.DATABASE_URL;
const describeIfDb = databaseUrl ? describe : describe.skip;
type Db = ReturnType<typeof drizzle<typeof schema>>;
class Rollback extends Error {}

describeIfDb("amendments (integration, each test rolls back)", () => {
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

  async function person(tx: Db, name: string, role?: string) {
    const t = tag();
    const [u] = await tx
      .insert(schema.users)
      .values({
        entraObjectId: `amend-${t}`,
        upn: `${t}@amend.example`,
        displayName: name,
        email: `${t}@amend.example`,
        active: true,
      })
      .returning();
    if (role) {
      await tx
        .insert(schema.roleHolders)
        .values({ roleKey: role, userId: u!.id, effectiveFrom: "2020-01-01" });
    }
    return u!;
  }

  /** Marketing (Selena) and GCMS (Jo) sign-offs, a distant deadline, a high score. */
  function submission(submittedBy: string, over: Record<string, unknown> = {}) {
    return {
      customerReference: `AMEND-${tag()}`,
      tier: "A",
      valuePotentialGbp: 1_000_000,
      newRework: "New",
      briefType: "Exclusive",
      customerApproval: "Direct",
      nicheFfPreApproved: false,
      strategicPriority: false,
      creativeApproach: "Library Only",
      marketingFlag: true,
      ppdFlag: false,
      gcmsFlag: true,
      deadline: daysAhead(60),
      submittedBy,
      ...over,
    } as Parameters<typeof createBrief>[1];
  }
  function amended(
    briefId: string,
    by: string,
    over: Record<string, unknown> = {},
  ): AmendBriefInput {
    const { submittedBy: _s, onBehalfOf: _o, preApprovals: _p, ...rest } = submission(by);
    void _s;
    void _o;
    void _p;
    return { ...rest, briefId, amendedBy: by, ...over } as AmendBriefInput;
  }
  async function reqs(tx: Db, briefId: string) {
    return tx
      .select()
      .from(schema.approvalRequirements)
      .where(eq(schema.approvalRequirements.briefId, briefId));
  }
  async function setup(tx: Db) {
    await tx
      .delete(schema.roleHolders)
      .where(
        inArray(schema.roleHolders.roleKey, [
          "divisional_head_marketing",
          "analytical_manager",
          "development_director",
        ]),
      );
    const am = await person(tx, "AM");
    const selena = await person(tx, "Selena", "divisional_head_marketing");
    const jo = await person(tx, "Jo", "analytical_manager");
    const claire = await person(tx, "Claire", "analytical_manager");
    return { am, selena, jo, claire };
  }

  it("Selena approves, Jo rejects: the brief goes back to the account manager and keeps both decisions", async () => {
    await inRollback(async (tx) => {
      const { am, selena, jo, claire } = await setup(tx);
      const r = await createBrief(tx, submission(am.id));
      const rows = await reqs(tx, r.briefId);
      const marketing = rows.find((x) => x.requirementType === "marketing_resource")!;
      const gcms = rows.find((x) => x.requirementType === "gcms_resource")!;

      await decideRequirement(tx, {
        requirementId: marketing.id,
        decidedBy: selena.id,
        decision: "approve",
      });
      const res = await decideRequirement(tx, {
        requirementId: gcms.id,
        decidedBy: jo.id,
        decision: "reject",
        comment: "Not enough lead time",
      });
      expect(res.finalStatus).toBe("amendments_required");

      const after = await reqs(tx, r.briefId);
      expect(after.find((x) => x.id === marketing.id)!.state).toBe("approved");
      expect(after.find((x) => x.id === gcms.id)).toMatchObject({
        state: "rejected",
        comment: "Not enough lead time",
      });

      const mail = await tx
        .select()
        .from(schema.notifications)
        .where(
          and(
            eq(schema.notifications.recipientId, am.id),
            eq(schema.notifications.template, "amendments_required"),
          ),
        );
      expect(mail).toHaveLength(1);
      expect((mail[0]!.payload as { comment: string }).comment).toBe("Not enough lead time");

      // It leaves everyone's queue until it is resubmitted.
      const queue = await listPendingRequirementsForRoles(tx, ["analytical_manager"]);
      expect(queue.filter((q) => q.briefId === r.briefId)).toHaveLength(0);
      void claire;
    });
  });

  it("resubmitting keeps Selena's approval, asks Jo again, and saves the earlier round", async () => {
    await inRollback(async (tx) => {
      const { am, selena, jo } = await setup(tx);
      const r = await createBrief(tx, submission(am.id));
      const rows = await reqs(tx, r.briefId);
      const marketing = rows.find((x) => x.requirementType === "marketing_resource")!;
      const gcms = rows.find((x) => x.requirementType === "gcms_resource")!;
      await decideRequirement(tx, {
        requirementId: marketing.id,
        decidedBy: selena.id,
        decision: "approve",
      });
      await decideRequirement(tx, {
        requirementId: gcms.id,
        decidedBy: jo.id,
        decision: "reject",
        comment: "Not enough lead time",
      });

      const out = await resubmitBrief(tx, amended(r.briefId, am.id));
      expect(out).toMatchObject({ finalStatus: "pending", revision: 1, carriedCount: 1 });
      expect(out.outstandingCount).toBe(1);

      const all = await reqs(tx, r.briefId);
      const live = all.filter((x) => !x.supersededAt);
      expect(live.find((x) => x.requirementType === "marketing_resource")).toMatchObject({
        id: marketing.id,
        state: "approved",
      });
      const newGcms = live.find((x) => x.requirementType === "gcms_resource")!;
      expect(newGcms).toMatchObject({ state: "pending", round: 1 });
      expect(newGcms.id).not.toBe(gcms.id);

      // The returned sign-off stays on record, with Jo's comment and the reason it was closed.
      const old = all.find((x) => x.id === gcms.id)!;
      expect(old).toMatchObject({ state: "rejected", comment: "Not enough lead time" });
      expect(old.supersededAt).not.toBeNull();

      const [rev] = await tx
        .select()
        .from(schema.briefRevisions)
        .where(eq(schema.briefRevisions.briefId, r.briefId));
      expect(rev).toMatchObject({ revision: 0, amendedBy: am.id });
      expect((rev!.returnedBecause as Array<{ comment: string }>)[0]!.comment).toBe(
        "Not enough lead time",
      );

      // Jo approves the new request: the brief is approved and gets its code.
      const done = await decideRequirement(tx, {
        requirementId: newGcms.id,
        decidedBy: jo.id,
        decision: "approve",
      });
      expect(done).toMatchObject({ finalStatus: "approved", codeJustIssued: true });
    });
  });

  it("conditional approval: a manager asks for a longer deadline; the amended deadline clears that sign-off", async () => {
    await inRollback(async (tx) => {
      const { am } = await setup(tx);
      const dd = await person(tx, "Jo (Development Director)", "development_director");
      const r = await createBrief(
        tx,
        submission(am.id, { marketingFlag: false, gcmsFlag: false, deadline: daysAhead(14) }),
      );
      const rows = await reqs(tx, r.briefId);
      const short = rows.find((x) => x.requirementType === "short_deadline")!;
      expect(short).toBeDefined();
      const res = await decideRequirement(tx, {
        requirementId: short.id,
        decidedBy: dd.id,
        decision: "request_amendments",
        comment: "I can only do three weeks",
      });
      expect(res).toMatchObject({
        requirementState: "amendments_requested",
        finalStatus: "amendments_required",
      });

      const out = await resubmitBrief(
        tx,
        amended(r.briefId, am.id, {
          marketingFlag: false,
          gcmsFlag: false,
          deadline: daysAhead(30),
        }),
      );
      expect(out.finalStatus).toBe("approved");
      expect(out.approvalCode).not.toBeNull();
      const old = (await reqs(tx, r.briefId)).find((x) => x.id === short.id)!;
      expect(old.state).toBe("amendments_requested");
      expect(old.comment).toBe("I can only do three weeks");
      expect(old.supersededAt).not.toBeNull();
    });
  });

  it("only the submitter (or the Account Manager of record) can resubmit, and only when amendments are required", async () => {
    await inRollback(async (tx) => {
      const { am, jo } = await setup(tx);
      const other = await person(tx, "Someone else");
      const r = await createBrief(tx, submission(am.id));
      await expect(resubmitBrief(tx, amended(r.briefId, am.id))).rejects.toThrow(
        ValidationError,
      );
      const gcms = (await reqs(tx, r.briefId)).find(
        (x) => x.requirementType === "gcms_resource",
      )!;
      await decideRequirement(tx, {
        requirementId: gcms.id,
        decidedBy: jo.id,
        decision: "reject",
        comment: "No",
      });
      await expect(resubmitBrief(tx, amended(r.briefId, other.id))).rejects.toThrow(
        AmendmentNotAllowedError,
      );
    });
  });

  it("a decided brief can no longer be decided by another manager while it is with the submitter", async () => {
    await inRollback(async (tx) => {
      const { am, selena, jo } = await setup(tx);
      const r = await createBrief(tx, submission(am.id));
      const rows = await reqs(tx, r.briefId);
      await decideRequirement(tx, {
        requirementId: rows.find((x) => x.requirementType === "gcms_resource")!.id,
        decidedBy: jo.id,
        decision: "reject",
        comment: "No",
      });
      await expect(
        decideRequirement(tx, {
          requirementId: rows.find((x) => x.requirementType === "marketing_resource")!.id,
          decidedBy: selena.id,
          decision: "approve",
        }),
      ).rejects.toThrow(DecideValidationError);
      const live = await tx
        .select()
        .from(schema.approvalRequirements)
        .where(
          and(
            eq(schema.approvalRequirements.briefId, r.briefId),
            isNull(schema.approvalRequirements.supersededAt),
          ),
        );
      expect(live).toHaveLength(2);
    });
  });
});
