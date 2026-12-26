import { test, expect } from "./fixtures";
import type { Locator } from "@playwright/test";

/** The row's button, and the box it scrolls in. */
async function pinned(box: Locator, button: Locator) {
  const [outer, at] = [(await box.boundingBox())!, (await button.boundingBox())!];
  return { inside: at.x >= outer.x && at.x + at.width <= outer.x + outer.width + 1, x: Math.round(at.x) };
}

test.describe("US-OPS-65", () => {
  test("a wide table's row actions stay at its right edge while the other columns scroll", async ({ page, seededOrg: _ }) => {
    await page.setViewportSize({ width: 900, height: 800 });
    for (const path of ["/invoices", "/expenses", "/payments"]) {
      await page.goto(path);
      const table = page.getByRole("table").first();
      await expect(table).toBeVisible();
      const cell = table.locator("tbody [data-pin-end]").first();
      await expect(cell, path).toBeVisible();
      const button = cell.getByRole("button").first();
      const box = table.locator("xpath=ancestor::*[contains(@class,'overflow-x-auto')][1]");
      const room = await box.evaluate((el) => el.scrollWidth - el.clientWidth);
      expect(room, `${path} is wide enough to scroll`).toBeGreaterThan(20);

      const start = await pinned(box, button);
      expect(start.inside, `${path} before scrolling`).toBe(true);
      await expect(box).toHaveAttribute("data-more-end", "");
      await box.evaluate((el) => el.scrollTo({ left: el.scrollWidth }));
      await expect(box).not.toHaveAttribute("data-more-end", "");
      const end = await pinned(box, button);
      expect(end.inside, `${path} after scrolling`).toBe(true);
      expect(Math.abs(end.x - start.x), `${path}: it didn't move`).toBeLessThanOrEqual(1);
      // Nothing shows through it.
      expect(await cell.evaluate((el) => el.ownerDocument.defaultView!.getComputedStyle(el).backgroundColor)).not.toMatch(/rgba|transparent/);
    }

    // It still works there: the menu opens over the table.
    await page.goto("/invoices");
    await page.getByRole("table").first().locator("tbody [data-pin-end]").first().getByRole("button").first().click();
    await expect(page.getByRole("menu")).toBeVisible();
  });
});
