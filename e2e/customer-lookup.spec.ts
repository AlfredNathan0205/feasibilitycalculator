import { test, expect } from "@playwright/test";
import { signInAs } from "./helpers";
test("customer lookup fills tier", async ({ page }) => {
  await signInAs(page, "am@cpl.example");
  await page.goto("/briefs/new");
  await page.locator("#customerReference").fill("kmi");
  await expect(page.getByRole("option", { name: /KMI BRANDS/ })).toBeVisible();
  await page.getByRole("option", { name: /KMI BRANDS/ }).click();
  await expect(page.locator("#customerReference")).toHaveValue("KMI BRANDS");
  await expect(page.locator("#tier")).toHaveValue("B");
  await expect(page.getByText("filled in from the customer list")).toBeVisible();
  await page.locator("#customerReference").fill("Some New Customer");
  await expect(page.locator("#tier")).toHaveValue("B");
});
