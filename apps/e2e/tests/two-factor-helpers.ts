import { createHmac } from "node:crypto";
import { expect, type Page } from "@playwright/test";

const STEP_MS = 30_000;

/** RFC 6238: 30 seconds, SHA-1, six digits — what every authenticator app does. */
function codeAt(key: string, step: number): string {
  const bits = [...key].map((c) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0")).join("");
  const secret = Buffer.from(bits.match(/.{8}/g)!.map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hash = createHmac("sha1", secret).update(counter).digest();
  const at = hash[hash.length - 1]! & 15;
  return String((hash.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

/** An authenticator app holding one key. Each code is used once, so it never shows the same one twice. */
export class Phone {
  private last = 0;
  constructor(private readonly key: string) {}

  async code(): Promise<string> {
    const now = () => Math.floor(Date.now() / STEP_MS);
    const step = Math.max(this.last + 1, now());
    // Spine takes the next code a little early, but not the one after it.
    while (step > now() + 1) await new Promise((resolve) => setTimeout(resolve, 500));
    this.last = step;
    return codeAt(this.key, step);
  }

  /** The code just used, again. */
  usedCode(): string {
    return codeAt(this.key, this.last);
  }
}

/** The steps from "Continue" after the password to Done, in Settings or on the page that requires it. */
export async function finishSetup(page: Page): Promise<{ phone: Phone; recoveryCodes: string[] }> {
  const steps = page.getByTestId("two-factor-setup");
  const phone = new Phone((await steps.getByTestId("two-factor-key").innerText()).replace(/\s/g, ""));
  await steps.getByLabel("Code from the app").fill(await phone.code());
  await steps.getByRole("button", { name: "Continue" }).click();
  await expect(steps.getByTestId("recovery-codes").getByRole("listitem")).toHaveCount(10);
  const recoveryCodes = await steps.getByTestId("recovery-codes").getByRole("listitem").allInnerTexts();
  await steps.getByRole("checkbox", { name: "I've saved these codes somewhere safe" }).click();
  await steps.getByRole("button", { name: "Done" }).click();
  await expect(steps).toHaveCount(0);
  return { phone, recoveryCodes };
}

/** Turns two-factor on in Settings, as the page's signed-in person. */
export async function turnOnTwoFactor(page: Page, password: string): Promise<{ phone: Phone; recoveryCodes: string[] }> {
  await page.goto("/dashboard?settings=security");
  await page.getByRole("button", { name: "Turn on", exact: true }).click();
  const steps = page.getByTestId("two-factor-setup");
  await steps.getByLabel("Your password").fill(password);
  await steps.getByRole("button", { name: "Continue" }).click();
  return finishSetup(page);
}
