import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { newRecoveryCodes, recoveryCodeAsKept } from "./second-factor";
import { base32, fromBase32, matchTotpStep, newTotpKey, totpAt, totpStep, totpUri } from "./totp";

describe("US-AUTH-20 · codes from an authenticator app", () => {
  // RFC 6238, appendix B (SHA-1), whose 8-digit values end in these six.
  const key = base32(Buffer.from("12345678901234567890"));

  it.each([
    [59, "287082"],
    [1111111109, "081804"],
    [1111111111, "050471"],
    [1234567890, "005924"],
    [2000000000, "279037"],
    [20000000000, "353130"],
  ])("matches the standard's own example at %i seconds", (seconds, code) => {
    expect(totpAt(key, totpStep(seconds * 1000))).toBe(code);
  });

  it("writes and reads keys as base32", () => {
    expect(base32(Buffer.from("foobar"))).toBe("MZXW6YTBOI");
    for (let n = 1; n <= 40; n++) {
      const bytes = randomBytes(n);
      expect(fromBase32(base32(bytes)).equals(bytes)).toBe(true);
    }
    expect(newTotpKey()).toMatch(/^[A-Z2-7]{32}$/);
    expect(newTotpKey()).not.toBe(newTotpKey());
  });

  it("takes a code one step early or late, and no further", () => {
    const now = 1_800_000_000_000;
    const step = totpStep(now);
    expect([-2, -1, 0, 1, 2].map((away) => matchTotpStep(key, totpAt(key, step + away), now))).toEqual([null, step - 1, step, step + 1, null]);
    expect(matchTotpStep(key, "12345", now)).toBeNull();
  });

  it("the QR code's address names Spine and the person", () => {
    const uri = new URL(totpUri(key, "priya+books@example.com"));
    expect(uri.protocol).toBe("otpauth:");
    expect(decodeURIComponent(uri.pathname)).toContain("Spine:priya+books@example.com");
    expect(uri.searchParams.get("secret")).toBe(key);
    expect(uri.searchParams.get("issuer")).toBe("Spine");
  });

  it("recovery codes: ten, all different, easy to read, and typed however people type them", () => {
    const codes = newRecoveryCodes();
    expect(new Set(codes).size).toBe(10);
    for (const code of codes) expect(code).toMatch(/^[a-hjkmnp-z2-9]{5}-[a-hjkmnp-z2-9]{5}$/);
    for (const typed of ["k7mwq-3xnpt", "K7MWQ 3XNPT", " k7mwq3xnpt "]) expect(recoveryCodeAsKept(typed)).toBe("k7mwq-3xnpt");
  });
});
