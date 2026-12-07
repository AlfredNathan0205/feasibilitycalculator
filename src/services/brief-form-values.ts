import type { briefs } from "../db/schema.js";

type BriefRow = typeof briefs.$inferSelect;

/** The brief form's field values, as strings, taken from a saved brief. */
export interface BriefFormValues {
  customerReference: string;
  tier: string;
  valuePotentialGbp: string;
  newRework: string;
  briefType: string;
  customerApproval: string;
  nicheBrand: boolean;
  nicheBrandText: string;
  nicheRoute: string;
  nicheRouteRationale: string;
  fineFragranceManual: boolean;
  nicheFfRationale: string;
  strategicPriority: boolean;
  strategicPriorityRationale: string;
  creativeApproach: string;
  marketingFlag: boolean;
  ppdFlag: boolean;
  gcmsFlag: boolean;
  deadline: string;
  pvReference: string;
}

/**
 * Maps a saved brief onto the form. Used to amend a brief (all fields) and to
 * start a new brief from a previous one ("copy"): a copy leaves the deadline
 * and PV reference blank because each round has its own, so a stale value
 * can never be submitted by accident.
 */
export function briefToFormValues(
  brief: BriefRow,
  nicheBrandName: string | null,
  mode: "amend" | "copy",
): BriefFormValues {
  const values: BriefFormValues = {
    customerReference: brief.customerReference,
    tier: brief.tier,
    valuePotentialGbp: String(Number(brief.valuePotentialGbp)),
    newRework: brief.newRework,
    briefType: brief.briefType,
    customerApproval: brief.customerApproval,
    nicheBrand: !!brief.nicheBrandId,
    nicheBrandText: nicheBrandName ?? "",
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
  };
  if (mode === "copy") {
    values.deadline = "";
    values.pvReference = "";
  }
  return values;
}
