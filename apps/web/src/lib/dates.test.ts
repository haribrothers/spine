import { afterEach, describe, expect, it } from "vitest";
import { planExpenseFill } from "../app/(app)/expenses/expense-ai-fill";
import { fromIsoDate, toIsoDate } from "./dates";

const TZ = process.env.TZ;
afterEach(() => {
  if (TZ === undefined) delete process.env.TZ;
  else process.env.TZ = TZ;
});

describe.each(["Asia/Kolkata", "America/New_York", "Pacific/Auckland", "UTC"])("days in %s", (zone) => {
  it("saves the day that was picked, at any hour", () => {
    process.env.TZ = zone;
    for (const hour of [0, 2, 12, 23]) expect(toIsoDate(new Date(2026, 11, 25, hour))).toBe("2026-12-25");
  });

  it("shows and saves again the day that was saved", () => {
    process.env.TZ = zone;
    for (const saved of ["2026-12-25", "2026-12-25T00:00:00.000Z"]) {
      const day = fromIsoDate(saved);
      expect([day.getFullYear(), day.getMonth(), day.getDate()]).toEqual([2026, 11, 25]);
      expect(toIsoDate(day)).toBe("2026-12-25");
    }
  });
});

it("fills the day a receipt shows, not the one before", () => {
  process.env.TZ = "America/New_York";
  const current = { categoryId: "", date: new Date(2026, 11, 28), currency: "USD", amount: 0n, taxRateId: "", taxAmount: 0n, description: "" };
  const suggestion = { categoryId: null, date: "2026-12-25", currency: null, amount: null, taxRateId: null, taxAmount: null, description: null };
  const plan = planExpenseFill(current, new Set(), suggestion as unknown as Parameters<typeof planExpenseFill>[2]);
  expect(toIsoDate(plan.values.date!)).toBe("2026-12-25");
});
