import { randomUUID } from "node:crypto";
import { and, eq, inArray, like } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The agent's sign-in runs on this server's own address, so it listens where API_URL says.
const PORT = vi.hoisted(() => {
  const port = 4760 + Number(process.env.VITEST_POOL_ID ?? 0);
  process.env.API_URL = `http://localhost:${port}`;
  return port;
});

import { createDb, type Database } from "../../db/client";
import { agentConnections, auditLog, emailLog, session as sessionTable, twoFactor, user, verification } from "../../db/schema";
import { TestAgent, mcpClient, openAuthorize } from "../../test-utils/agent-client";
import { createTestApp, signUp, type TestApp } from "../../test-utils/test-app";
import { Browser, PASSWORD, turnOnTwoFactor, type Phone } from "../../test-utils/two-factor";

/** US-AUTH-21 (D-291) — the code step at sign-in. Requires local Postgres. */
describe("US-AUTH-21 · sign in with a code (requires local Postgres)", () => {
  let testApp: TestApp;
  let db: Database;
  const emails: string[] = [];
  let email: string;
  let userId: string;
  let me: Browser;
  let phone: Phone;
  let recoveryCodes: string[];
  const base = `http://localhost:${PORT}`;

  beforeAll(async () => {
    testApp = await createTestApp({ port: PORT });
    db = createDb(process.env.DATABASE_URL ?? "postgres://spine:spine@localhost:5432/spine");
  });
  beforeEach(async () => {
    email = `us-auth-21-${randomUUID()}@example.com`;
    emails.push(email);
    const person = await signUp(base, { email, password: PASSWORD, name: "Priya Raman" });
    userId = person.userId;
    me = new Browser(base, person.cookie);
    ({ phone, recoveryCodes } = await turnOnTwoFactor(db, me, userId, PASSWORD));
  });
  afterAll(async () => {
    await testApp?.close();
    await db.delete(user).where(inArray(user.email, emails));
  });

  const sessions = async () => (await db.select({ id: sessionTable.id }).from(sessionTable).where(eq(sessionTable.userId, userId))).length;

  it("the right password alone gives no session, and the code does", async () => {
    const browser = new Browser(base);
    const asked = await browser.signIn(email, PASSWORD);
    expect(asked.status).toBe(200);
    expect(asked.body).toEqual({ twoFactorRedirect: true, twoFactorMethods: ["totp"] });
    expect(asked.headers.get("set-auth-token")).toBeNull();
    expect(await sessions()).toBe(1);
    expect(await browser.signedIn()).toBe(false);

    const typed = await browser.typeCode(await phone.fresh());
    expect(typed.status).toBe(200);
    expect(typed.headers.get("set-auth-token")).toBeTruthy();
    expect((await browser.call("GET", "/org/members/me")).body).toMatchObject({ role: "owner" });
  });

  it("a wrong password says the same whether two-factor is on or not", async () => {
    const plain = `us-auth-21-${randomUUID()}@example.com`;
    emails.push(plain);
    await signUp(base, { email: plain, password: PASSWORD, name: "Arjun Mehta" });
    const [withIt, without] = [await new Browser(base).signIn(email, "not-it-at-all"), await new Browser(base).signIn(plain, "not-it-at-all")];
    expect(withIt.status).toBe(401);
    expect({ status: withIt.status, body: withIt.body }).toEqual({ status: without.status, body: without.body });
  });

  it("a code works once, even inside its 30 seconds and even for two requests at once", async () => {
    const [a, b, c] = [new Browser(base), new Browser(base), new Browser(base)];
    for (const browser of [a, b, c]) await browser.signIn(email, PASSWORD);
    const code = await phone.fresh();
    const both = await Promise.all([a.typeCode(code), b.typeCode(code)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 401]);
    expect((await c.typeCode(code)).status).toBe(401);
    // Nor the one before it.
    expect((await c.typeCode(phone.code(-1))).status).toBe(401);
  });

  it("a recovery code signs in once, however it's typed, and is audited and emailed with how many are left", async () => {
    const browser = new Browser(base);
    await browser.signIn(email, PASSWORD);
    expect((await browser.typeRecoveryCode(` ${recoveryCodes[3]!.toUpperCase().replace("-", " ")}`)).status).toBe(200);
    expect((await browser.call("GET", "/users/me/two-factor")).body.recoveryCodesLeft).toBe(9);
    const [entry] = await db.select().from(auditLog).where(and(eq(auditLog.entityId, userId), eq(auditLog.action, "recovery_code_used")));
    expect(entry).toMatchObject({ actorUserId: userId, changes: [{ field: "recoveryCodesLeft", from: 10, to: 9 }] });
    await vi.waitFor(async () => expect((await db.select().from(emailLog).where(eq(emailLog.toAddress, email))).map((e) => e.subject)).toContain("A recovery code was used"));

    const again = new Browser(base);
    await again.signIn(email, PASSWORD);
    expect((await again.typeRecoveryCode(recoveryCodes[3]!)).status).toBe(401);
  });

  it("five wrong codes end that sign-in: the right one is refused until the password is typed again", async () => {
    const browser = new Browser(base);
    await browser.signIn(email, PASSWORD);
    for (let i = 0; i < 5; i++) expect((await browser.typeCode(phone.wrong())).body.code).toBe("INVALID_CODE");
    expect((await browser.typeCode(await phone.fresh())).body.code).toBe("TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE");
    expect(await browser.signedIn()).toBe(false);
    await browser.signIn(email, PASSWORD);
    expect((await browser.typeCode(await phone.fresh())).status).toBe(200);
  });

  it("ten wrong in a row refuse every code for 15 minutes, recovery codes too", async () => {
    const browser = new Browser(base);
    for (let round = 0; round < 2; round++) {
      await browser.signIn(email, PASSWORD);
      for (let i = 0; i < 5; i++) await browser.typeCode(phone.wrong());
    }
    await browser.signIn(email, PASSWORD);
    expect(await browser.typeCode(await phone.fresh())).toMatchObject({ status: 429, body: { code: "ACCOUNT_TEMPORARILY_LOCKED" } });
    expect((await browser.typeRecoveryCode(recoveryCodes[0]!)).status).toBe(429);
    const [row] = await db.select().from(twoFactor).where(eq(twoFactor.userId, userId));
    const minutes = (row!.lockedUntil!.getTime() - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(14);
    expect(minutes).toBeLessThanOrEqual(15);
    await db.update(twoFactor).set({ lockedUntil: new Date(Date.now() - 1000) }).where(eq(twoFactor.userId, userId));
    expect((await browser.typeCode(await phone.fresh())).status).toBe(200);
  });

  it("sixty wrong codes sent at once are ten tries, not sixty", async () => {
    const waiting = await Promise.all(Array.from({ length: 12 }, async () => {
      const browser = new Browser(base);
      await browser.signIn(email, PASSWORD);
      return browser;
    }));
    const answers = (await Promise.all(waiting.flatMap((browser) => Array.from({ length: 5 }, () => browser.typeCode(phone.wrong()))))).map((r) => r.body.code as string);
    expect(answers.filter((code) => code === "INVALID_CODE").length).toBeLessThanOrEqual(10);
    expect(answers.filter((code) => code === "ACCOUNT_TEMPORARILY_LOCKED").length).toBeGreaterThanOrEqual(50);
    await db.update(twoFactor).set({ lockedUntil: new Date(Date.now() - 1000) }).where(eq(twoFactor.userId, userId));
    await waiting[0]!.signIn(email, PASSWORD);
    expect((await waiting[0]!.typeCode(await phone.fresh())).status).toBe(200);
  });

  it("after 10 minutes at the code step, the password is asked again", async () => {
    const browser = new Browser(base);
    await browser.signIn(email, PASSWORD);
    const [waiting] = await db.select().from(verification).where(and(eq(verification.value, userId), like(verification.identifier, "2fa-%")));
    const minutes = (waiting!.expiresAt.getTime() - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(9);
    expect(minutes).toBeLessThanOrEqual(10);
    await db.update(verification).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(verification.id, waiting!.id));
    expect(await browser.typeCode(await phone.fresh())).toMatchObject({ status: 401, body: { code: "INVALID_TWO_FACTOR_COOKIE" } });
  });

  it("a device is never remembered, whatever the request asks", async () => {
    const browser = new Browser(base);
    await browser.signIn(email, PASSWORD, { rememberMe: true, trustDevice: true });
    const typed = await browser.typeCode(await phone.fresh(), { trustDevice: true });
    expect(typed.status).toBe(200);
    expect(typed.headers.getSetCookie().join()).not.toContain("trust_device");
    expect(await db.select().from(verification).where(like(verification.identifier, "trust-device-%"))).toHaveLength(0);
    await browser.call("POST", "/api/auth/sign-out", {});
    expect((await browser.signIn(email, PASSWORD)).body.twoFactorRedirect).toBe(true);
    const recovered = await browser.typeRecoveryCode(recoveryCodes[0]!, { trustDevice: true, disableSession: true });
    expect(recovered.headers.getSetCookie().join()).not.toContain("trust_device");
  });

  it("a password reset leaves it on, and the new password still needs a code", async () => {
    const token = randomUUID();
    await db.insert(verification).values({ id: randomUUID(), identifier: `reset-password:${token}`, value: userId, expiresAt: new Date(Date.now() + 60_000) });
    const browser = new Browser(base);
    expect((await browser.call("POST", "/api/auth/reset-password", { newPassword: "harbor-Velvet-73-quill", token })).status).toBe(200);
    expect(await sessions()).toBe(0);
    expect((await browser.signIn(email, "harbor-Velvet-73-quill")).body.twoFactorRedirect).toBe(true);
    expect(await sessions()).toBe(0);
  });

  it("an agent's sign-in carries on only once the code is right", async () => {
    expect((await me.call("PUT", "/org/agents", { enabled: true })).status).toBe(200);
    const agent = new TestAgent("Code Agent");
    const pending = mcpClient(base, agent);
    await pending.client.connect(pending.transport).catch(() => {});
    const { location } = await openAuthorize(agent, "");
    const login = new URL(location!);
    expect(login.pathname).toBe("/login");
    const oauth_query = login.search.slice(1);

    const browser = new Browser(base);
    const asked = await browser.signIn(email, PASSWORD, { oauth_query });
    expect(asked.body).toEqual({ twoFactorRedirect: true, twoFactorMethods: ["totp"] });
    expect(JSON.stringify(asked.body)).not.toContain("code=");
    const wrong = await browser.typeCode(phone.wrong(), { oauth_query });
    expect(wrong.status).toBe(401);
    expect(await db.select().from(agentConnections).where(eq(agentConnections.userId, userId))).toHaveLength(0);

    const typed = await browser.typeCode(await phone.fresh(), { oauth_query });
    expect(typed.status).toBe(200);
    // On to the consent page, as a sign-in without two-factor does.
    expect(typed.body).toMatchObject({ redirect: true, url: expect.stringContaining("/oauth/consent") });
  });

  it("Better Auth's own routes that need only a password are closed, and signed in there's nothing to guess at", async () => {
    for (const path of ["two-factor/enable", "two-factor/disable", "two-factor/get-totp-uri", "two-factor/generate-backup-codes", "two-factor/send-otp", "two-factor/verify-otp", "change-password", "change-email"]) {
      const res = await me.call("POST", `/api/auth/${path}`, { password: PASSWORD, currentPassword: PASSWORD, newPassword: "harbor-Velvet-73-quill", newEmail: "someone@example.com", code: phone.code() });
      expect(res.status, path).toBe(404);
    }
    expect((await me.typeCode(await phone.fresh())).body.code).toBe("ALREADY_SIGNED_IN");
    expect((await me.typeRecoveryCode(recoveryCodes[0]!)).body.code).toBe("ALREADY_SIGNED_IN");
    // A signed-in phone sends a token instead of a cookie, and may have a sign-in waiting as well.
    const app = new Browser(base);
    await app.signIn(email, PASSWORD);
    const token = (await app.typeCode(await phone.fresh())).headers.get("set-auth-token");
    const both = new Browser(base);
    await both.signIn(email, PASSWORD);
    for (let i = 0; i < 8; i++) expect((await both.call("POST", "/api/auth/two-factor/verify-totp", { code: phone.wrong() }, { Authorization: `Bearer ${token}` })).body.code).toBe("ALREADY_SIGNED_IN");
    await me.call("POST", "/api/auth/update-user", { name: "Priya R", twoFactorEnabled: false });
    expect((await db.select({ on: user.twoFactorEnabled }).from(user).where(eq(user.id, userId)))[0]!.on).toBe(true);
    expect((await me.call("GET", "/users/me/two-factor")).body.recoveryCodesLeft).toBe(10);
  });

  it("US-MOB-32: a field app from before the code step is told to update, and only after the right password", async () => {
    const old = new Browser(base, "", { "X-Spine-Client-Version": "1.0.0" });
    expect((await old.signIn(email, "not-it-at-all")).status).toBe(401);
    // It takes the answer for a sign-in and asks who it is, which is where it knows "Update Spine to keep going".
    const answer = await old.signIn(email, PASSWORD);
    const token = answer.headers.get("set-auth-token")!;
    expect([answer.status, token]).toEqual([200, "update-first"]);
    const asked = await new Browser(base, "", { "X-Spine-Client-Version": "1.0.0", Authorization: `Bearer ${token}` }).call("GET", "/org/members/me");
    expect(asked).toMatchObject({ status: 426, body: { error: "CLIENT_TOO_OLD", message: expect.stringContaining("Update") } });
    expect(await sessions()).toBe(1);
    const current = new Browser(base, "", { "X-Spine-Client-Version": "1.0.0", "X-Spine-Two-Factor": "1" });
    expect((await current.signIn(email, PASSWORD)).body.twoFactorRedirect).toBe(true);
  });

  it("US-MOB-32: the field app carries the waiting sign-in in a header, with no cookies at all", async () => {
    const app = { "X-Spine-Client-Version": "1.0.0", "X-Spine-Two-Factor": "1" };
    const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
      fetch(`${base}/api/auth/${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...app, ...headers }, body: JSON.stringify(body) });
    const asked = await post("sign-in/email", { email, password: PASSWORD });
    expect(asked.headers.get("set-auth-token")).toBeNull();
    const step = { "X-Spine-Two-Factor-Step": asked.headers.get("X-Spine-Two-Factor-Step")! };
    expect(step["X-Spine-Two-Factor-Step"]).toMatch(/^2fa-/);

    expect(await (await post("two-factor/verify-totp", { code: phone.wrong() }, step)).json()).toMatchObject({ code: "INVALID_CODE" });
    // Changed on the way, or with another cookie tucked in behind it, it isn't a sign-in.
    const code = await phone.fresh();
    for (const forged of [`${step["X-Spine-Two-Factor-Step"].slice(0, -6)}AAAA%3D`, `${step["X-Spine-Two-Factor-Step"]}; spine.session_token=x`, "%FF", ""]) {
      expect(await (await post("two-factor/verify-totp", { code: phone.wrong() }, { "X-Spine-Two-Factor-Step": forged })).json(), forged).toMatchObject({ code: "INVALID_TWO_FACTOR_COOKIE" });
    }
    const typed = await post("two-factor/verify-totp", { code }, step);
    expect(typed.status).toBe(200);
    const token = typed.headers.get("set-auth-token")!;
    expect((await fetch(`${base}/users/me`, { headers: { Authorization: `Bearer ${token}` } })).status).toBe(200);
    // It's over: the same step can't be used again.
    expect((await post("two-factor/verify-backup-code", { code: recoveryCodes[1]! }, step)).status).toBe(401);
    // A browser is never given it.
    expect((await new Browser(base).signIn(email, PASSWORD)).headers.get("X-Spine-Two-Factor-Step")).toBeNull();
  });
});
