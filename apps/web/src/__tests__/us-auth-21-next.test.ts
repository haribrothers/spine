import { describe, expect, it } from "vitest";
import { safeNextPath } from "../lib/safe-next";

/** US-AUTH-21 — after the code step, `?next=` never leads to another site. */
describe("US-AUTH-21 · where sign-in goes next", () => {
  it("follows a path on this site, with its search and hash", () => {
    for (const path of ["/", "/quotes/new", "/jobs?status=active&q=a%20b", "/settings#sign-in", "/oauth/consent?redirect_uri=https%3A%2F%2Fagent.example%2Fback"]) expect(safeNextPath(path)).toBe(path);
  });

  it("refuses every way of naming another site, tabs and new lines included", () => {
    const elsewhere = ["https://evil.example", "//evil.example", "/\\evil.example", "/\t/evil.example", "/\n/evil.example", "/\r\\evil.example", "\t//evil.example", "/.//evil.example", "/x/..//evil.example", "javascript:alert(1)", "", null, undefined];
    for (const next of elsewhere) expect(safeNextPath(next), JSON.stringify(next)).toBeNull();
  });
});
