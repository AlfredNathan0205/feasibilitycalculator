import { describe, expect, it } from "vitest";
import {
  deriveNicheForBrief,
  type CurrentAssessmentFacts,
  type NicheBriefInput,
} from "./niche-brief.js";
import { NICHE_FRAMEWORK_V1 } from "./niche-framework-v1.js";
import type { NicheBand } from "./niche-assessment.js";

const cur = (
  band: NicheBand,
  over: Partial<CurrentAssessmentFacts> = {},
): CurrentAssessmentFacts => ({
  id: "a1",
  reference: "NBA-2026-0042",
  band,
  score: 86,
  validUntil: "2027-11-11",
  frameworkVersion: 1,
  framework: NICHE_FRAMEWORK_V1,
  ...over,
});
const base = (over: Partial<NicheBriefInput> = {}): NicheBriefInput => ({
  nicheBrandSelected: true,
  current: cur("strategic_partner"),
  manualFineFragrance: false,
  allowManualFineFragrance: true,
  clientNicheFfPreApproved: false,
  ...over,
});
const ok = (d: ReturnType<typeof deriveNicheForBrief>) => {
  if (!d.ok) throw new Error(d.error);
  return d;
};

describe("deriveNicheForBrief: the §6.3 derivation table", () => {
  it("niche brand with a current approved assessment: scoring is bypassed", () => {
    const d = ok(deriveNicheForBrief(base()));
    expect(d).toMatchObject({
      nicheBypass: true,
      nicheFfPreApproved: false,
      nicheBand: "strategic_partner",
      nicheRoute: null,
      fineFragranceManualFlag: false,
    });
    expect(d.nicheFfRationale).toBe(
      "Niche Brand Protocol: assessment NBA-2026-0042 approved, score 86/100, Niche Tier 1 Strategic Partner, valid until 2027-11-11",
    );
    expect(d.snapshot).toEqual({
      scoringBypassed: true,
      assessmentId: "a1",
      reference: "NBA-2026-0042",
      frameworkVersion: 1,
      score: 86,
      band: "strategic_partner",
      route: "standard",
      validUntil: "2027-11-11",
    });
  });
  it("any band with a current approved assessment bypasses scoring", () => {
    for (const band of [
      "growth_partner",
      "development_opportunity",
      "charge_or_decline",
    ] as const) {
      const d = ok(deriveNicheForBrief(base({ current: cur(band, { score: 40 }) })));
      expect(d).toMatchObject({ nicheBypass: true, nicheFfPreApproved: false, nicheBand: band });
    }
  });
  it("niche brand, no current approved assessment: standard brief with a warning", () => {
    const d = ok(deriveNicheForBrief(base({ current: null })));
    expect(d).toMatchObject({
      nicheFfPreApproved: false,
      nicheFfRationale: null,
      nicheBand: null,
      nicheRoute: null,
      snapshot: null,
      warning: "no_current_assessment",
    });
  });
  it("not a niche brand, manual fine fragrance path: pre-approved with the submitter's rationale", () => {
    const d = ok(
      deriveNicheForBrief(
        base({
          nicheBrandSelected: false,
          current: null,
          manualFineFragrance: true,
          manualRationale: " Heritage house ",
        }),
      ),
    );
    expect(d).toMatchObject({
      nicheFfPreApproved: true,
      nicheFfRationale: "Heritage house",
      fineFragranceManualFlag: true,
      nicheBand: null,
    });
  });
  it("neither: not pre-approved", () => {
    const d = ok(deriveNicheForBrief(base({ nicheBrandSelected: false, current: null })));
    expect(d).toMatchObject({
      nicheFfPreApproved: false,
      nicheFfRationale: null,
      fineFragranceManualFlag: false,
    });
  });
});

describe("deriveNicheForBrief: routes (§6.4) and tamper checks (§6.8)", () => {
  it("routes sent by the client are ignored once the brand is approved under the protocol", () => {
    const d = ok(
      deriveNicheForBrief(
        base({
          current: cur("development_opportunity", { score: 40 }),
          route: "decline",
          routeRationale: "ignored",
        }),
      ),
    );
    expect(d).toMatchObject({
      nicheBypass: true,
      nicheRoute: null,
      nicheRouteRationale: null,
    });
  });
  it("a route without any current assessment is rejected", () => {
    expect(
      deriveNicheForBrief(base({ current: null, route: "charging_model", routeRationale: "x" })),
    ).toMatchObject({ ok: false });
  });
  it("rejects a client-supplied pre-approval with neither an assessment nor the manual flag", () => {
    expect(
      deriveNicheForBrief(
        base({
          nicheBrandSelected: false,
          current: null,
          clientNicheFfPreApproved: true,
        }),
      ),
    ).toMatchObject({ ok: false });
    expect(deriveNicheForBrief(base({ clientNicheFfPreApproved: true }))).toMatchObject({
      ok: false,
    });
  });
  it("rejects an assessment id that is not the current one, or one sent with no current assessment", () => {
    expect(
      deriveNicheForBrief(base({ clientAssessmentId: "someone-elses" })),
    ).toMatchObject({ ok: false });
    expect(
      deriveNicheForBrief(base({ current: null, clientAssessmentId: "a1" })),
    ).toMatchObject({ ok: false });
    expect(
      ok(deriveNicheForBrief(base({ clientAssessmentId: "a1" }))).snapshot?.assessmentId,
    ).toBe("a1");
  });
  it("manual path needs a rationale and can be switched off by the rule set", () => {
    const m = base({
      nicheBrandSelected: false,
      current: null,
      manualFineFragrance: true,
    });
    expect(deriveNicheForBrief({ ...m, manualRationale: " " })).toMatchObject({
      ok: false,
    });
    expect(
      deriveNicheForBrief({
        ...m,
        manualRationale: "Heritage",
        allowManualFineFragrance: false,
      }),
    ).toMatchObject({ ok: false, error: expect.stringMatching(/switched off/) });
  });
  it("cannot combine a niche brand with the manual path, or set a route without a niche brand", () => {
    expect(
      deriveNicheForBrief(base({ manualFineFragrance: true, manualRationale: "x" })),
    ).toMatchObject({ ok: false });
    expect(
      deriveNicheForBrief(
        base({ nicheBrandSelected: false, current: null, route: "decline" }),
      ),
    ).toMatchObject({ ok: false });
  });
});
