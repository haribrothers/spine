/** US-ONB-34 (D-231) — the dates of the demo's bank statement, kept apart from the database so every day of the year can be tested. */

export interface DemoStatementLine {
  date: string;
  /** Money in is positive, money out negative. */
  amount: bigint;
  journalLineId: string | null;
  late?: boolean;
}

/** Days from `today` (YYYY-MM-DD) to the 1st of last month: never positive. */
export function firstOfLastMonthOffset(today: string): number {
  const [year, month, day] = [+today.slice(0, 4), +today.slice(5, 7), +today.slice(8, 10)];
  return Math.round((Date.UTC(year, month - 2, 1) - Date.UTC(year, month - 1, day)) / 86_400_000);
}

/**
 * The cheque the bank pays a few days late: last month's latest vendor payment, else its latest money out.
 *
 * Never one dated before every other line of last month. An account's first reconciliation opens with Spine's
 * balance before the statement's earliest line, so that cheque would already be in the opening balance, and the
 * reconciliation couldn't be finished.
 */
export function pickLateCheque<L extends DemoStatementLine>(lines: L[], firstOfThisMonth: string, vendorPaymentLineIds: ReadonlySet<string>): L | undefined {
  const lastMonth = lines.filter((l) => l.date < firstOfThisMonth);
  const candidates = lastMonth
    .filter((l) => l.amount < 0n && l.journalLineId !== null && lastMonth.some((other) => other !== l && other.date <= l.date))
    .reverse();
  return candidates.find((l) => vendorPaymentLineIds.has(l.journalLineId!)) ?? candidates[0];
}
