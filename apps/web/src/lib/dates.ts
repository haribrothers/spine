/**
 * Days as the API sends them ("2026-10-02") and as date pickers hold them (a
 * `Date` at local midnight). Use these two for every such day: going through
 * UTC instead (`toISOString().slice(0, 10)`, `new Date("2026-10-02")`) gives
 * the day before or after in most time zones.
 */
export function toIsoDate(date: Date): string {
  const pad = (n: number, length = 2) => String(n).padStart(length, "0");
  return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** The day at local midnight; a full timestamp's own day is used. */
export function fromIsoDate(iso: string): Date {
  return new Date(`${iso.slice(0, 10)}T00:00:00`);
}
