import { test, expect, type Page } from "@playwright/test";
import { signInAs, farFutureDeadline, selectTierA } from "./helpers.js";
import {
  brandWithApprovedAssessment,
  connect,
  ensureNicheRoutingPublished,
} from "./niche-fixtures.js";
import type { NicheBand } from "../src/engine/niche-assessment.js";

test.skip(!process.env.DATABASE_URL, "DATABASE_URL is needed for the niche fixtures");

test.beforeAll(async () => {
  const { sql, db } = connect();
  try {
    await ensureNicheRoutingPublished(db);
  } finally {
    await sql.end();
  }
});

async function makeBrand(band: NicheBand, label: string) {
  const { sql, db } = connect();
  try {
    return await brandWithApprovedAssessment(db, band, label);
  } finally {
    await sql.end();
  }
}

/** Fills the brief form with a Creation/Unknown-free, comfortably-scored brief for a niche brand. */
async function fillNicheBrief(page: Page, brandName: string) {
  const ref = `E2E-NICHE-${Date.now()}`;
  await page.goto("/briefs/new");
  await page.waitForLoadState("networkidle");
  await page.locator("#customerReference").fill(ref);
  await selectTierA(page);
  await page.locator("#valuePotentialGbp").fill("50000");
  await page.locator("#newRework").selectOption("New");
  await page.locator("#briefType").selectOption("Exclusive");
  await page.locator("#customerApproval").selectOption("Direct");
  await page.locator("#creativeApproach").selectOption("Library Only");
  await page.locator("#deadline").fill(farFutureDeadline());
  await page
    .getByRole("radiogroup", { name: /niche brand/i })
    .getByLabel("Yes", { exact: true })
    .check();
  await page.locator("#nicheBrandText").fill(brandName);
  await page.getByRole("button", { name: "Next: Approvals" }).click();
  await page.getByRole("button", { name: "Next: Review & submit" }).click();
  await page.getByRole("button", { name: "Submit brief" }).click();
  return ref;
}

test("Strategic Partner brand: brief is pre-approved with no extra sign-off", async ({
  page,
}) => {
  const { name } = await makeBrand("strategic_partner", "Tier1");
  await signInAs(page, "am@cpl.example");
  await fillNicheBrief(page, name);
  await expect(page.getByText(/approval code/i).first()).toBeVisible();
  await expect(page.getByText(/not yet fully clear/i)).toHaveCount(0);
});

for (const [band, label] of [
  ["growth_partner", "Tier2"],
  ["development_opportunity", "Dev"],
  ["charge_or_decline", "Charge"],
] as const) {
  test(`${band} brand: already approved under the protocol, so scoring and sign-offs are skipped`, async ({
    page,
  }) => {
    const { name } = await makeBrand(band, label);
    await signInAs(page, "am@cpl.example");
    const ref = await fillNicheBrief(page, name);
    await expect(page.getByText(/approval code/i).first()).toBeVisible();
    await expect(page.getByText(/not yet fully clear/i)).toHaveCount(0);

    // Nothing is waiting for the Commercial Director or the Development Director.
    for (const who of ["cd@cpl.example", "dd@cpl.example"]) {
      await signInAs(page, who);
      await page.goto("/approvals");
      await expect(page.locator(".card", { hasText: ref })).toHaveCount(0);
    }
  });
}

test("A brand with no current assessment warns and is scored as a standard brief", async ({
  page,
}) => {
  await signInAs(page, "am@cpl.example");
  const brand = `E2E NoAssess ${Date.now()}`;
  await page.goto("/niche/brands/new");
  await page.waitForLoadState("networkidle");
  await page.locator("#name").fill(brand);
  await page.getByRole("button", { name: /create brand/i }).click();
  await expect(page.getByRole("heading", { name: brand })).toBeVisible();
  await page.goto("/briefs/new");
  await page.waitForLoadState("networkidle");
  await page
    .getByRole("radiogroup", { name: /niche brand/i })
    .getByLabel("Yes", { exact: true })
    .check();
  await page.locator("#nicheBrandText").fill(brand);
  await expect(page.getByText(/No current Niche Brand Assessment/i)).toBeVisible();
});
