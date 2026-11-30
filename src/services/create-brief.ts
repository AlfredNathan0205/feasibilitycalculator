/**
 * createBrief — orchestrates §5's full submission flow: Stage A (commercial
 * decision) + Stage B (required approvals) via the pure engine, then Stage D
 * (final status + Approval Code issuance) based on what Stage B produced.
 *
 * This is intentionally NOT a pure function — it's the one place that talks
 * to the database, wrapping everything in a single transaction so a brief
 * is never left half-written (decision without requirements, etc).
 *
 * Authorization is NOT checked in here — callers (the API route) must call
 * requireAccessRole(session, "account_manager"|"sales_coordinator") before
 * invoking this, per "all server-side data access must go through a single
 * authorisation layer" (§2). This function trusts its caller already did
 * that; it only handles the business logic and persistence.
 */

import { and, desc, eq, gte, isNull, lte, or } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as schema from "../db/schema.js";
import { listApprovalRecipients } from "./notifications/recipients.js";
import { computeOutcome, type DecisionInputs } from "../engine/decision.js";
import type { RuleSetPayload } from "../engine/scoring.js";
import { issueUniqueApprovalCode } from "./issue-approval-code.js";
import { generateRevokeToken } from "../engine/revoke-token.js";
import { shouldEscalateRequirement } from "../auth/authz.js";
import { deriveNicheForBrief, type NicheBriefDerivation } from "../engine/niche-brief.js";
import {
  todayLondon,
  type NicheFrameworkPayload,
  type NicheRoute,
} from "../engine/niche-assessment.js";
import { getCurrentAssessment } from "./niche-assessments.js";

/** §5 Stage C: a per-requirement pre-approval declaration, made inline at
 * submission time (the spec's step-2-of-the-wizard concept, folded into
 * this single-page form). Keyed by requirement type (e.g.
 * "marketing_resource") since that's what the submitter sees on the live
 * preview before the brief — and therefore its requirements' real ids —
 * exist yet. */
export interface PreApprovalDeclaration {
  nominatedManagerId: string;
  comment: string;
}

export interface BriefSubmissionInput {
  customerReference: string;
  tier: string;
  valuePotentialGbp: number;
  newRework: string;
  briefType: string;
  customerApproval: string;
  /** Legacy flag. Since the Niche Brand Assessment build this cannot be true
   * on its own: it is derived from a current approved assessment (nicheBrandId)
   * or set by the manual fine fragrance path (fineFragranceManualFlag). */
  nicheFfPreApproved: boolean;
  nicheFfRationale?: string | null;
  /** Niche brand the brief is for. The server looks up its current approved
   * assessment itself and never trusts a client-supplied band. */
  nicheBrandId?: string | null;
  /** The assessment the client believes is in force; must match the server's lookup. */
  nicheAssessmentId?: string | null;
  nicheRoute?: NicheRoute | null;
  nicheRouteRationale?: string | null;
  /** "Fine Fragrance pre-approved (not a niche brand)", with nicheFfRationale. */
  fineFragranceManualFlag?: boolean;
  strategicPriority: boolean;
  strategicPriorityRationale?: string | null;
  creativeApproach: string;
  marketingFlag: boolean;
  ppdFlag: boolean;
  gcmsFlag: boolean;
  /** A real calendar date, not a day-count — the engine derives
   * daysUntilDeadline from this and `submittedAt` itself, so the caller
   * doesn't have to get that arithmetic right twice. */
  deadline: Date;
  pvReference?: string | null;
  submittedBy: string;
  onBehalfOf?: string | null;
  /** Per-requirement pre-approval declarations, keyed by requirement type.
   * A key with no matching requirement raised by Stage B is silently
   * ignored — declaring pre-approval for a requirement that was never
   * going to be raised isn't an error, it's a no-op (the submitter can't
   * know in advance exactly which requirement types apply without
   * checking the live preview first, and the preview and the actual
   * Stage B computation are guaranteed to agree since they're the same
   * function). */
  preApprovals?: Record<string, PreApprovalDeclaration>;
}

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}

/** Friendly, pre-DB validation for the two things the spec calls out
 * explicitly as form-level errors, not silent defects (§5: "a deadline on
 * or before today is a validation error, not a requirement... reject it at
 * the form with 'check this date'"; §8: rationale mandatory whenever its
 * trigger flag is set). The database CHECK constraints back these up
 * regardless — this just gives a nicer error before ever reaching them. */
export function validateInput(input: BriefSubmissionInput, now: Date): void {
  const deadlineDay = input.deadline.toISOString().slice(0, 10);
  const today = now.toISOString().slice(0, 10);
  if (deadlineDay <= today) {
    throw new ValidationError("check this date");
  }
  if (input.strategicPriority && !input.strategicPriorityRationale?.trim()) {
    throw new ValidationError("A rationale is required when Strategic Priority is set");
  }
  for (const [requirementType, decl] of Object.entries(input.preApprovals ?? {})) {
    if (!decl.nominatedManagerId || !decl.comment?.trim()) {
      throw new ValidationError(
        `Pre-approval for "${requirementType}" requires both a nominated manager and a comment`,
      );
    }
  }
}

export function daysBetween(from: Date, to: Date): number {
  const msPerDay = 24 * 60 * 60 * 1000;
  return Math.round(
    (Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), to.getUTCDate()) -
      Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate())) /
      msPerDay,
  );
}

/** Resolves the current holder of a role, ONLY when exactly one person
 * currently holds it. `assignedHolderId` is a display/audit convenience,
 * not an authorization mechanism — actual permission to act is always
 * re-checked live against role_holders via authz.ts's
 * requireCanActOnRequirement, regardless of what's snapshotted here. When
 * a role has zero or multiple current holders (e.g. mid-handover),
 * leaving this null rather than guessing which one to snapshot is the
 * safer default; the UI falls back to showing the role name alone. */
export async function listCurrentHolderIds(
  db: PostgresJsDatabase<typeof schema>,
  roleKey: string,
  asOf: Date,
): Promise<string[]> {
  const asOfDay = asOf.toISOString().slice(0, 10);
  const holders = await db
    .select({ userId: schema.roleHolders.userId })
    .from(schema.roleHolders)
    .where(
      and(
        eq(schema.roleHolders.roleKey, roleKey),
        lte(schema.roleHolders.effectiveFrom, asOfDay),
        or(
          isNull(schema.roleHolders.effectiveTo),
          gte(schema.roleHolders.effectiveTo, asOfDay),
        ),
      ),
    );
  return holders.map((h) => h.userId);
}

/** §5 Stage C: "the named manager who gave the go-ahead, selected from
 * the people currently holding the relevant role" — a real check, not
 * just trusting whatever user id the client sends. */
export async function userCurrentlyHoldsRole(
  db: PostgresJsDatabase<typeof schema>,
  userId: string,
  roleKey: string,
  asOf: Date,
): Promise<boolean> {
  const asOfDay = asOf.toISOString().slice(0, 10);
  const rows = await db
    .select({ id: schema.roleHolders.id })
    .from(schema.roleHolders)
    .where(
      and(
        eq(schema.roleHolders.roleKey, roleKey),
        eq(schema.roleHolders.userId, userId),
        lte(schema.roleHolders.effectiveFrom, asOfDay),
        or(
          isNull(schema.roleHolders.effectiveTo),
          gte(schema.roleHolders.effectiveTo, asOfDay),
        ),
      ),
    );
  return rows.length > 0;
}

export async function getCurrentPublishedRuleSet(db: PostgresJsDatabase<typeof schema>) {
  const [ruleSet] = await db
    .select()
    .from(schema.ruleSets)
    .where(eq(schema.ruleSets.status, "published"))
    .orderBy(desc(schema.ruleSets.version))
    .limit(1);
  if (!ruleSet) {
    throw new Error("No published rule set found — has the version 1 seed been applied?");
  }
  return ruleSet;
}

export type DerivedNiche = Extract<NicheBriefDerivation, { ok: true }>;

/**
 * Looks up the brand's current approved assessment server-side and derives the
 * niche inputs (spec §6.3). Throws ValidationError for tampered or
 * inconsistent client input (§6.8 rule 3).
 */
export async function resolveNiche(
  db: PostgresJsDatabase<typeof schema>,
  input: BriefSubmissionInput,
  ruleSet: RuleSetPayload,
  now: Date,
): Promise<DerivedNiche> {
  let current = null;
  if (input.nicheBrandId) {
    const [brand] = await db
      .select()
      .from(schema.nicheBrands)
      .where(eq(schema.nicheBrands.id, input.nicheBrandId));
    if (!brand || !brand.active || brand.mergedIntoId) {
      throw new ValidationError("That niche brand is not available");
    }
    const a = await getCurrentAssessment(db, brand.id, todayLondon(now));
    if (a) {
      const [fw] = await db
        .select()
        .from(schema.nicheFrameworks)
        .where(eq(schema.nicheFrameworks.id, a.frameworkId));
      current = {
        id: a.id,
        reference: a.reference,
        band: a.band!,
        score: a.score!,
        validUntil: a.validUntil!,
        frameworkVersion: fw!.version,
        framework: fw!.payload as NicheFrameworkPayload,
      };
    }
  }
  const derived = deriveNicheForBrief({
    nicheBrandSelected: Boolean(input.nicheBrandId),
    current,
    clientAssessmentId: input.nicheAssessmentId ?? null,
    route: input.nicheRoute ?? null,
    routeRationale: input.nicheRouteRationale ?? null,
    manualFineFragrance: Boolean(input.fineFragranceManualFlag),
    manualRationale: input.nicheFfRationale ?? null,
    allowManualFineFragrance: ruleSet.nicheAssessment?.allowManualFineFragrance ?? true,
    clientNicheFfPreApproved: input.nicheFfPreApproved,
  });
  if (!derived.ok) throw new ValidationError(derived.error);
  return derived;
}

/**
 * Adds one open sign-off to a decision: works out who holds the role, escalates
 * to an Admin when every holder is the submitter (or the Account Manager of
 * record), and records the escalation. Used at submission and again when an
 * amended brief needs a sign-off asked afresh. Returns who should be emailed.
 */
export async function raisePendingRequirement(
  tx: PostgresJsDatabase<typeof schema>,
  args: {
    briefId: string;
    decisionId: string;
    requirementType: (typeof schema.requirementTypeEnum.enumValues)[number];
    role: string;
    submittedBy: string;
    onBehalfOf: string | null;
    actorId: string;
    round: number;
    now: Date;
  },
): Promise<{ id: string; recipients: string[]; escalated: boolean }> {
  const { now } = args;
  const holderIds = await listCurrentHolderIds(tx, args.role, now);
  const assignedHolderId = holderIds.length === 1 ? holderIds[0]! : null;
  // Self-approval conflict: if everyone who holds the role is the submitter or
  // the Account Manager of record, nobody can legitimately decide it, so it
  // goes to an Admin instead and is recorded as such.
  const escalate = shouldEscalateRequirement(holderIds, {
    submittedBy: args.submittedBy,
    onBehalfOf: args.onBehalfOf,
  });
  const [inserted] = await tx
    .insert(schema.approvalRequirements)
    .values({
      briefId: args.briefId,
      decisionId: args.decisionId,
      requirementType: args.requirementType,
      requiredRoleKey: args.role,
      assignedHolderId,
      state: "pending",
      round: args.round,
      escalatedAt: escalate ? now : null,
      escalationReason: escalate
        ? `Every current holder of ${args.role.replace(/_/g, " ")} is the submitter or the Account Manager of record, so this was escalated to an Admin.`
        : null,
    })
    .returning({ id: schema.approvalRequirements.id });
  if (!inserted) throw new Error("Failed to insert approval requirement");
  const recipients = await listApprovalRecipients(tx, args.role, now, [
    args.submittedBy,
    args.onBehalfOf,
  ]);
  if (escalate) {
    await tx.insert(schema.auditEvents).values({
      actorId: args.actorId,
      action: "requirement.escalated_to_admin",
      entityType: "approval_requirement",
      entityId: inserted.id,
      before: null,
      after: {
        reason: "self_approval_conflict",
        requirementType: args.requirementType,
        requiredRoleKey: args.role,
      },
      requestCorrelationId: crypto.randomUUID(),
    });
  }
  return { id: inserted.id, recipients, escalated: escalate };
}

export interface CreateBriefResult {
  briefId: string;
  decisionId: string;
  commercialDecision: "auto_approved" | "pending" | "declined";
  finalStatus: "pending" | "approved" | "declined" | "amendments_required";
  score: number;
  approvalCode: string | null;
  requirementCount: number;
  /** Set when a niche brand had no current approved assessment (brief scored as standard). */
  nicheWarning?: "no_current_assessment" | null;
}

export async function createBrief(
  db: PostgresJsDatabase<typeof schema>,
  input: BriefSubmissionInput,
  now: Date = new Date(),
): Promise<CreateBriefResult> {
  validateInput(input, now);

  const ruleSetRow = await getCurrentPublishedRuleSet(db);
  const ruleSet = ruleSetRow.payload as RuleSetPayload;

  const daysUntilDeadline = daysBetween(now, input.deadline);

  const niche = await resolveNiche(db, input, ruleSet, now);

  const decisionInputs: DecisionInputs = {
    customerTier: input.tier,
    valuePotentialGbp: input.valuePotentialGbp,
    newRework: input.newRework,
    briefType: input.briefType,
    customerApproval: input.customerApproval,
    strategicPriority: input.strategicPriority,
    creativeApproach: input.creativeApproach,
    nicheFfPreApproved: niche.nicheFfPreApproved,
    nicheBypass: niche.nicheBypass,
    nicheBand: niche.nicheBand,
    nicheRoute: niche.nicheRoute,
    marketingFlag: input.marketingFlag,
    ppdFlag: input.ppdFlag,
    gcmsFlag: input.gcmsFlag,
    daysUntilDeadline,
  };

  // A brief the score declines raises no sign-offs at all (computeOutcome).
  const { stageA, requirements } = computeOutcome(decisionInputs, ruleSet);

  return db.transaction(async (tx) => {
    const [brief] = await tx
      .insert(schema.briefs)
      .values({
        customerReference: input.customerReference,
        tier: input.tier,
        valuePotentialGbp: String(input.valuePotentialGbp),
        newRework: input.newRework,
        briefType: input.briefType,
        customerApproval: input.customerApproval,
        nicheFfPreApproved: niche.nicheFfPreApproved,
        nicheFfRationale: niche.nicheFfRationale,
        nicheBrandId: input.nicheBrandId ?? null,
        nicheAssessmentId: niche.snapshot?.assessmentId ?? null,
        nicheRoute: niche.nicheRoute,
        nicheRouteRationale: niche.nicheRouteRationale,
        fineFragranceManualFlag: niche.fineFragranceManualFlag,
        strategicPriority: input.strategicPriority,
        strategicPriorityRationale: input.strategicPriorityRationale ?? null,
        creativeApproach: input.creativeApproach,
        marketingFlag: input.marketingFlag,
        ppdFlag: input.ppdFlag,
        gcmsFlag: input.gcmsFlag,
        deadline: input.deadline.toISOString().slice(0, 10),
        pvReference: input.pvReference ?? null,
        submittedBy: input.submittedBy,
        onBehalfOf: input.onBehalfOf ?? null,
        submittedAt: now,
      })
      .returning();
    if (!brief) throw new Error("Failed to insert brief");

    // §5 Stage D can't be fully computed until we know which requirements
    // were satisfied by an inline pre-approval declaration (Stage C) — so
    // the decision row is inserted with a placeholder finalStatus first,
    // then finalized after the requirements loop below, the same pattern
    // decideRequirement.ts uses for a later approve/reject.
    const [decision] = await tx
      .insert(schema.decisions)
      .values({
        briefId: brief.id,
        ruleSetId: ruleSetRow.id,
        computedScore: String(stageA.score),
        scoreBreakdown: stageA.scoreBreakdown,
        commercialDecision: stageA.commercialDecision,
        finalStatus: "pending",
        approvalCode: null,
        codeIssuedAt: null,
        nicheSnapshot: niche.snapshot,
      })
      .returning();
    if (!decision) throw new Error("Failed to insert decision");

    // §5 Stage C: for each requirement, the submitter may have declared
    // it pre-approved inline. Insert accordingly and track whether the
    // brief is fully clear right now (Stage D needs "satisfied", not
    // "zero requirements" — a pre-approved requirement counts as
    // satisfied even though it exists).
    let allRequirementsSatisfied = true;
    // Who to tell about each open sign-off; one email per person per brief.
    const approvalRequests = new Map<string, string[]>();
    for (const requirement of requirements) {
      const declaration = input.preApprovals?.[requirement.requirementType];

      if (declaration) {
        const managerHoldsRole = await userCurrentlyHoldsRole(
          tx,
          declaration.nominatedManagerId,
          requirement.role,
          now,
        );
        if (!managerHoldsRole) {
          throw new ValidationError(
            `The nominated manager for "${requirement.requirementType}" does not currently hold the required role "${requirement.role}"`,
          );
        }

        const revokeToken = generateRevokeToken(now);
        await tx.insert(schema.approvalRequirements).values({
          briefId: brief.id,
          decisionId: decision.id,
          requirementType: requirement.requirementType,
          requiredRoleKey: requirement.role,
          assignedHolderId: declaration.nominatedManagerId,
          state: "pre_approved",
          preApprovalNominatedManagerId: declaration.nominatedManagerId,
          preApprovalSubmitterComment: declaration.comment,
          revokeTokenHash: revokeToken.hash,
          revokeWindowExpiresAt: revokeToken.expiresAt,
        });

        // Queued for whenever real email sending exists (backlog item);
        // storing the raw token here (not just its hash) is the outbox
        // pattern — the eventual send step reads this row, builds the
        // link, emails it, and never persists the token anywhere else.
        // The submitter's own API response never sees this raw token.
        await tx.insert(schema.notifications).values({
          recipientId: declaration.nominatedManagerId,
          channel: "email",
          template: "pre_approval_declared",
          payload: {
            briefId: brief.id,
            customerReference: brief.customerReference,
            requirementType: requirement.requirementType,
            submitterComment: declaration.comment,
            rawRevokeToken: revokeToken.rawToken,
            revokeWindowExpiresAt: revokeToken.expiresAt.toISOString(),
          },
          deliveryStatus: "queued",
        });
      } else {
        allRequirementsSatisfied = false;
        const raised = await raisePendingRequirement(tx, {
          briefId: brief.id,
          decisionId: decision.id,
          requirementType: requirement.requirementType,
          role: requirement.role,
          submittedBy: input.submittedBy,
          onBehalfOf: input.onBehalfOf ?? null,
          actorId: input.submittedBy,
          round: 0,
          now,
        });
        for (const userId of raised.recipients) {
          const types = approvalRequests.get(userId) ?? [];
          types.push(requirement.requirementType);
          approvalRequests.set(userId, types);
        }
      }
    }

    for (const [recipientId, requirementTypes] of approvalRequests) {
      await tx.insert(schema.notifications).values({
        recipientId,
        channel: "email",
        template: "approval_requested",
        payload: {
          briefId: brief.id,
          customerReference: brief.customerReference,
          requirementTypes,
          deadline: input.deadline.toISOString().slice(0, 10),
        },
        deliveryStatus: "queued",
      });
    }

    // Now finalize Stage D: declined wins outright regardless of anything
    // above; otherwise fully clear only if EVERY requirement (zero of
    // them, or all pre-approved) is satisfied.
    const finalStatus: "pending" | "approved" | "declined" =
      stageA.commercialDecision === "declined"
        ? "declined"
        : allRequirementsSatisfied
          ? "approved"
          : "pending";

    let approvalCode: string | null = null;
    let codeIssuedAt: Date | null = null;
    if (finalStatus === "approved") {
      approvalCode = await issueUniqueApprovalCode(tx, now);
      codeIssuedAt = now;
    }

    await tx
      .update(schema.decisions)
      .set({ finalStatus, approvalCode, codeIssuedAt })
      .where(eq(schema.decisions.id, decision.id));

    await tx.insert(schema.auditEvents).values({
      actorId: input.submittedBy,
      action: "brief.submitted",
      entityType: "brief",
      entityId: brief.id,
      before: null,
      after: {
        commercialDecision: stageA.commercialDecision,
        finalStatus,
        score: stageA.score,
        requirementCount: requirements.length,
        approvalCode,
        niche: niche.snapshot
          ? { ...niche.snapshot }
          : niche.fineFragranceManualFlag
            ? { manualFineFragrance: true }
            : null,
      },
      requestCorrelationId: crypto.randomUUID(),
    });

    return {
      briefId: brief.id,
      decisionId: decision.id,
      commercialDecision: stageA.commercialDecision,
      finalStatus,
      score: stageA.score,
      approvalCode,
      requirementCount: requirements.length,
      nicheWarning: niche.warning,
    };
  });
}
