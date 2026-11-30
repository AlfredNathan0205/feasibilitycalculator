import { NextResponse } from "next/server";
import { auth } from "../../../../../auth.js";
import { hasAccessRole } from "../../../../../auth/authz.js";
import { ValidationError } from "../../../../../services/create-brief.js";
import {
  resubmitBrief,
  AmendmentNotAllowedError,
} from "../../../../../services/amend-brief.js";
import { getDb } from "../../../../../lib/db.js";
import { NICHE_ROUTES, type NicheRoute } from "../../../../../engine/niche-assessment.js";

/**
 * POST /api/briefs/:id/resubmit — the submitter amends a brief that a manager
 * returned ("Amendments required") and sends the same brief back for approval.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  if (!hasAccessRole(session, "account_manager") && !hasAccessRole(session, "sales_coordinator")) {
    return NextResponse.json(
      { error: "Requires the Account Manager or Sales Coordinator role" },
      { status: 403 },
    );
  }
  const { id } = await params;

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  for (const field of [
    "customerReference",
    "tier",
    "newRework",
    "briefType",
    "customerApproval",
    "creativeApproach",
    "deadline",
  ] as const) {
    if (typeof body[field] !== "string" || body[field] === "") {
      return NextResponse.json({ error: `Missing or invalid field: ${field}` }, { status: 400 });
    }
  }
  if (typeof body.valuePotentialGbp !== "number") {
    return NextResponse.json({ error: "valuePotentialGbp must be a number" }, { status: 400 });
  }
  if (body.nicheRoute && !NICHE_ROUTES.includes(body.nicheRoute as NicheRoute)) {
    return NextResponse.json({ error: "Unknown niche route" }, { status: 400 });
  }
  const deadline = new Date(body.deadline as string);
  if (Number.isNaN(deadline.getTime())) {
    return NextResponse.json({ error: "deadline must be a valid date" }, { status: 400 });
  }

  try {
    const result = await resubmitBrief(getDb(), {
      briefId: id,
      amendedBy: session.userId,
      customerReference: body.customerReference as string,
      tier: body.tier as string,
      valuePotentialGbp: body.valuePotentialGbp as number,
      newRework: body.newRework as string,
      briefType: body.briefType as string,
      customerApproval: body.customerApproval as string,
      nicheFfPreApproved: Boolean(body.nicheFfPreApproved),
      nicheFfRationale: (body.nicheFfRationale as string) ?? null,
      nicheBrandId: (body.nicheBrandId as string) || null,
      nicheAssessmentId: (body.nicheAssessmentId as string) || null,
      nicheRoute: (body.nicheRoute as NicheRoute) || null,
      nicheRouteRationale: (body.nicheRouteRationale as string) ?? null,
      fineFragranceManualFlag: Boolean(body.fineFragranceManualFlag),
      strategicPriority: Boolean(body.strategicPriority),
      strategicPriorityRationale: (body.strategicPriorityRationale as string) ?? null,
      creativeApproach: body.creativeApproach as string,
      marketingFlag: Boolean(body.marketingFlag),
      ppdFlag: Boolean(body.ppdFlag),
      gcmsFlag: Boolean(body.gcmsFlag),
      deadline,
      pvReference: (body.pvReference as string) ?? null,
    });
    return NextResponse.json({ ...result, requirementCount: result.outstandingCount });
  } catch (err) {
    if (err instanceof AmendmentNotAllowedError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof ValidationError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    console.error(err);
    return NextResponse.json({ error: "Internal error resubmitting brief" }, { status: 500 });
  }
}
