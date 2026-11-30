import { notFound, redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { auth } from "../../../../auth.js";
import { getDb } from "../../../../lib/db.js";
import * as schema from "../../../../db/schema.js";
import { AppShell } from "../../../components/app-shell.js";
import { BriefForm } from "../../new/brief-form.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function AmendBriefPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session) redirect("/");
  const { id } = await params;
  if (!UUID_RE.test(id)) notFound();

  const db = getDb();
  const [brief] = await db.select().from(schema.briefs).where(eq(schema.briefs.id, id));
  if (!brief) notFound();
  const [decision] = await db
    .select()
    .from(schema.decisions)
    .where(eq(schema.decisions.briefId, id));
  const mine = brief.submittedBy === session.userId || brief.onBehalfOf === session.userId;
  if (!mine || !decision || decision.finalStatus !== "amendments_required") {
    redirect(`/briefs/${id}`);
  }

  let nicheBrandText = "";
  if (brief.nicheBrandId) {
    const [nb] = await db
      .select({ name: schema.nicheBrands.name })
      .from(schema.nicheBrands)
      .where(eq(schema.nicheBrands.id, brief.nicheBrandId));
    nicheBrandText = nb?.name ?? "";
  }

  return (
    <AppShell session={session}>
      <div className="container">
        <h1 style={{ marginBottom: "0.4rem" }}>Amend brief</h1>
        <p className="helptext" style={{ marginBottom: "1.5rem" }}>
          {brief.customerReference}. Change what the managers asked for and resubmit. You do not
          need to raise a new request.
        </p>
        <BriefForm
          amend={{
            briefId: id,
            customerReference: brief.customerReference,
            initial: {
              customerReference: brief.customerReference,
              tier: brief.tier,
              valuePotentialGbp: String(Number(brief.valuePotentialGbp)),
              newRework: brief.newRework,
              briefType: brief.briefType,
              customerApproval: brief.customerApproval,
              nicheBrand: !!brief.nicheBrandId,
              nicheBrandText,
              nicheRoute: brief.nicheRoute ?? "",
              nicheRouteRationale: brief.nicheRouteRationale ?? "",
              fineFragranceManual: brief.fineFragranceManualFlag,
              nicheFfRationale: brief.nicheFfRationale ?? "",
              strategicPriority: brief.strategicPriority,
              strategicPriorityRationale: brief.strategicPriorityRationale ?? "",
              creativeApproach: brief.creativeApproach,
              marketingFlag: brief.marketingFlag,
              ppdFlag: brief.ppdFlag,
              gcmsFlag: brief.gcmsFlag,
              deadline: new Date(brief.deadline).toISOString().slice(0, 10),
              pvReference: brief.pvReference ?? "",
            },
          }}
        />
      </div>
    </AppShell>
  );
}
