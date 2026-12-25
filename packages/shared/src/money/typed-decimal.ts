/** A leading or trailing currency symbol, code or space: "₹1,250.00", "INR 1,250", "1,250 €". */
const AROUND = /^[^\d.,\-−()]+|[^\d.,\-−()]+$/g;

/** What a number field shows for what was typed or pasted: the currency symbol, code and spaces go. */
export function cleanTypedDecimal(input: string): string {
  return input
    .replace(/\s/g, "")
    .replace(/^\p{L}+\./u, "") // "Rs.50" is 50, not .50
    .replace(AROUND, "");
}

/**
 * Reads a number as people type or paste it, with at most `maxDecimals`
 * decimals: "1250.5", "1,250.50", "1,20,000", "1.250,50" and "12,50" all
 * work, and so do the steps on the way there ("1,", "1,2", ".5"). Returns the
 * plain decimal ("1250.5"), "" for an empty field, or null when it isn't a
 * number that fits — a letter, a minus sign, a decimal too many — so a field
 * can refuse the keystroke instead of guessing.
 */
export function parseTypedDecimal(input: string, maxDecimals: number): string | null {
  const text = cleanTypedDecimal(input);
  if (text === "") return "";
  if (!/^[\d.,]+$/.test(text)) return null;

  const plain = (whole: string, typedFraction = "") => {
    // "1250.00" is still a whole number: refusing only the point would leave its zeros behind, as 125000.
    const fraction = maxDecimals === 0 && /^0{1,2}$/.test(typedFraction) ? "" : typedFraction;
    if (fraction.length > maxDecimals) return null;
    const digits = whole.replace(/^0+(?=\d)/, "") || "0";
    return fraction ? `${digits}.${fraction}` : digits;
  };
  // The last separator is the decimal one when both kinds are there; the other kind groups digits.
  const split = (decimal: string, group: string) => {
    const [whole = "", fraction = "", ...more] = text.split(decimal);
    if (more.length || fraction.includes(group)) return null;
    return plain(whole.split(group).join(""), fraction);
  };

  const commas = text.split(",").length - 1;
  if (text.includes(".")) {
    if (commas && text.lastIndexOf(",") > text.lastIndexOf(".")) return split(",", ".");
    return split(".", ",");
  }
  if (!commas) return plain(text);
  const grouped = /^\d{1,3}(,\d{2,3})*,\d{0,3}$/.test(text);
  if (grouped && (commas > 1 || maxDecimals === 0 || /,\d{3}$/.test(text))) return plain(text.split(",").join(""));
  return commas === 1 ? split(",", ".") : null;
}
