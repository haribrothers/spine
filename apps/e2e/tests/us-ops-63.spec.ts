import { randomUUID } from "node:crypto";
import { test, expect, type Locator, type Page } from "@playwright/test";
import { signUpNewOrg } from "./helpers";

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4110";

/**
 * A computer without Inter shows its own font. Linux's (DejaVu Sans) and Verdana, its match on a Mac or Windows,
 * are about the widest, so buttons that fit in it fit everywhere.
 */
async function useWideFont(page: Page) {
  await page.addStyleTag({ content: `* { font-family: "DejaVu Sans", Verdana, sans-serif !important; }` });
}

/** The buttons share one row, each label is on one line, and none reaches past the popup's edge. */
async function expectOneRow(dialog: Locator, names: string[]) {
  const box = (await dialog.boundingBox())!;
  const tops = new Set<number>();
  for (const name of names) {
    const button = dialog.getByRole("button", { name, exact: true });
    const at = (await button.boundingBox())!;
    tops.add(Math.round(at.y));
    // Inside the popup's 20px padding, not only its edge.
    expect(at.x, name).toBeGreaterThanOrEqual(box.x + 20);
    expect(at.x + at.width, name).toBeLessThanOrEqual(box.x + box.width - 20);
    const lines = await button.evaluate((el) => {
      const range = el.ownerDocument.createRange();
      range.selectNodeContents(el);
      return new Set(Array.from(range.getClientRects(), (r) => Math.round((r as { top: number }).top))).size;
    });
    expect(lines, `${name} is on one line`).toBe(1);
  }
  expect(tops.size, "one row").toBe(1);
}

async function newOrg(page: Page) {
  await signUpNewOrg(page, { name: "Owner", email: `us-ops-63-${randomUUID()}@example.com`, password: "TestPassword123!" });
  return async <T = { id: string }>(path: string, data?: unknown): Promise<T> => {
    const res = await page.request.post(`${API_URL}${path}`, { headers: { "Idempotency-Key": randomUUID() }, data });
    expect(res.ok(), await res.text()).toBe(true);
    return (await res.json()) as T;
  };
}

test.describe("US-OPS-63", () => {
  test("the customer credit question keeps its three buttons on one row", async ({ page }) => {
    const post = await newOrg(page);
    const contact = await post("/contacts", { type: "customer", name: "Lakeview Homes" });
    await post("/payments", { contactId: contact.id, date: "2026-09-01", method: "bank_transfer", currency: "USD", amount: "50000" });
    const draft = await post("/invoices", { contactId: contact.id, currency: "USD", lines: [{ name: "Kitchen", quantity: 1, unitPriceAmount: "118000" }] });
    await page.goto(`/invoices/${draft.id}`);
    await page.getByRole("button", { name: "Issue Invoice" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog.getByRole("heading", { name: "Apply this customer's credit?" })).toBeVisible();
    const names = await dialog.getByRole("button").allInnerTexts();
    await expectOneRow(dialog, names);
    await useWideFont(page);
    await expectOneRow(dialog, names);
    expect(await dialog.getByRole("button").count()).toBe(3);

    // On a phone they stack, full width, and still fit.
    await page.setViewportSize({ width: 360, height: 740 });
    const box = (await dialog.boundingBox())!;
    for (const button of await dialog.getByRole("button").all()) {
      const at = (await button.boundingBox())!;
      expect(at.x + at.width).toBeLessThanOrEqual(box.x + box.width);
    }
  });

  test("so does Record tax payment", async ({ page }) => {
    const post = await newOrg(page);
    const gst = await post("/tax-rates", { name: "GST 18%", rate: 18 });
    const contact = await post("/contacts", { type: "customer", name: "Maple Ridge" });
    const draft = await post("/invoices", { contactId: contact.id, currency: "USD", lines: [{ name: "Fit-out", quantity: 1, unitPriceAmount: "10000", taxRateId: gst.id }] });
    await post(`/invoices/${draft.id}/issue`);
    await page.goto("/reports/tax-summary");
    await page.getByRole("button", { name: "Record tax payment" }).click();
    const names = ["Record a tax refund instead", "Cancel", "Record payment"];
    await expectOneRow(page.getByRole("dialog"), names);
    await useWideFont(page);
    await expectOneRow(page.getByRole("dialog"), names);
  });
});
