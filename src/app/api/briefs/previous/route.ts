import { NextResponse } from "next/server";
import { auth } from "../../../../auth.js";
import { hasAccessRole } from "../../../../auth/authz.js";
import { getDb } from "../../../../lib/db.js";
import { briefScopeFor } from "../../../../services/brief-queries.js";
import { listPreviousBriefsForCustomer } from "../../../../services/previous-briefs.js";

export const dynamic = "force-dynamic";

/**
 * GET /api/briefs/previous?customer=ALDI — earlier briefs for that customer
 * which the signed-in submitter may already see, for "start from a previous
 * brief" on the new-brief form. Same visibility as the Briefs list.
 */
export async function GET(request: Request) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  if (!hasAccessRole(session, "account_manager") && !hasAccessRole(session, "sales_coordinator")) {
    return NextResponse.json({ error: "Requires the Account Manager or Sales Coordinator role" }, { status: 403 });
  }
  const customer = (new URL(request.url).searchParams.get("customer") ?? "").slice(0, 200);
  const briefs = await listPreviousBriefsForCustomer(getDb(), briefScopeFor(session), customer);
  return NextResponse.json({ briefs });
}
