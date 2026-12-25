import { randomUUID } from "node:crypto";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { signUpNewOrg } from "./helpers";
import { api, contact } from "./quote-seed";

/** Key by key, as a person types: `fill` sets the whole value at once and hides what happens in between. */
async function retype(field: Locator, keys: string) {
  await field.click();
  await field.press("ControlOrMeta+a");
  await field.pressSequentially(keys, { delay: 20 });
}

/** Picks a day of next month in the open calendar and returns it as the API should have it. */
async function pickNextMonth(page: Page, trigger: Locator, day: number): Promise<string> {
  await trigger.click();
  await page.getByRole("button", { name: "Next month" }).click();
  await page.getByRole("gridcell").getByText(String(day), { exact: true }).or(page.getByRole("gridcell", { name: new RegExp(`\\b${day}, `) })).first().click();
  return page.evaluate((d) => {
    const now = new Date();
    const picked = new Date(now.getFullYear(), now.getMonth() + 1, d);
    return `${picked.getFullYear()}-${String(picked.getMonth() + 1).padStart(2, "0")}-${String(picked.getDate()).padStart(2, "0")}`;
  }, day);
}

for (const timezoneId of ["Asia/Kolkata", "America/New_York"]) {
  test.describe(`Number and date fields in ${timezoneId}`, () => {
    test.use({ timezoneId });

    test("a quote keeps the price, quantity, discount and day as entered, and again when it's reopened", async ({ page }) => {
      await signUpNewOrg(page, { name: "Quote Owner", email: `e2e-typing-${randomUUID()}@example.com`, password: "e2e-test-password-1" });
      const c = await contact(page, "Ananya Rao");
      const made = await api<{ id: string }>(page, "POST", "/quotes", { contactId: c.id, currency: "USD", lines: [{ type: "item", name: "Tiling", quantity: 1, unitPriceAmount: "100" }] });

      const read = () => api<{ validUntil: string; lines: { quantity: number; discountPercentage: number; unitPriceAmount: string }[] }>(page, "GET", `/quotes/${made.id}`);
      await page.goto(`/quotes/${made.id}/edit`);
      await retype(page.getByLabel("Unit price").first(), "1250");
      await expect(page.getByLabel("Unit price").first()).toHaveValue("1250");
      await retype(page.getByLabel("Quantity").first(), "1.05");
      await retype(page.getByLabel(/^Discount/).first(), "2.05");
      const day = await pickNextMonth(page, page.getByText("Valid until", { exact: true }).locator("..").getByRole("button").first(), 15);
      await expect(page.getByLabel("Unit price").first()).toHaveValue("1250.00");
      await page.getByRole("button", { name: /^Save/ }).first().click();
      await expect.poll(async () => (await read()).validUntil?.slice(0, 10)).toBe(day);
      const saved = await read();
      expect(saved.lines[0]).toMatchObject({ quantity: 1.05, discountPercentage: 2.05, unitPriceAmount: "125000" });

      // Reopened, it shows that day; saving something else leaves the day alone.
      await page.goto(`/quotes/${made.id}/edit`);
      await expect(page.getByText("Valid until", { exact: true }).locator("..").getByRole("button").first()).toContainText("15");
      await retype(page.getByLabel("Quantity").first(), "2.5");
      await page.getByRole("button", { name: /^Save/ }).first().click();
      await expect.poll(async () => (await read()).lines[0]?.quantity).toBe(2.5);
      expect((await read()).validUntil.slice(0, 10)).toBe(day);
    });
  });
}

test("a fixed milestone amount is right in a currency without decimals", async ({ page }) => {
  await signUpNewOrg(page, { name: "Job Owner", email: `e2e-typing-${randomUUID()}@example.com`, password: "e2e-test-password-1" });
  const c = await contact(page, "Kenji Mori");
  const job = await api(page, "POST", "/jobs", { contactId: c.id, name: "Tea room", contractValueAmount: "500000", currency: "JPY" });
  await api(page, "PUT", `/jobs/${job.id}/milestones`, { milestones: [{ name: "Deposit", amountType: "fixed", amount: 3000 }] });

  await page.goto(`/jobs/${job.id}?tab=milestones`);
  await page.getByRole("button", { name: "Edit milestones" }).click();
  const amount = page.getByLabel("Amount (JPY)");
  await expect(amount).toHaveValue("3000");
  await retype(amount, "5000");
  await page.getByRole("button", { name: "Save milestones" }).click();
  await expect.poll(async () => (await api<{ amount: number }[]>(page, "GET", `/jobs/${job.id}/milestones`))[0]?.amount).toBe(5000);
});

test("a meeting's year can be typed, and it isn't saved without a start", async ({ page }) => {
  await signUpNewOrg(page, { name: "Meeting Owner", email: `e2e-typing-${randomUUID()}@example.com`, password: "e2e-test-password-1" });
  await page.goto("/meetings");
  await page.getByRole("button", { name: "New meeting" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Title").fill("Site visit");
  const start = dialog.locator("#calendar-event-start");
  const before = await start.inputValue();
  const year = Number(before.slice(0, 4)) + 1;
  await start.focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.type(String(year), { delay: 20 });
  await expect(start).toHaveValue(`${year}${before.slice(4)}`);

  await start.fill("");
  await dialog.getByRole("button", { name: /^(Save|Create)/ }).click();
  await expect(dialog).toBeVisible();
  expect(await start.evaluate((el) => (el as unknown as { validity: { valueMissing: boolean } }).validity.valueMissing)).toBe(true);
});
