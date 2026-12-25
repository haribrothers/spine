import { randomUUID } from "node:crypto";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { signUpNewOrg } from "./helpers";
import { api, contact } from "./quote-seed";

const INR = { code: "INR", locale: "en-IN" };
const currency = (scope: Page | Locator) => scope.getByRole("combobox", { name: /^Currency/ });

async function business(page: Page, name: string) {
  await signUpNewOrg(page, { name, email: `e2e-currency-${randomUUID()}@example.com`, password: "e2e-test-password-1" });
}

test.describe("The business's currency", () => {
  test("a new expense, and a lead added on a contact, start in it and are saved in it", async ({ page }) => {
    await business(page, "Rupee Owner");
    await api(page, "PUT", "/org/settings/currency", { value: INR });
    const c = await contact(page, "Ananya Rao");
    await api(page, "POST", "/expense-categories", { name: "Fuel" });

    await page.goto("/expenses");
    await page.getByRole("button", { name: "Submit expense" }).first().click();
    const form = page.getByRole("dialog");
    await expect(currency(form)).toContainText("INR");
    await form.getByRole("combobox", { name: /^Category/ }).click();
    await page.getByRole("option", { name: /Fuel/ }).click();
    await form.getByLabel(/^Amount/).first().fill("1250");
    await form.getByRole("button", { name: "Submit expense" }).click();
    await expect(form).toBeHidden();
    expect((await api<{ currency: string; amount: string }[]>(page, "GET", "/expenses"))[0]).toMatchObject({ currency: "INR", amount: "125000" });
    // Opened again on the same page, it still starts there.
    await page.getByRole("button", { name: "Submit expense" }).first().click();
    await expect(currency(form)).toContainText("INR");

    await page.goto(`/contacts/${c.id}?tab=leads`);
    await page.getByRole("tab", { name: /^Leads/ }).click();
    await page.getByRole("button", { name: "Add lead" }).click();
    const lead = page.getByRole("dialog");
    await expect(lead.getByLabel("Currency")).toHaveValue("INR");
    await lead.getByLabel("Title").fill("Terrace");
    await lead.getByRole("button", { name: "Add lead" }).click();
    await expect(lead).toBeHidden();
    expect((await api<{ valueCurrency: string }[]>(page, "GET", "/leads"))[0]!.valueCurrency).toBe("INR");
  });

  test("every other new record starts in it", async ({ page }) => {
    await business(page, "Rupee Owner");
    await api(page, "PUT", "/org/settings/currency", { value: INR });
    // Nothing waits on the setting: the pages have it when they arrive.
    await page.route("**/org/settings/currency", (route) => route.abort());

    for (const path of ["/quotes/new", "/invoices/new", "/vendor-bills/new", "/vendor-credits/new", "/catalog?new=1", "/leads?new=1"]) {
      await page.goto(path);
      await expect(currency(page), path).toContainText("INR");
    }
    await page.goto("/jobs");
    await page.getByRole("button", { name: /New job/ }).first().click();
    await expect(currency(page.getByRole("dialog"))).toContainText("INR");

    await page.goto("/invoices/recurring");
    await page.getByRole("button", { name: "+ New recurring invoice" }).first().click();
    await expect(page.getByRole("dialog", { name: "New recurring invoice" })).toContainText("₹");
  });

  test("changing it in Settings changes the page that's open, and empty reports, the drafts note and the reminder sample use it", async ({ page }) => {
    await business(page, "Changing Owner");
    await page.goto("/reports/job-profitability");
    const main = page.getByRole("main");
    await expect(main).toContainText("$0.00");

    await page.goto("/reports/job-profitability?settings=currency");
    const pane = page.getByRole("dialog").getByTestId("settings-pane");
    await pane.getByRole("textbox", { name: "Currency" }).fill("INR");
    await pane.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("Saved", { exact: true }).first()).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(main).toContainText("₹0.00");
    await expect(main).not.toContainText("$");

    // Only a draft: no vendor row to take a currency from.
    const vendor = await api(page, "POST", "/contacts", { type: "vendor", name: "Ridgeline Rentals" });
    await api(page, "POST", "/vendor-bills", {
      contactId: vendor.id,
      billNumber: "R-1",
      date: "2026-12-01",
      dueDate: null,
      currency: "INR",
      lines: [{ type: "item", name: "JCB hire", quantity: 1, unitPriceAmount: "125000" }],
    });
    await page.goto("/payables");
    await expect(main).toContainText("₹1,250.00");
    await expect(main).not.toContainText("$");

    const sample = await api<{ html: string }>(page, "GET", "/invoice-reminders/preview");
    expect(sample.html).toContain("₹");
    expect(sample.html).not.toContain("$");
  });
});
