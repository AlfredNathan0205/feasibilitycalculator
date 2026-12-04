/**
 * The customer list uses T / A / B / C. Map that onto the live rule set's
 * tiers: an exact match wins; otherwise A and T both map to a merged "A/T"
 * tier if the rule set has one. Returns null when nothing fits (the
 * submitter then picks the tier themselves).
 */
export function resolveListedTier(listed: string | null, tiers: string[]): string | null {
  if (!listed) return null;
  if (tiers.includes(listed)) return listed;
  if ((listed === "A" || listed === "T") && tiers.includes("A/T")) return "A/T";
  return null;
}
