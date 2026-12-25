import { formatMoney as formatWithLocale, formatMoneyCompact as formatCompactWithLocale } from "@spine/shared";
import { setFormatLocale } from "@spine/shared/i18n";

/**
 * US-OPS-24 (D-089) — every amount in the web app goes through
 * `formatMoney`. The organisation's locale is set once by
 * `OrgMoneyProvider` (from the server layout) before anything renders,
 * so callers only pass the amount and currency. Spine is one organisation
 * per install, so a module-level locale is safe.
 */
let orgLocale = "en-US";

export function setMoneyLocale(locale: string | null | undefined): void {
  orgLocale = locale || "en-US";
  // US-OPS-16: dates and numbers in the component libraries follow it too.
  setFormatLocale(orgLocale);
}

/** US-QUO-29 — the organisation's locale, for dates shown beside money ("12 Oct" vs "Oct 12"). */
export function orgLocaleTag(): string {
  return orgLocale;
}

/** An amount whose currency isn't known: the number alone, never another currency's symbol. */
function plainAmount(amount: bigint | string | number, locale: string): string {
  return new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(amount || 0) / 100);
}

export function formatMoney(amount: bigint | string | number, currency: string, locale: string = orgLocale): string {
  if (!currency) return plainAmount(amount, locale);
  return formatWithLocale(amount, currency, locale);
}

/** US-DASH-28 — the short form ("₹44.9L") for the aging ring's centre only. */
export function formatMoneyCompact(amount: bigint | string | number, currency: string, locale: string = orgLocale): string {
  if (!currency) return plainAmount(amount, locale);
  return formatCompactWithLocale(amount, currency, locale);
}

/** A chart axis's short amounts ("₹40K"), in major units. */
export function moneyAxisFormat(currency: string, locale: string = orgLocale): Intl.NumberFormat {
  return new Intl.NumberFormat(locale, { ...(currency ? { style: "currency", currency } : {}), notation: "compact", maximumFractionDigits: 0 });
}
