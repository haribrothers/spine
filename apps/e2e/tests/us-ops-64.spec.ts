import { test, expect } from "./fixtures";
import { api } from "./quote-seed";

/** A real one-page PDF: a grey bar on an A5-ish page. */
const PDF = (() => {
  const content = "0.2 0.2 0.2 rg 50 700 300 40 re f 50 640 200 20 re f";
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R >>", `<< /Length ${content.length} >>\nstream\n${content}\nendstream`];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((body, i) => {
    const at = pdf.length;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = pdf.length;
  pdf += `xref\n0 5\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
})();
const DAMAGED = Buffer.from("%PDF-1.7\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n", "latin1");

test.describe("US-OPS-64", () => {
  test("a PDF receipt shows its first page in the expense form, on the expense and in its files", async ({ page, seededOrg: _ }) => {
    const drawn = (img: import("@playwright/test").Locator) => expect.poll(() => img.evaluate((el) => ("naturalWidth" in el ? Number(el.naturalWidth) : 0))).toBeGreaterThan(300);

    await page.goto("/expenses");
    await page.getByRole("button", { name: "Submit expense" }).first().click();
    const form = page.getByRole("dialog");
    await form.getByLabel("Choose receipt and files").setInputFiles([{ name: "docket.pdf", mimeType: "application/pdf", buffer: PDF }]);
    await drawn(form.getByTestId("receipt-preview").locator("img"));
    await page.keyboard.press("Escape");

    const categories = await api<{ id: string }[]>(page, "GET", "/expense-categories");
    const upload = async (name: string, buffer: Buffer) => {
      const res = await page.request.post(`${process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4110"}/files`, { multipart: { file: { name, mimeType: "application/pdf", buffer } }, headers: { "Idempotency-Key": crypto.randomUUID() } });
      expect(res.ok(), await res.text()).toBe(true);
      return ((await res.json()) as { id: string }).id;
    };
    const today = new Date().toISOString().slice(0, 10);
    const expense = await api(page, "POST", "/expenses", { categoryId: categories[0]!.id, date: today, currency: "USD", amount: "6400", description: "Site fuel", receiptFileId: await upload("docket.pdf", PDF) });
    for (const [name, buffer] of [["pump-log.pdf", PDF], ["damaged.pdf", DAMAGED]] as const) {
      await api(page, "POST", "/attachments", { entityType: "expense", entityId: expense.id, fileId: await upload(name, buffer) });
    }

    await page.goto(`/expenses/${expense.id}`);
    await drawn(page.getByTestId("receipt-preview").locator("img"));
    const files = page.getByTestId("attachments");
    await expect(files.getByText("pump-log.pdf")).toBeVisible();
    await drawn(files.getByRole("listitem").filter({ hasText: "pump-log.pdf" }).locator("img"));
    // One that can't be drawn keeps the PDF badge.
    const damaged = files.getByRole("listitem").filter({ hasText: "damaged.pdf" });
    await expect(damaged.locator("img")).toHaveCount(0);
    await expect(damaged.getByText("PDF", { exact: true })).toBeVisible();
  });
});
