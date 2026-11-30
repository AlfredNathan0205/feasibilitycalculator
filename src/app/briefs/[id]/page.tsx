import { notFound, redirect } from "next/navigation";
import { auth } from "../../../auth.js";
import { briefScopeFor, getBriefDetail } from "../../../services/brief-queries.js";
import { AppShell } from "../../components/app-shell.js";
import { StatusPill } from "../../components/status-pill.js";
import {
  COMMERCIAL_LABELS,
  REQUIREMENT_LABELS,
  REQUIREMENT_STATE_LABELS,
} from "../../components/labels.js";
import { getDb } from "../../../lib/db.js";
import { hasAccessRole } from "../../../auth/authz.js";
import { reverseVeto } from "../../../services/veto.js";
import { ValidationError } from "../../../services/decide-requirement.js";
import * as schema from "../../../db/schema.js";
import { eq } from "drizzle-orm";
import { NICHE_ROUTE_LABELS } from "../../components/labels.js";
import { NichePill } from "../../components/niche-pill.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function fmtDateTime(d: Date | string | null) {
  return d ? new Date(d).toLocaleString("en-GB") : "—";
}

function yesNo(v: boolean) {
  return v ? "Yes" : "No";
}

export default async function BriefDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const session = await auth();
  if (!session) {
    return (
      <AppShell session={null}>
        <div className="container">
          <p style={{ marginTop: "3rem" }}>
            <a href="/">Sign in</a> first.
          </p>
        </div>
      </AppShell>
    );
  }

  const { id } = await params;
  const { error } = await searchParams;
  if (!UUID_RE.test(id)) notFound();

  const detail = await getBriefDetail(getDb(), briefScopeFor(session), id);
  if (!detail) notFound();

  const { brief, decision } = detail;
  const breakdown = (decision.scoreBreakdown ?? {}) as Record<string, number>;
  const isAdmin = hasAccessRole(session, "admin");
  const currentRequirements = detail.requirements.filter((r) => !r.supersededAt);
  const earlierRequirements = detail.requirements.filter((r) => r.supersededAt);
  const canAmend =
    decision.finalStatus === "amendments_required" &&
    (brief.submittedBy === session.userId || brief.onBehalfOf === session.userId);
  const niche = decision.nicheSnapshot as {
    assessmentId: string;
    reference: string;
    frameworkVersion: number;
    score: number;
    band: string;
    route: string;
    validUntil: string;
    scoringBypassed?: boolean;
  } | null;
  const [nicheBrand] = brief.nicheBrandId
    ? await getDb()
        .select({ name: schema.nicheBrands.name })
        .from(schema.nicheBrands)
        .where(eq(schema.nicheBrands.id, brief.nicheBrandId))
    : [];

  async function reverseVetoAction(formData: FormData) {
    "use server";
    const s = await auth();
    if (!s || !hasAccessRole(s, "admin")) return;
    try {
      await reverseVeto(getDb(), {
        briefId: id,
        reversedBy: s.userId,
        reason: String(formData.get("reason") ?? ""),
      });
    } catch (e) {
      if (e instanceof ValidationError)
        redirect(`/briefs/${id}?error=${encodeURIComponent(e.message)}`);
      throw e;
    }
    redirect(`/briefs/${id}`);
  }

  return (
    <AppShell session={session}>
      <div className="container-wide">
        <div className="eyebrow">
          <a href="/briefs">BRIEFS</a> / DETAIL
        </div>
        <div className="page-header">
          <div>
            <h1 style={{ marginBottom: "0.2em" }}>{brief.customerReference}</h1>
            <p className="helptext" style={{ margin: 0 }}>
              Submitted {fmtDateTime(brief.submittedAt)} by {detail.submitterName ?? "—"}
              {detail.onBehalfOfName ? ` on behalf of ${detail.onBehalfOfName}` : ""}
            </p>
          </div>
          <StatusPill status={decision.finalStatus} />
        </div>

        {error && (
          <div
            className="card"
            role="alert"
            style={{ marginBottom: "1rem", borderColor: "#c0392b" }}
          >
            {error}
          </div>
        )}
        {decision.vetoedAt && (
          <div
            className="card"
            role="alert"
            style={{ marginBottom: "1rem", borderColor: "#c0392b" }}
          >
            <strong>Vetoed by the General Manager</strong>
            {detail.vetoedByName ? ` (${detail.vetoedByName})` : ""} on{" "}
            {fmtDateTime(decision.vetoedAt)}. Reason: &ldquo;{decision.vetoReason}&rdquo;
            {isAdmin && (
              <form
                action={reverseVetoAction}
                style={{
                  marginTop: "0.75rem",
                  display: "flex",
                  gap: "0.5rem",
                  flexWrap: "wrap",
                }}
              >
                <input
                  name="reason"
                  placeholder="Reason for reversing (required)"
                  required
                  style={{ minWidth: "20rem" }}
                />
                <button type="submit" className="btn">
                  Reverse veto
                </button>
              </form>
            )}
          </div>
        )}

        {decision.finalStatus === "amendments_required" && (
          <div
            className="card"
            role="status"
            style={{ marginBottom: "1rem", borderColor: "var(--cpl-purple-border)" }}
          >
            <strong>Amendments required.</strong> A manager has returned this brief. Change what
            they asked for and resubmit it; you do not need to raise a new request.
            <ul style={{ margin: "0.6rem 0" }}>
              {currentRequirements
                .filter((r) => r.state === "rejected" || r.state === "amendments_requested")
                .map((r) => (
                  <li key={r.id}>
                    <strong>{r.decidedByName ?? "A manager"}</strong> (
                    {REQUIREMENT_LABELS[r.requirementType] ?? r.requirementType}){" "}
                    {r.state === "rejected" ? "rejected" : "asked for amendments"}:{" "}
                    &ldquo;{r.comment}&rdquo;
                  </li>
                ))}
            </ul>
            {canAmend ? (
              <a href={`/briefs/${id}/amend`} className="btn btn-primary">
                Amend and resubmit
              </a>
            ) : (
              <span className="helptext">
                Only {detail.submitterName ?? "the submitter"}
                {detail.onBehalfOfName ? ` or ${detail.onBehalfOfName}` : ""} can amend this
                brief.
              </span>
            )}
          </div>
        )}

        <div className="kpi-strip">
          <div className="kpi-card">
            <div className="kpi-label">Score</div>
            <div className="kpi-value">{Number(decision.computedScore).toFixed(1)}</div>
            <div className="kpi-caption">Rule set v{detail.ruleSetVersion ?? "?"}</div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">Commercial decision</div>
            <div className="kpi-value" style={{ fontSize: "1.1rem" }}>
              {COMMERCIAL_LABELS[decision.commercialDecision] ??
                decision.commercialDecision}
            </div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">Approval Code</div>
            <div className="kpi-value" style={{ fontSize: "1.1rem" }}>
              {decision.approvalCode ?? "Not issued"}
            </div>
            <div className="kpi-caption">
              {decision.codeIssuedAt
                ? `Issued ${fmtDateTime(decision.codeIssuedAt)}`
                : "Issued once every requirement clears"}
            </div>
          </div>
        </div>

        <div className="panel-grid">
          <div className="card">
            <h2>Brief inputs</h2>
            <dl className="detail-list">
              <dt>Tier</dt>
              <dd>{brief.tier}</dd>
              <dt>Value potential</dt>
              <dd>£{Number(brief.valuePotentialGbp).toLocaleString("en-GB")}</dd>
              <dt>New / rework</dt>
              <dd>{brief.newRework}</dd>
              <dt>Brief type</dt>
              <dd>{brief.briefType}</dd>
              <dt>Customer approval</dt>
              <dd>{brief.customerApproval}</dd>
              <dt>Creative approach</dt>
              <dd>{brief.creativeApproach}</dd>
              <dt>Deadline</dt>
              <dd>{new Date(brief.deadline).toLocaleDateString("en-GB")}</dd>
              {brief.nicheBrandId ? (
                <>
                  <dt>Niche brand</dt>
                  <dd>
                    {nicheBrand?.name ?? "Unknown brand"}
                    {niche ? (
                      <div style={{ marginTop: "0.3em" }}>
                        <NichePill band={niche.band} /> score {niche.score}, assessment{" "}
                        <a href={`/niche/assessments/${niche.assessmentId}`}>
                          {niche.reference}
                        </a>{" "}
                        (framework v{niche.frameworkVersion}, valid until{" "}
                        {new Date(niche.validUntil).toLocaleDateString("en-GB")}).{" "}
                        {niche.scoringBypassed ? (
                          "Scoring and sign-offs skipped: the brand is already approved under the Niche Brand Protocol."
                        ) : (
                          <>
                            Route: {NICHE_ROUTE_LABELS[niche.route] ?? niche.route}
                            {brief.nicheRouteRationale ? ` — ${brief.nicheRouteRationale}` : ""}
                          </>
                        )}
                      </div>
                    ) : (
                      <div className="helptext">
                        No current approved assessment at submission; scored as a standard
                        brief.
                      </div>
                    )}
                  </dd>
                </>
              ) : brief.fineFragranceManualFlag ? (
                <>
                  <dt>Fine Fragrance path</dt>
                  <dd>
                    Manual fine fragrance path (not a niche brand)
                    {brief.nicheFfRationale ? ` — ${brief.nicheFfRationale}` : ""}
                  </dd>
                </>
              ) : (
                <>
                  <dt>Niche / FF pre-approved</dt>
                  <dd>
                    {yesNo(brief.nicheFfPreApproved)}
                    {brief.nicheFfRationale ? ` — ${brief.nicheFfRationale}` : ""}
                  </dd>
                </>
              )}
              <dt>Strategic priority</dt>
              <dd>
                {yesNo(brief.strategicPriority)}
                {brief.strategicPriorityRationale
                  ? ` — ${brief.strategicPriorityRationale}`
                  : ""}
              </dd>
              <dt>Resources</dt>
              <dd>
                Marketing {yesNo(brief.marketingFlag)} · PPD {yesNo(brief.ppdFlag)} · GCMS{" "}
                {yesNo(brief.gcmsFlag)}
              </dd>
              {brief.pvReference && (
                <>
                  <dt>PV reference</dt>
                  <dd>{brief.pvReference}</dd>
                </>
              )}
            </dl>
          </div>

          <div className="card">
            <h2>Score breakdown</h2>
            {Object.keys(breakdown).length === 0 ? (
              <p className="helptext" style={{ margin: 0 }}>
                No breakdown recorded.
              </p>
            ) : (
              <table className="data-table">
                <tbody>
                  {Object.entries(breakdown).map(([k, v]) => (
                    <tr key={k}>
                      <td>
                        {k
                          .replace(/([A-Z])/g, " $1")
                          .replace(/^./, (c) => c.toUpperCase())}
                      </td>
                      <td className="num">{Number(v).toFixed(1)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>

        <div className="card" style={{ marginTop: "1.25rem" }}>
          <h2>Approval requirements</h2>
          {currentRequirements.length === 0 ? (
            <p className="helptext" style={{ margin: 0 }}>
              {decision.commercialDecision === "declined"
                ? "Declined on score: no sign-offs were requested."
                : "No additional approvals were required."}
            </p>
          ) : (
            <table className="data-table">
              <thead>
                <tr>
                  <th>Requirement</th>
                  <th>Role</th>
                  <th>State</th>
                  <th>Decided by</th>
                  <th>When</th>
                  <th>Comment</th>
                </tr>
              </thead>
              <tbody>
                {currentRequirements.map((r) => (
                  <tr key={r.id}>
                    <td>{REQUIREMENT_LABELS[r.requirementType] ?? r.requirementType}</td>
                    <td>{r.requiredRoleKey.replace(/_/g, " ")}</td>
                    <td>{REQUIREMENT_STATE_LABELS[r.state] ?? r.state}</td>
                    <td>
                      {r.state === "pre_approved"
                        ? (r.preApprovalNominatedManagerName ?? "—")
                        : (r.decidedByName ?? "—")}
                    </td>
                    <td>{fmtDateTime(r.decidedAt)}</td>
                    <td>{r.comment ?? r.preApprovalSubmitterComment ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        {(earlierRequirements.length > 0 || detail.revisions.length > 0) && (
          <div className="card" style={{ marginTop: "1.25rem" }}>
            <h2>Earlier rounds</h2>
            <p className="helptext">
              Decisions and comments from before this brief was amended are kept here.
            </p>
            {earlierRequirements.length > 0 && (
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Requirement</th>
                    <th>Role</th>
                    <th>State</th>
                    <th>Decided by</th>
                    <th>When</th>
                    <th>Comment</th>
                    <th>Closed because</th>
                  </tr>
                </thead>
                <tbody>
                  {earlierRequirements.map((r) => (
                    <tr key={r.id}>
                      <td>{REQUIREMENT_LABELS[r.requirementType] ?? r.requirementType}</td>
                      <td>{r.requiredRoleKey.replace(/_/g, " ")}</td>
                      <td>{REQUIREMENT_STATE_LABELS[r.state] ?? r.state}</td>
                      <td>{r.decidedByName ?? "—"}</td>
                      <td>{fmtDateTime(r.decidedAt)}</td>
                      <td>{r.comment ?? "—"}</td>
                      <td>{r.supersededReason ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {detail.revisions.length > 0 && (
              <ul style={{ marginTop: "1rem" }}>
                {detail.revisions.map((rev) => (
                  <li key={rev.revision}>
                    Amended {fmtDateTime(rev.createdAt)} by {rev.amendedByName ?? "—"}
                    {" "}(replaced version {rev.revision + 1})
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {session.accessRoles.some((r) => r === "admin" || r === "auditor") && (
          <div className="card" style={{ marginTop: "1.25rem" }}>
            <h2>Audit trail</h2>
            {detail.auditEvents.length === 0 ? (
              <p className="helptext" style={{ margin: 0 }}>
                No audit events recorded.
              </p>
            ) : (
              <table className="data-table">
                <thead>
                  <tr>
                    <th>When</th>
                    <th>Event</th>
                    <th>Entity</th>
                    <th>Actor</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.auditEvents.map((e) => (
                    <tr key={e.id}>
                      <td>{fmtDateTime(e.occurredAt)}</td>
                      <td
                        style={{ fontFamily: "var(--font-mono)", fontSize: "0.8125rem" }}
                      >
                        {e.action}
                      </td>
                      <td>{e.entityType.replace(/_/g, " ")}</td>
                      <td>{e.actorName ?? "System"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}
      </div>
    </AppShell>
  );
}
