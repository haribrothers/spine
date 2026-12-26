import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { totpAt, totpStep } from "../auth/two-factor/totp";
import type { Database } from "../db/client";
import { twoFactor } from "../db/schema";

/** One person with cookies, as a browser keeps them. */
export class Browser {
  private readonly jar = new Map<string, string>();

  constructor(
    readonly baseUrl: string,
    cookie = "",
    private readonly extraHeaders: Record<string, string> = {},
  ) {
    for (const pair of cookie.split("; ").filter(Boolean)) this.keep(pair);
  }

  private keep(pair: string) {
    const at = pair.indexOf("=");
    this.jar.set(pair.slice(0, at), pair.slice(at + 1));
  }

  get cookie(): string {
    return [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ");
  }

  async call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: any; headers: Headers }> { // eslint-disable-line @typescript-eslint/no-explicit-any -- whatever the route answers
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: { cookie: this.cookie, "Content-Type": "application/json", ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }), ...this.extraHeaders, ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const line of res.headers.getSetCookie()) {
      const pair = line.split(";")[0]!;
      if (/max-age=0/i.test(line)) this.jar.delete(pair.slice(0, pair.indexOf("=")));
      else this.keep(pair);
    }
    const text = await res.text();
    return { status: res.status, body: text ? parse(text) : null, headers: res.headers };
  }

  signIn = (email: string, password: string, extra: Record<string, unknown> = {}) => this.call("POST", "/api/auth/sign-in/email", { email, password, ...extra });
  typeCode = (code: string, extra: Record<string, unknown> = {}) => this.call("POST", "/api/auth/two-factor/verify-totp", { code, ...extra });
  typeRecoveryCode = (code: string, extra: Record<string, unknown> = {}) => this.call("POST", "/api/auth/two-factor/verify-backup-code", { code, ...extra });
  /** 200 for someone signed in, 401 otherwise. */
  signedIn = async () => (await this.call("GET", "/users/me")).status === 200;
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** Someone's authenticator app. */
export class Phone {
  constructor(
    private readonly db: Database,
    private readonly userId: string,
    readonly key: string,
  ) {}

  /** The code it shows now. */
  code = (stepsAway = 0) => totpAt(this.key, totpStep() + stepsAway);

  /** A code nobody has used, without waiting 30 seconds for the next one. */
  async fresh(): Promise<string> {
    await this.db.update(twoFactor).set({ lastUsedStep: null }).where(eq(twoFactor.userId, this.userId));
    return this.code();
  }

  /** Six digits that aren't right now, nor a step either side. */
  wrong(): string {
    const near = [-2, -1, 0, 1, 2].map((s) => this.code(s));
    return ["111111", "222222", "333333", "444444", "555555", "666666"].find((c) => !near.includes(c))!;
  }
}

/** Turns two-factor on for a signed-in person, as Settings does. */
export async function turnOnTwoFactor(db: Database, browser: Browser, userId: string, password: string): Promise<{ phone: Phone; recoveryCodes: string[] }> {
  const setup = await browser.call("POST", "/users/me/two-factor/setup", { password });
  if (setup.status !== 200) throw new Error(`Setup failed: ${setup.status} ${JSON.stringify(setup.body)}`);
  const phone = new Phone(db, userId, setup.body.key.replaceAll(" ", ""));
  const confirmed = await browser.call("POST", "/users/me/two-factor/confirm", { code: phone.code() });
  if (confirmed.status !== 200) throw new Error(`Confirm failed: ${confirmed.status} ${JSON.stringify(confirmed.body)}`);
  return { phone, recoveryCodes: confirmed.body.recoveryCodes };
}

/** A business with an Owner, and more people joined to it. */
export const PASSWORD = "copper-Tide-48-lantern";
