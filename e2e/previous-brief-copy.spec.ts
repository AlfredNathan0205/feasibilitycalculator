import { test, expect } from "@playwright/test";
import { signInAs, farFutureDeadline } from "./helpers";

test("start a new brief from a previous one for the same customer", async ({ page }) => {
  await signInAs(page, "am@cpl.example");
  const customer = "KMI BRANDS";
  const made = await page.request.post("/api/briefs", {
    data: {
      customerReference: customer,
      tier: "B",
      valuePotentialGbp: 123456,
      newRework: "Rework (Of Selling)",
      briefType: "Exclusive",
      customerApproval: "Direct",
      nicheFfPreApproved: false,
      strategicPriority: false,
      creativeApproach: "Library Only",
      marketingFlag: true,
      ppdFlag: false,
      gcmsFlag: false,
      deadline: farFutureDeadline(),
      pvReference: "PV-OLD-1",
    },
  });
  expect(made.ok()).toBeTruthy();

  await page.goto("/briefs/new");
  await expect(page.locator("#previousBrief")).toHaveCount(0);
  await page.locator("#customerReference").fill(customer);
  await expect(page.locator("#previousBrief")).toBeVisible();
  await page.locator("#previousBrief").selectOption({ index: 1 });

  await expect(page.locator("#valuePotentialGbp")).toHaveValue("123456");
  await expect(page.locator("#tier")).toHaveValue("B");
  await expect(page.locator("#newRework")).toHaveValue("Rework (Of Selling)");
  // Each round has its own deadline and PV reference: never copied.
  await expect(page.locator("#deadline")).toHaveValue("");
  await expect(page.locator("#pvReference")).toHaveValue("");

  // Editing after copying is allowed, and choosing "Do not copy" leaves the form alone.
  await page.locator("#valuePotentialGbp").fill("200000");
  await expect(page.locator("#valuePotentialGbp")).toHaveValue("200000");

  // A customer with no earlier brief shows no selector.
  await page.locator("#customerReference").fill("Brand New Customer Ltd");
  await expect(page.locator("#previousBrief")).toHaveCount(0);
});
