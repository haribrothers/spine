import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/** RFC 6238 with what every authenticator app expects: SHA-1, six digits, 30 seconds. */
export const TOTP_STEP_SECONDS = 30;
/** One step either side, for a phone or a typist that's a little behind. */
const WINDOW = 1;
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** A new 160-bit key, as the 32 base32 characters an app takes. */
export function newTotpKey(): string {
  return base32(randomBytes(20));
}

export function base32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ALPHABET[(value >>> bits) & 31];
    }
    value &= (1 << bits) - 1;
  }
  return bits > 0 ? out + ALPHABET[(value << (5 - bits)) & 31] : out;
}

export function fromBase32(text: string): Buffer {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of text) {
    const index = ALPHABET.indexOf(char);
    if (index === -1) throw new Error("Not a base32 key");
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >>> bits) & 255);
    }
    value &= (1 << bits) - 1;
  }
  return Buffer.from(out);
}

export const totpStep = (now: number = Date.now()): number => Math.floor(now / 1000 / TOTP_STEP_SECONDS);

export function totpAt(key: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", fromBase32(key)).update(counter).digest();
  const offset = mac[mac.length - 1]! & 15;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

/** The newest step this code is right for now, or null. */
export function matchTotpStep(key: string, code: string, now: number = Date.now()): number | null {
  const given = Buffer.from(code);
  let found: number | null = null;
  for (let step = totpStep(now) - WINDOW; step <= totpStep(now) + WINDOW; step++) {
    const expected = Buffer.from(totpAt(key, step));
    if (given.length === expected.length && timingSafeEqual(given, expected)) found = step;
  }
  return found;
}

/** The address inside the QR code. The app lists it as "Spine", with the person's email. */
export function totpUri(key: string, email: string): string {
  const params = new URLSearchParams({ secret: key, issuer: "Spine", algorithm: "SHA1", digits: "6", period: String(TOTP_STEP_SECONDS) });
  return `otpauth://totp/Spine:${encodeURIComponent(email)}?${params.toString()}`;
}
