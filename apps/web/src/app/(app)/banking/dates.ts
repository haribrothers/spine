import { fromIsoDate } from "../../../lib/dates";
import { orgLocaleTag } from "../../../lib/money";

export { fromIsoDate, toIsoDate } from "../../../lib/dates";

/** "Oct 2, 2026" — in the business's format (D-231: "2 Oct 2026" in India). */
export function formatDay(iso: string): string {
  return fromIsoDate(iso).toLocaleDateString(orgLocaleTag(), { month: "short", day: "numeric", year: "numeric" });
}
