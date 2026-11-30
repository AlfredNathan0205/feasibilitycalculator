/**
 * decideRequirement — the missing half of §5's lifecycle. createBrief
 * handles the immediate-clear case (zero requirements at submission); this
 * handles a brief that started PENDING because a requirement existed, and
 * now that requirement is being approved or rejected.
 *
 * Authorization is NOT checked in here, same convention as createBrief —
 * callers (the API route) must call requireCanDecideRequirement() first,
 * which needs the brief and requirement rows to check against, so the
 * route reads those, authorizes, then calls this to persist.
 *
 * Stage D is recomputed from scratch on every call rather than
 * incrementally patched, so it can never drift out of sync with the
 * requirements table — same principle as createBrief's own Stage D
 * computation.
 */

import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as schema from "../db/schema.js";
import { listBriefOwnerRecipients } from "./notifications/recipients.js";
import { issueUniqueApprovalCode } from "./issue-approval-code.js";
import {
  RETURNED_REQUIREMENT_STATES,
  SATISFIED_REQUIREMENT_STATES,
} from "./satisfied-states.js";
import { verifyRevokeToken } from "../engine/revoke-token.js";

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}

export class NotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotFoundError";
  }
}

export interface DecideRequirementInput {
  requirementId: string;
  decidedBy: string;
  /**
   * approve: clears the sign-off.
   * reject: the manager declines it. The brief goes back to its submitter.
   * request_amendments: the manager will approve once something changes (for
   * example a longer deadline). The brief goes back to its submitter.
   */
  decision: "approve" | "reject" | "request_amendments";
  /** Mandatory when decision is "reject" or "request_amendments" (§9:
   * "Rejection comments are mandatory"). Optional on approve. */
  comment?: string | null;
}

export interface DecideRequirementResult {
  requirementId: string;
  requirementState: "approved" | "rejected" | "amendments_requested";
  briefId: string;
  decisionId: string;
  finalStatus: "pending" | "approved" | "declined" | "amendments_required";
  approvalCode: string | null;
  /** True only when this specific call is what pushed the brief over the
   * line into fully-clear — useful for the caller to decide whether to
   * fire a "your brief is now approved" notification. */
  codeJustIssued: boolean;
}

export async function decideRequirement(
  db: PostgresJsDatabase<typeof schema>,
  input: DecideRequirementInput,
  now: Date = new Date(),
): Promise<DecideRequirementResult> {
  if (input.decision === "reject" && !input.comment?.trim()) {
    throw new ValidationError("A comment is required to reject a requirement");
  }
  if (input.decision === "request_amendments" && !input.comment?.trim()) {
    throw new ValidationError("A comment is required to ask for amendments");
  }

  return db.transaction(async (tx) => {
    const [requirement] = await tx
      .select()
      .from(schema.approvalRequirements)
      .where(eq(schema.approvalRequirements.id, input.requirementId));

    if (!requirement) {
      throw new NotFoundError(`No requirement with id ${input.requirementId}`);
    }
    // A previously-revoked requirement is actionable again, same as
    // plain pending — "revoked" only exists as a distinct state for audit
    // clarity (see satisfied-states.ts), not to block a fresh decision.
    if (requirement.state !== "pending" && requirement.state !== "revoked") {
      throw new ValidationError(
        `Requirement is already "${requirement.state}", not pending`,
      );
    }

    if (requirement.supersededAt) {
      throw new ValidationError("This sign-off was replaced by an amended brief");
    }

    const newState =
      input.decision === "approve"
        ? "approved"
        : input.decision === "reject"
          ? "rejected"
          : "amendments_requested";

    const [vetoCheck] = await tx
      .select({
        vetoedAt: schema.decisions.vetoedAt,
        finalStatus: schema.decisions.finalStatus,
      })
      .from(schema.decisions)
      .where(eq(schema.decisions.id, requirement.decisionId));
    if (vetoCheck?.vetoedAt) {
      throw new ValidationError(
        "This brief was vetoed by the General Manager; an Admin must reverse the veto first",
      );
    }
    // Only a brief that is waiting for sign-offs can be decided. One that was
    // declined on score has none to give, and one sent back to its submitter
    // stays parked until they resubmit it.
    if (vetoCheck && vetoCheck.finalStatus !== "pending") {
      throw new ValidationError(
        vetoCheck.finalStatus === "amendments_required"
          ? "This brief has been returned to its submitter for amendments. It comes back for sign-off once they resubmit it"
          : `This brief is ${vetoCheck.finalStatus}, so it is not waiting for a sign-off`,
      );
    }

    await tx
      .update(schema.approvalRequirements)
      .set({
        state: newState,
        decidedBy: input.decidedBy,
        decidedAt: now,
        comment: input.comment ?? null,
      })
      .where(eq(schema.approvalRequirements.id, input.requirementId));

    const [decision] = await tx
      .select()
      .from(schema.decisions)
      .where(eq(schema.decisions.id, requirement.decisionId));
    if (!decision) {
      throw new Error(
        `Requirement ${input.requirementId} references a missing decision ${requirement.decisionId}`,
      );
    }

    // Sign-offs replaced by an amendment are history, not part of the outcome.
    const allRequirements = await tx
      .select({ state: schema.approvalRequirements.state })
      .from(schema.approvalRequirements)
      .where(
        and(
          eq(schema.approvalRequirements.decisionId, decision.id),
          isNull(schema.approvalRequirements.supersededAt),
        ),
      );

    const allSatisfied = allRequirements.every((r) =>
      SATISFIED_REQUIREMENT_STATES.has(r.state),
    );
    // Any one manager declining or asking for changes sends the whole brief
    // back to its submitter, whatever the others have said.
    const returned = allRequirements.some((r) => RETURNED_REQUIREMENT_STATES.has(r.state));

    const newFinalStatus: "pending" | "approved" | "declined" | "amendments_required" =
      decision.commercialDecision === "declined"
        ? "declined"
        : returned
          ? "amendments_required"
          : allSatisfied
            ? "approved"
            : "pending";

    let approvalCode = decision.approvalCode;
    let codeIssuedAt = decision.codeIssuedAt;
    let codeJustIssued = false;

    if (newFinalStatus === "approved" && !approvalCode) {
      approvalCode = await issueUniqueApprovalCode(tx, now);
      codeIssuedAt = now;
      codeJustIssued = true;
    }

    await tx
      .update(schema.decisions)
      .set({
        finalStatus: newFinalStatus,
        approvalCode,
        codeIssuedAt,
        amendmentsRequestedAt: newFinalStatus === "amendments_required" ? now : null,
      })
      .where(eq(schema.decisions.id, decision.id));

    await tx.insert(schema.auditEvents).values({
      actorId: input.decidedBy,
      action: `requirement.${newState}`,
      entityType: "approval_requirement",
      entityId: requirement.id,
      before: { state: "pending" },
      after: {
        state: newState,
        comment: input.comment ?? null,
        briefFinalStatus: newFinalStatus,
        approvalCodeJustIssued: codeJustIssued,
      },
      requestCorrelationId: crypto.randomUUID(),
    });

    // Tell the submitter (and the Account Manager of record) when a human
    // decision changes what they can do next: the brief is now approved with
    // a code, or it has come back to them for amendments.
    const sentBack = input.decision !== "approve";
    if (codeJustIssued || sentBack) {
      const [briefRow] = await tx
        .select({
          customerReference: schema.briefs.customerReference,
          submittedBy: schema.briefs.submittedBy,
          onBehalfOf: schema.briefs.onBehalfOf,
        })
        .from(schema.briefs)
        .where(eq(schema.briefs.id, requirement.briefId));
      const [decider] = await tx
        .select({ displayName: schema.users.displayName })
        .from(schema.users)
        .where(eq(schema.users.id, input.decidedBy));
      if (briefRow) {
        const recipients = await listBriefOwnerRecipients(tx, briefRow);
        for (const recipientId of recipients) {
          await tx.insert(schema.notifications).values({
            recipientId,
            channel: "email",
            template: codeJustIssued ? "brief_approved" : "amendments_required",
            payload: codeJustIssued
              ? {
                  briefId: requirement.briefId,
                  customerReference: briefRow.customerReference,
                  approvalCode,
                }
              : {
                  briefId: requirement.briefId,
                  customerReference: briefRow.customerReference,
                  requirementType: requirement.requirementType,
                  roleKey: requirement.requiredRoleKey,
                  action: input.decision,
                  decidedByName: decider?.displayName ?? null,
                  comment: input.comment ?? "",
                },
            deliveryStatus: "queued",
          });
        }
      }
    }

    return {
      requirementId: requirement.id,
      requirementState: newState,
      briefId: requirement.briefId,
      decisionId: decision.id,
      finalStatus: newFinalStatus,
      approvalCode,
      codeJustIssued,
    };
  });
}

/**
 * §9: "Bulk-approve for multiple items of the same requirement type in
 * one action." Each requirement still goes through the exact same
 * decideRequirement() logic and gets its own transaction/audit event —
 * this is a convenience loop, not a different code path, so a brief's
 * Stage D computation can never drift between the single-item and
 * bulk-item approval flows.
 *
 * One requirement failing (e.g. someone else decided it a moment ago)
 * does not abort the rest of the batch — each item is independent, and
 * the caller gets a per-item result to report back accurately rather
 * than an all-or-nothing outcome that would silently lose already-
 * succeeded approvals if a later item in the batch failed.
 *
 * Authorization is NOT checked in here, same convention as
 * decideRequirement — the caller must have already run
 * requireCanDecideRequirement() for every id in the list.
 */
export interface BulkDecideResult {
  succeeded: DecideRequirementResult[];
  failed: { requirementId: string; error: string }[];
}

export async function decideRequirementsBulk(
  db: PostgresJsDatabase<typeof schema>,
  input: { requirementIds: string[]; decidedBy: string },
  now: Date = new Date(),
): Promise<BulkDecideResult> {
  const result: BulkDecideResult = { succeeded: [], failed: [] };

  for (const requirementId of input.requirementIds) {
    try {
      const outcome = await decideRequirement(
        db,
        { requirementId, decidedBy: input.decidedBy, decision: "approve" },
        now,
      );
      result.succeeded.push(outcome);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      result.failed.push({ requirementId, error: message });
    }
  }

  return result;
}

/** §5 Stage C revoke path: "If the manager revokes, the requirement
 * returns to pending, the brief loses any issued Approval Code, and the
 * submitter and their line manager are both notified."
 *
 * No session/authz check here by design — the security model for this
 * path is possession of the raw token (like a password-reset link), not
 * being signed in (see engine/revoke-token.ts's docstring). The caller
 * (the revoke page) passes whatever token came in the URL; this function
 * is what actually verifies it.
 */
export interface RevokeRequirementResult {
  requirementId: string;
  briefId: string;
  decisionId: string;
  finalStatus: "pending" | "declined" | "amendments_required";
  /** Always null — revoking strips any issued code unconditionally (§5). */
  approvalCode: null;
}

export async function revokeRequirement(
  db: PostgresJsDatabase<typeof schema>,
  input: { requirementId: string; rawToken: string },
  now: Date = new Date(),
): Promise<RevokeRequirementResult> {
  return db.transaction(async (tx) => {
    const [requirement] = await tx
      .select()
      .from(schema.approvalRequirements)
      .where(eq(schema.approvalRequirements.id, input.requirementId));

    if (!requirement) {
      throw new NotFoundError(`No requirement with id ${input.requirementId}`);
    }
    if (requirement.state !== "pre_approved") {
      throw new ValidationError(
        `Requirement is "${requirement.state}", not pre_approved — nothing to revoke`,
      );
    }
    if (!requirement.revokeTokenHash) {
      throw new ValidationError("This requirement has no active revoke token");
    }
    if (requirement.revokeWindowExpiresAt && now > requirement.revokeWindowExpiresAt) {
      throw new ValidationError("The revoke window has expired");
    }
    if (!verifyRevokeToken(input.rawToken, requirement.revokeTokenHash)) {
      throw new ValidationError("Invalid revoke token");
    }

    // "Returns to pending" functionally (§5) — recorded as the distinct
    // `revoked` state so the audit trail shows this was pre-approved and
    // then revoked, not indistinguishable from never having been declared
    // (see satisfied-states.ts's docstring for the same reasoning).
    // Single-use: revokeTokenHash is cleared so this exact token can never
    // be replayed, even before the window would otherwise expire.
    await tx
      .update(schema.approvalRequirements)
      .set({
        state: "revoked",
        revokeTokenHash: null,
        revokeWindowExpiresAt: null,
      })
      .where(eq(schema.approvalRequirements.id, input.requirementId));

    const [decision] = await tx
      .select()
      .from(schema.decisions)
      .where(eq(schema.decisions.id, requirement.decisionId));
    if (!decision) {
      throw new Error(
        `Requirement ${input.requirementId} references a missing decision ${requirement.decisionId}`,
      );
    }

    // The brief was fully clear only if this was its last unsatisfied
    // requirement being pre-approved — revoking it can only ever move
    // finalStatus from approved back to pending (or leave it pending if
    // something else was already outstanding), never touch "declined".
    const newFinalStatus: "pending" | "declined" | "amendments_required" =
      decision.commercialDecision === "declined" || decision.vetoedAt
        ? "declined"
        : decision.finalStatus === "amendments_required"
          ? "amendments_required"
          : "pending";

    // "the brief loses any issued Approval Code" (§5) — unconditionally,
    // even though in principle a NEW code could be regenerated later once
    // re-approved; the spec is explicit the code is stripped on revoke.
    await tx
      .update(schema.decisions)
      .set({
        finalStatus: newFinalStatus,
        approvalCode: null,
        codeIssuedAt: null,
      })
      .where(eq(schema.decisions.id, decision.id));

    await tx.insert(schema.auditEvents).values({
      actorId: null, // revoker acts via a signed link, not a session — no user id to attribute to
      action: "requirement.revoked",
      entityType: "approval_requirement",
      entityId: requirement.id,
      before: { state: "pre_approved" },
      after: { state: "revoked", briefFinalStatus: newFinalStatus },
      requestCorrelationId: crypto.randomUUID(),
    });

    const [brief] = await tx
      .select({
        submittedBy: schema.briefs.submittedBy,
        customerReference: schema.briefs.customerReference,
      })
      .from(schema.briefs)
      .where(eq(schema.briefs.id, requirement.briefId));
    if (!brief) {
      throw new Error(`Requirement ${requirement.id} references a missing brief`);
    }

    // Both the submitter and their line manager should be notified (§5).
    // The line-manager half is blocked on docs/open-questions.md item 2
    // (no line-manager relationship modeled yet) — queuing only the
    // submitter notification for now rather than guessing a recipient for
    // the other half.
    await tx.insert(schema.notifications).values({
      recipientId: brief.submittedBy,
      channel: "email",
      template: "pre_approval_revoked",
      payload: {
        requirementId: requirement.id,
        briefId: requirement.briefId,
        customerReference: brief.customerReference,
        requirementType: requirement.requirementType,
      },
      deliveryStatus: "queued",
    });

    return {
      requirementId: requirement.id,
      briefId: requirement.briefId,
      decisionId: decision.id,
      finalStatus: newFinalStatus,
      approvalCode: null,
    };
  });
}

/** Requirements currently assigned to any of the given approval-authority
 * roles that are actionable — pending, or revoked (a revoked pre-approval
 * needs a fresh human decision, same as pending; see the state-check note
 * in decideRequirement above). Used by the approver queue (§9). */
export async function listPendingRequirementsForRoles(
  db: PostgresJsDatabase<typeof schema>,
  roleKeys: string[],
) {
  if (roleKeys.length === 0) return [];

  return db
    .select({
      requirementId: schema.approvalRequirements.id,
      requirementTypeKind: schema.approvalRequirements.requirementType,
      requiredRoleKey: schema.approvalRequirements.requiredRoleKey,
      state: schema.approvalRequirements.state,
      createdAt: schema.approvalRequirements.createdAt,
      briefId: schema.briefs.id,
      customerReference: schema.briefs.customerReference,
      tier: schema.briefs.tier,
      valuePotentialGbp: schema.briefs.valuePotentialGbp,
      submittedBy: schema.briefs.submittedBy,
      onBehalfOf: schema.briefs.onBehalfOf,
      score: schema.decisions.computedScore,
      commercialDecision: schema.decisions.commercialDecision,
      decisionId: schema.decisions.id,
      escalatedAt: schema.approvalRequirements.escalatedAt,
      escalationReason: schema.approvalRequirements.escalationReason,
    })
    .from(schema.approvalRequirements)
    .innerJoin(schema.briefs, eq(schema.briefs.id, schema.approvalRequirements.briefId))
    .innerJoin(
      schema.decisions,
      eq(schema.decisions.id, schema.approvalRequirements.decisionId),
    )
    .where(
      and(
        inArray(schema.approvalRequirements.state, ["pending", "revoked"]),
        isNull(schema.approvalRequirements.supersededAt),
        // Only briefs waiting for sign-offs: not declined on score, not sent back.
        eq(schema.decisions.finalStatus, "pending"),
        inArray(schema.approvalRequirements.requiredRoleKey, roleKeys),
        // Escalated requirements belong to Admin, not to the role's holders.
        isNull(schema.approvalRequirements.escalatedAt),
      ),
    );
}

/** Requirements escalated to Admin because every holder of the required role
 * is the submitter or the Account Manager of record. Same shape as
 * listPendingRequirementsForRoles so the approvals queue can show both. */
export async function listEscalatedRequirements(db: PostgresJsDatabase<typeof schema>) {
  return db
    .select({
      requirementId: schema.approvalRequirements.id,
      requirementTypeKind: schema.approvalRequirements.requirementType,
      requiredRoleKey: schema.approvalRequirements.requiredRoleKey,
      state: schema.approvalRequirements.state,
      createdAt: schema.approvalRequirements.createdAt,
      briefId: schema.briefs.id,
      customerReference: schema.briefs.customerReference,
      tier: schema.briefs.tier,
      valuePotentialGbp: schema.briefs.valuePotentialGbp,
      submittedBy: schema.briefs.submittedBy,
      onBehalfOf: schema.briefs.onBehalfOf,
      score: schema.decisions.computedScore,
      commercialDecision: schema.decisions.commercialDecision,
      decisionId: schema.decisions.id,
      escalatedAt: schema.approvalRequirements.escalatedAt,
      escalationReason: schema.approvalRequirements.escalationReason,
    })
    .from(schema.approvalRequirements)
    .innerJoin(schema.briefs, eq(schema.briefs.id, schema.approvalRequirements.briefId))
    .innerJoin(
      schema.decisions,
      eq(schema.decisions.id, schema.approvalRequirements.decisionId),
    )
    .where(
      and(
        inArray(schema.approvalRequirements.state, ["pending", "revoked"]),
        isNull(schema.approvalRequirements.supersededAt),
        eq(schema.decisions.finalStatus, "pending"),
        isNotNull(schema.approvalRequirements.escalatedAt),
      ),
    );
}
