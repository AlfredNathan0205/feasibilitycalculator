/**
 * Amendments. When a manager rejects a sign-off or asks for changes, the brief
 * goes back to its submitter with the manager's comment (decideRequirement
 * sets the status to "Amendments required"). This file is the way back: the
 * submitter changes the answers and resubmits the same brief, without raising
 * a new one.
 *
 * What is kept: every earlier decision and comment. Sign-offs that have to be
 * asked again, or that no longer apply, are closed (superseded), never deleted,
 * and the answers the brief had before are saved as a revision.
 *
 * What is asked again: sign-offs that were returned, sign-offs the amended
 * answers affect (for example a new deadline re-asks the short-deadline
 * sign-off), and any new sign-off the amended answers now raise. Sign-offs
 * that were already approved and are not affected stay approved.
 */

import { and, eq, isNull } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as schema from "../db/schema.js";
import { computeOutcome, type DecisionInputs } from "../engine/decision.js";
import type { RuleSetPayload } from "../engine/scoring.js";
import { issueUniqueApprovalCode } from "./issue-approval-code.js";
import { listBriefOwnerRecipients } from "./notifications/recipients.js";
import {
  daysBetween,
  getCurrentPublishedRuleSet,
  raisePendingRequirement,
  resolveNiche,
  validateInput,
  ValidationError,
  type BriefSubmissionInput,
} from "./create-brief.js";
import { RETURNED_REQUIREMENT_STATES, SATISFIED_REQUIREMENT_STATES } from "./satisfied-states.js";

type Db = PostgresJsDatabase<typeof schema>;
type RequirementType = (typeof schema.requirementTypeEnum.enumValues)[number];

export class AmendmentNotAllowedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AmendmentNotAllowedError";
  }
}

export interface AmendBriefInput
  extends Omit<BriefSubmissionInput, "submittedBy" | "onBehalfOf" | "preApprovals"> {
  briefId: string;
  /** Who is resubmitting. Must be the brief's submitter or its Account Manager of record. */
  amendedBy: string;
}

export interface AmendBriefResult {
  briefId: string;
  decisionId: string;
  revision: number;
  commercialDecision: "auto_approved" | "pending" | "declined";
  finalStatus: "pending" | "approved" | "declined";
  score: number;
  approvalCode: string | null;
  /** Sign-offs now waiting for a manager. */
  outstandingCount: number;
  /** Sign-offs that were approved before and stay approved. */
  carriedCount: number;
  nicheWarning?: "no_current_assessment" | null;
}

/** Which answers a sign-off depends on. If any of them changed, the sign-off is asked again. */
const DEPENDS_ON: Partial<Record<RequirementType, (keyof typeof schema.briefs.$inferSelect)[]>> = {
  short_deadline: ["deadline"],
  creative_creation: ["creativeApproach", "tier"],
  creative_starting_point: ["creativeApproach", "tier"],
  tier_auto_approval: ["tier"],
  strategic_priority_deferral: ["strategicPriority"],
  niche_growth_partner: ["nicheBrandId", "nicheAssessmentId", "nicheRoute"],
  niche_development_route: ["nicheBrandId", "nicheAssessmentId", "nicheRoute"],
  niche_charging_model: ["nicheBrandId", "nicheAssessmentId", "nicheRoute"],
};

function sameValue(a: unknown, b: unknown): boolean {
  return String(a ?? "") === String(b ?? "");
}

/** Fields whose answer differs between the brief as it was and as it is now. */
export function changedFields(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): string[] {
  return Object.keys(after).filter((k) => !sameValue(before[k], after[k]));
}

export async function resubmitBrief(
  db: Db,
  input: AmendBriefInput,
  now: Date = new Date(),
): Promise<AmendBriefResult> {
  const ruleSetRow = await getCurrentPublishedRuleSet(db);
  const ruleSet = ruleSetRow.payload as RuleSetPayload;

  return db.transaction(async (tx) => {
    const [decisionRow] = await tx
      .select()
      .from(schema.decisions)
      .where(eq(schema.decisions.briefId, input.briefId))
      .for("update");
    const [brief] = await tx
      .select()
      .from(schema.briefs)
      .where(eq(schema.briefs.id, input.briefId));
    if (!brief || !decisionRow) throw new ValidationError("Brief not found");

    if (brief.submittedBy !== input.amendedBy && brief.onBehalfOf !== input.amendedBy) {
      throw new AmendmentNotAllowedError(
        "Only the person who submitted this brief, or its Account Manager, can amend it",
      );
    }
    if (decisionRow.finalStatus !== "amendments_required") {
      throw new ValidationError(
        "This brief is not waiting for amendments, so it cannot be resubmitted",
      );
    }

    // Same checks as a new brief: the deadline must be ahead, rationales present.
    validateInput(
      {
        ...input,
        submittedBy: brief.submittedBy,
        onBehalfOf: brief.onBehalfOf,
      },
      now,
    );

    const niche = await resolveNiche(
      tx,
      { ...input, submittedBy: brief.submittedBy, onBehalfOf: brief.onBehalfOf },
      ruleSet,
      now,
    );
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
      daysUntilDeadline: daysBetween(now, input.deadline),
    };
    const { stageA, requirements: required } = computeOutcome(decisionInputs, ruleSet);

    const round = decisionRow.revision + 1;

    // The sign-offs as they stand: what to keep, what to ask again.
    const existing = await tx
      .select()
      .from(schema.approvalRequirements)
      .where(
        and(
          eq(schema.approvalRequirements.decisionId, decisionRow.id),
          isNull(schema.approvalRequirements.supersededAt),
        ),
      );
    const returnedBecause = existing
      .filter((r) => RETURNED_REQUIREMENT_STATES.has(r.state))
      .map((r) => ({
        requirementType: r.requirementType,
        roleKey: r.requiredRoleKey,
        state: r.state,
        comment: r.comment,
        decidedBy: r.decidedBy,
        decidedAt: r.decidedAt,
      }));

    // Save what the brief looked like before this amendment.
    await tx.insert(schema.briefRevisions).values({
      briefId: brief.id,
      revision: decisionRow.revision,
      inputs: JSON.parse(JSON.stringify(brief)),
      decisionSnapshot: {
        score: decisionRow.computedScore,
        scoreBreakdown: decisionRow.scoreBreakdown,
        commercialDecision: decisionRow.commercialDecision,
        finalStatus: decisionRow.finalStatus,
        ruleSetId: decisionRow.ruleSetId,
        nicheSnapshot: decisionRow.nicheSnapshot,
      },
      returnedBecause,
      amendedBy: input.amendedBy,
    });

    const newInputs = {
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
    };
    const changed = changedFields(brief as unknown as Record<string, unknown>, newInputs);
    await tx.update(schema.briefs).set(newInputs).where(eq(schema.briefs.id, brief.id));

    const supersede = async (id: string, reason: string, type: string, role: string) => {
      await tx
        .update(schema.approvalRequirements)
        .set({ supersededAt: now, supersededReason: reason })
        .where(eq(schema.approvalRequirements.id, id));
      await tx.insert(schema.auditEvents).values({
        actorId: input.amendedBy,
        action: "requirement.superseded",
        entityType: "approval_requirement",
        entityId: id,
        before: null,
        after: { reason, requirementType: type, requiredRoleKey: role, round },
        requestCorrelationId: crypto.randomUUID(),
      });
    };

    const requiredByType = new Map(required.map((r) => [r.requirementType, r]));
    const kept = new Set<string>();
    let carriedCount = 0;
    for (const row of existing) {
      const need = requiredByType.get(row.requirementType);
      if (!need) {
        await supersede(
          row.id,
          stageA.commercialDecision === "declined"
            ? "Brief declined on score after amendment"
            : "No longer required after amendment",
          row.requirementType,
          row.requiredRoleKey,
        );
        continue;
      }
      const affected = (DEPENDS_ON[row.requirementType] ?? []).some((f) =>
        changed.includes(f as string),
      );
      const returned = RETURNED_REQUIREMENT_STATES.has(row.state);
      if (need.role !== row.requiredRoleKey || returned || affected) {
        await supersede(
          row.id,
          returned
            ? "Returned for amendment; asked again"
            : need.role !== row.requiredRoleKey
              ? "Routed to a different role after amendment"
              : "Amended answers affect this sign-off; asked again",
          row.requirementType,
          row.requiredRoleKey,
        );
        continue;
      }
      // Unaffected: an approval stays approved, an unanswered one stays waiting.
      kept.add(row.requirementType);
      if (SATISFIED_REQUIREMENT_STATES.has(row.state)) carriedCount += 1;
    }

    // Sign-offs to ask afresh, with one email per person.
    const approvalRequests = new Map<string, string[]>();
    for (const need of required) {
      if (kept.has(need.requirementType)) continue;
      const raised = await raisePendingRequirement(tx, {
        briefId: brief.id,
        decisionId: decisionRow.id,
        requirementType: need.requirementType,
        role: need.role,
        submittedBy: brief.submittedBy,
        onBehalfOf: brief.onBehalfOf,
        actorId: input.amendedBy,
        round,
        now,
      });
      for (const userId of raised.recipients) {
        const types = approvalRequests.get(userId) ?? [];
        types.push(need.requirementType);
        approvalRequests.set(userId, types);
      }
    }
    // Sign-offs that stayed in place but had not been answered yet are live again.
    for (const row of existing) {
      if (!kept.has(row.requirementType) || SATISFIED_REQUIREMENT_STATES.has(row.state)) continue;
      const { listApprovalRecipients } = await import("./notifications/recipients.js");
      const recipients = await listApprovalRecipients(tx, row.requiredRoleKey, now, [
        brief.submittedBy,
        brief.onBehalfOf,
      ]);
      for (const userId of recipients) {
        const types = approvalRequests.get(userId) ?? [];
        types.push(row.requirementType);
        approvalRequests.set(userId, types);
      }
    }
    for (const [recipientId, requirementTypes] of approvalRequests) {
      await tx.insert(schema.notifications).values({
        recipientId,
        channel: "email",
        template: "approval_requested",
        payload: {
          briefId: brief.id,
          customerReference: input.customerReference,
          requirementTypes,
          deadline: newInputs.deadline,
          resubmitted: true,
        },
        deliveryStatus: "queued",
      });
    }

    // Final status again, from the sign-offs that are live now.
    const live = await tx
      .select({ state: schema.approvalRequirements.state })
      .from(schema.approvalRequirements)
      .where(
        and(
          eq(schema.approvalRequirements.decisionId, decisionRow.id),
          isNull(schema.approvalRequirements.supersededAt),
        ),
      );
    const outstanding = live.filter((r) => !SATISFIED_REQUIREMENT_STATES.has(r.state));
    const finalStatus: "pending" | "approved" | "declined" =
      stageA.commercialDecision === "declined"
        ? "declined"
        : outstanding.length === 0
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
      .set({
        ruleSetId: ruleSetRow.id,
        computedScore: String(stageA.score),
        scoreBreakdown: stageA.scoreBreakdown,
        commercialDecision: stageA.commercialDecision,
        finalStatus,
        approvalCode,
        codeIssuedAt,
        nicheSnapshot: niche.snapshot,
        revision: round,
        amendmentsRequestedAt: null,
      })
      .where(eq(schema.decisions.id, decisionRow.id));

    await tx.insert(schema.auditEvents).values({
      actorId: input.amendedBy,
      action: "brief.amended",
      entityType: "brief",
      entityId: brief.id,
      before: { finalStatus: "amendments_required", revision: decisionRow.revision },
      after: {
        finalStatus,
        revision: round,
        changedFields: changed,
        commercialDecision: stageA.commercialDecision,
        score: stageA.score,
        outstanding: outstanding.length,
        carried: carriedCount,
        approvalCode,
      },
      requestCorrelationId: crypto.randomUUID(),
    });

    // The submitter sees the result on screen; the Account Manager of record is
    // told if it came out approved straight away.
    if (finalStatus === "approved") {
      const recipients = await listBriefOwnerRecipients(tx, {
        submittedBy: brief.submittedBy,
        onBehalfOf: brief.onBehalfOf,
      });
      for (const recipientId of recipients) {
        if (recipientId === input.amendedBy) continue;
        await tx.insert(schema.notifications).values({
          recipientId,
          channel: "email",
          template: "brief_approved",
          payload: {
            briefId: brief.id,
            customerReference: input.customerReference,
            approvalCode,
          },
          deliveryStatus: "queued",
        });
      }
    }

    return {
      briefId: brief.id,
      decisionId: decisionRow.id,
      revision: round,
      commercialDecision: stageA.commercialDecision,
      finalStatus,
      score: stageA.score,
      approvalCode,
      outstandingCount: outstanding.length,
      carriedCount,
      nicheWarning: niche.warning,
    };
  });
}
