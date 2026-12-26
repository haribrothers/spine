import { buildDemoPlan, DEMO_COUNTRIES, DEMO_INDUSTRIES, type DemoPlan } from "@spine/shared";
import { describe, expect, it } from "vitest";
import { firstOfLastMonthOffset, pickLateCheque, type DemoStatementLine } from "./demo-statement";

const DAY = 86_400_000;
const iso = (at: number) => new Date(at).toISOString().slice(0, 10);

interface Move { offset: number; out: boolean; vendorPayment?: boolean }

/** The bank account's entries in a plan, as days from today: those with a date of their own, then the banking step's. */
function bankMoves(plan: DemoPlan, today: string): Move[] {
  const moves: Move[] = [];
  for (const invoice of plan.invoices) if (invoice.outcome !== "draft") for (const p of invoice.payments ?? []) if (p.method !== "cash") moves.push({ offset: p.inDays ?? 0, out: false });
  for (const job of plan.jobs) for (const m of job.milestones) if (m.paidAfterDays !== undefined) moves.push({ offset: Math.min((m.invoiceInDays ?? 0) + m.paidAfterDays, 0), out: false });
  for (const bill of plan.bills) if (bill.outcome === "recorded") for (const p of bill.payments ?? []) if (p.method !== "cash") moves.push({ offset: p.inDays ?? 0, out: true, vendorPayment: true });
  for (const p of plan.vendorPayments ?? []) if (p.method !== "cash") moves.push({ offset: p.inDays, out: true, vendorPayment: true });
  for (const c of plan.vendorCredits) if (c.refundInDays !== undefined) moves.push({ offset: c.refundInDays, out: false });
  // The card payoff, the petty cash top-up, the interest and the bank charges.
  moves.push({ offset: -33, out: true }, { offset: -20, out: true }, { offset: -Number(today.slice(8, 10)), out: false }, { offset: firstOfLastMonthOffset(today), out: true });
  return moves;
}

describe("US-ONB-34 · the demo's statement, whatever day it's loaded", () => {
  it("starts on the 1st of last month", () => {
    expect(firstOfLastMonthOffset("2026-12-26")).toBe(-55);
    expect(firstOfLastMonthOffset("2026-01-01")).toBe(-31);
    expect(firstOfLastMonthOffset("2028-03-31")).toBe(-59);
  });

  it("never takes last month's earliest entry for the late cheque", () => {
    const line = (date: string, amount: bigint, id: string): DemoStatementLine => ({ date, amount, journalLineId: id });
    const payoff = line("2026-11-23", -4900n, "payoff");
    const interest = line("2026-11-30", 1240n, "interest");
    expect(pickLateCheque([payoff, interest], "2026-12-01", new Set())).toBeUndefined();
    expect(pickLateCheque([line("2026-11-01", -1500n, "charges"), payoff, interest], "2026-12-01", new Set())).toBe(payoff);
  });

  it("prefers last month's latest vendor payment", () => {
    const lines = ["2026-11-01", "2026-11-10", "2026-11-12", "2026-11-23", "2026-12-02"].map((date, i): DemoStatementLine => ({ date, amount: -100n, journalLineId: `l${i}` }));
    expect(pickLateCheque(lines, "2026-12-01", new Set(["l1", "l2", "l4"]))).toBe(lines[2]);
  });

  it("leaves a cheque outstanding and an opening balance without it, every day of the year and for every demo", () => {
    const plans = DEMO_COUNTRIES.flatMap((country) => DEMO_INDUSTRIES.map((industry) => ({ name: `${country} ${industry}`, plan: buildDemoPlan(country, industry) })));
    const wrong: string[] = [];
    for (let at = Date.UTC(2027, 0, 1); at < Date.UTC(2029, 0, 1); at += DAY) {
      const today = iso(at);
      const firstOfThisMonth = `${today.slice(0, 8)}01`;
      const from = iso(at + firstOfLastMonthOffset(today) * DAY);
      for (const { name, plan } of plans) {
        const vendorPayments = new Set<string>();
        const lines = bankMoves(plan, today)
          .sort((a, b) => a.offset - b.offset)
          .map((m, i): DemoStatementLine => {
            if (m.vendorPayment) vendorPayments.add(`l${i}`);
            return { date: iso(at + m.offset * DAY), amount: m.out ? -100n : 100n, journalLineId: `l${i}` };
          })
          .filter((l) => l.date >= from);
        const late = pickLateCheque(lines, firstOfThisMonth, vendorPayments);
        const rest = lines.filter((l) => l !== late && l.date < firstOfThisMonth);
        if (!late || !rest.some((l) => l.date <= late.date)) wrong.push(`${today} ${name}`);
      }
    }
    expect(wrong).toEqual([]);
  });
});
