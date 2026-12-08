import { NextResponse } from "next/server";
import { auth } from "../../../auth.js";
import { hasAccessRole } from "../../../auth/authz.js";
import { getDb } from "../../../lib/db.js";
import { searchCustomers } from "../../../services/customer-search.js";

export const dynamic = "force-dynamic";

/** Customer lookup for the brief form: GET /api/customers?q=ald */
export async function GET(request: Request) {
  const session = await auth();
  if (!session) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }
  if (
    !hasAccessRole(session, "account_manager") &&
    !hasAccessRole(session, "sales_coordinator")
  ) {
    return NextResponse.json(
      { error: "Requires the Account Manager or Sales Coordinator role" },
      { status: 403 },
    );
  }
  const q = new URL(request.url).searchParams.get("q") ?? "";
  const customers = await searchCustomers(getDb(), q.slice(0, 100));
  return NextResponse.json({ customers });
}
