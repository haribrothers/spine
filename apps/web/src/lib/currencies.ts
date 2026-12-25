/** The currencies offered first; any other ISO 4217 code can be set in Settings. */
export const COMMON_CURRENCIES = ["USD", "EUR", "GBP", "AUD", "CAD", "INR", "AED", "SGD", "NZD", "ZAR"];

/** A currency picker's options: the business's currency and the chosen one are always there, common or not. */
export function currencyOptions(chosen: string, orgCurrency: string): { value: string; label: string }[] {
  const others = [orgCurrency, chosen].filter((code) => code && !COMMON_CURRENCIES.includes(code));
  return [...new Set([...others, ...COMMON_CURRENCIES])].map((code) => ({ value: code, label: code }));
}
