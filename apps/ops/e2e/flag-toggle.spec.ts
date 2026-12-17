import { expect, test, type Page } from "@playwright/test";
import { signIn } from "./helpers";

/** Reason is a preset select and the ticket a select with a typed tracker reference as the fallback: nothing else is typed by hand. */
async function fillReasonAndTicket(page: Page, preset: string) {
  await page.getByTestId("tg-reason").selectOption(preset);
  await page.getByTestId("tg-ticket").selectOption("OTHER");
  await page.getByLabel(/Tracker reference/).fill("E2E-1");
}

const KEY = "kiorly.reviews"; // non-money-path flag: a single super admin can toggle it

test("super admin toggles a flag OFF with reason + ticket, sees it in audit, and restores it", async ({ page }) => {
  await signIn(page);
  const row = () => page.getByRole("row").filter({ hasText: KEY });
  await expect(row()).toBeVisible();
  await expect(row().getByTestId("flag-state")).toHaveText("ON");

  // OFF with reason + ticket (required)
  await page.getByTestId(`toggle-${KEY}`).click();
  await expect(page.getByTestId("toggle-submit")).toBeDisabled();
  await fillReasonAndTicket(page, "INCIDENT");
  await page.getByTestId("toggle-submit").click();
  await expect(page.getByTestId("toggle-dialog")).toBeHidden();
  await expect(row().getByTestId("flag-state")).toHaveText("OFF");

  // audit trail records it
  await page.getByTestId("tab-audit").click();
  await expect(page.getByRole("row").filter({ hasText: KEY }).first()).toContainText("E2E-1");

  // propagation tab lists the products
  await page.getByTestId("tab-propagation").click();
  await expect(page.getByTestId("prop-status").first()).toBeVisible();

  // restore ON (clear override) so the real stack is left clean
  await page.getByTestId("tab-flags").click();
  await page.getByTestId(`toggle-${KEY}`).click();
  await page.getByLabel("Value").selectOption("ON");
  await fillReasonAndTicket(page, "MAINTENANCE");
  await page.getByTestId("toggle-submit").click();
  await expect(row().getByTestId("flag-state")).toHaveText("ON");
});
