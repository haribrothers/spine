import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeEach, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Database } from "../../db/client";
import { auditLog, emailLog, idempotencyKeys, member, twoFactor, user, verification } from "../../db/schema";
import { createTestApp, signUp, type TestApp } from "../../test-utils/test-app";
import { Browser, PASSWORD, Phone, turnOnTwoFactor } from "../../test-utils/two-factor";

/** US-AUTH-20 (D-291) — turning two-factor on and off. Requires local Postgres. */
describe("US-AUTH-20 · turn on two-factor sign-in (requires local Postgres)", () => {
  let testApp: TestApp;
  let db: Database;
  const emails: string[] = [];
  let email: string;
  let userId: string;
  let me: Browser;

  beforeAll(async () => {
    testApp = await createTestApp();
    db = createDb(process.env.DATABASE_URL ?? "postgres://spine:spine@localhost:5432/spine");
  });
  beforeEach(async () => {
    email = `us-auth-20-${randomUUID()}@example.com`;
    emails.push(email);
    const person = await signUp(testApp.baseUrl, { email, password: PASSWORD, name: "Priya Raman" });
    userId = person.userId;
    me = new Browser(testApp.baseUrl, person.cookie);
  });
  afterAll(async () => {
    await testApp?.close();
    await db.delete(user).where(inArray(user.email, emails));
  });

  const events = async () => (await db.select({ action: auditLog.action }).from(auditLog).where(and(eq(auditLog.entityType, "user"), eq(auditLog.entityId, userId))).orderBy(auditLog.createdAt)).map((r) => r.action);
  const mails = async () => {
    for (let i = 0; i < 40; i++) {
      const rows = await db.select({ subject: emailLog.subject, kind: emailLog.kind }).from(emailLog).where(eq(emailLog.toAddress, email)).orderBy(emailLog.createdAt);
      if (rows.length) return rows;
      await new Promise((r) => setTimeout(r, 50));
    }
    return [];
  };

  it("needs the password, gives a QR code and the key, and is on only after a right code", async () => {
    expect((await me.call("POST", "/users/me/two-factor/setup", { password: "not-it-at-all" })).body).toMatchObject({ error: "WRONG_PASSWORD", field: "password" });
    const setup = await me.call("POST", "/users/me/two-factor/setup", { password: PASSWORD });
    expect(setup.status).toBe(200);
    expect(setup.body.key).toMatch(/^([A-Z2-7]{4} ){7}[A-Z2-7]{4}$/);
    expect(setup.body.uri).toContain(`secret=${setup.body.key.replaceAll(" ", "")}`);
    expect(setup.body.qr).toMatch(/^data:image\/png;base64,/);
    expect((await me.call("GET", "/users/me/two-factor")).body).toEqual({ enabled: false, since: null, recoveryCodesLeft: 0, required: false });

    const phone = new Phone(db, userId, setup.body.key.replaceAll(" ", ""));
    const wrong = await me.call("POST", "/users/me/two-factor/confirm", { code: phone.wrong() });
    expect(wrong.status).toBe(400);
    // A wrong clock looks the same as a wrong code, so the message always says to check it.
    expect(wrong.body).toMatchObject({ error: "WRONG_CODE", field: "code", message: expect.stringContaining("sets its time automatically") });
    expect((await me.call("GET", "/users/me")).body.twoFactorEnabled).toBe(false);
    // Signing in still needs only the password.
    expect((await new Browser(testApp.baseUrl).signIn(email, PASSWORD)).body.twoFactorRedirect).toBeUndefined();

    const done = await me.call("POST", "/users/me/two-factor/confirm", { code: phone.code() });
    expect(done.status).toBe(200);
    expect(new Set(done.body.recoveryCodes).size).toBe(10);
    expect((await me.call("GET", "/users/me/two-factor")).body).toMatchObject({ enabled: true, recoveryCodesLeft: 10, since: expect.any(String) });
    // The key is confirmed once.
    expect((await me.call("POST", "/users/me/two-factor/confirm", { code: phone.code() })).body.error).toBe("SETUP_ENDED");
  });

  it("signs out the other devices, web and phone, and carries on here", async () => {
    const web = new Browser(testApp.baseUrl);
    await web.signIn(email, PASSWORD);
    const app = await new Browser(testApp.baseUrl).signIn(email, PASSWORD);
    const bearer = { Authorization: `Bearer ${app.headers.get("set-auth-token")}` };
    expect((await new Browser(testApp.baseUrl).call("GET", "/users/me", undefined, bearer)).status).toBe(200);

    await turnOnTwoFactor(db, me, userId, PASSWORD);
    expect(await web.signedIn()).toBe(false);
    expect((await new Browser(testApp.baseUrl).call("GET", "/users/me", undefined, bearer)).status).toBe(401);
    expect(await me.signedIn()).toBe(true);
  });

  it("new recovery codes and turning off need the password and a code; new codes replace the old", async () => {
    const { phone, recoveryCodes } = await turnOnTwoFactor(db, me, userId, PASSWORD);
    for (const path of ["recovery-codes", "turn-off"]) {
      expect((await me.call("POST", `/users/me/two-factor/${path}`, { password: PASSWORD })).status, path).toBe(400);
      expect((await me.call("POST", `/users/me/two-factor/${path}`, { password: "not-it-at-all", code: await phone.fresh() })).body.error, path).toBe("WRONG_PASSWORD");
      expect((await me.call("POST", `/users/me/two-factor/${path}`, { password: PASSWORD, code: phone.wrong() })).body.error, path).toBe("WRONG_CODE");
    }
    const made = await me.call("POST", "/users/me/two-factor/recovery-codes", { password: PASSWORD, code: await phone.fresh() });
    expect(made.body.recoveryCodes).toHaveLength(10);
    expect(made.body.recoveryCodes).not.toEqual(recoveryCodes);
    // An old one no longer works; a new one does, instead of a code.
    expect((await me.call("POST", "/users/me/two-factor/turn-off", { password: PASSWORD, code: recoveryCodes[0] })).body.error).toBe("WRONG_CODE");
    expect((await me.call("POST", "/users/me/two-factor/turn-off", { password: PASSWORD, code: made.body.recoveryCodes[0].toUpperCase() })).status).toBe(200);
    expect(await db.select().from(twoFactor).where(eq(twoFactor.userId, userId))).toHaveLength(0);
    expect((await new Browser(testApp.baseUrl).signIn(email, PASSWORD)).body.twoFactorRedirect).toBeUndefined();
  });

  it("moving to another phone needs a code from the old one, then only the new one works", async () => {
    const { phone, recoveryCodes } = await turnOnTwoFactor(db, me, userId, PASSWORD);
    expect((await me.call("POST", "/users/me/two-factor/setup", { password: PASSWORD })).body.error).toBe("CODE_NEEDED");
    const setup = await me.call("POST", "/users/me/two-factor/setup", { password: PASSWORD, code: await phone.fresh() });
    const next = new Phone(db, userId, setup.body.key.replaceAll(" ", ""));
    // Until the new phone's first code, the old one still signs them in.
    const other = new Browser(testApp.baseUrl);
    await other.signIn(email, PASSWORD);
    expect((await other.typeCode(await phone.fresh())).status).toBe(200);

    expect((await me.call("POST", "/users/me/two-factor/confirm", { code: next.code() })).status).toBe(200);
    const again = new Browser(testApp.baseUrl);
    await again.signIn(email, PASSWORD);
    expect((await again.typeCode(phone.code())).status).toBe(401);
    expect((await again.typeRecoveryCode(recoveryCodes[0]!)).status).toBe(401);
    expect((await again.typeCode(await next.fresh())).status).toBe(200);
    expect(await events()).toEqual(["two_factor_on", "two_factor_moved"]);
  });

  it("is audited and emailed each time, and no code or key is ever written down", async () => {
    const setup = await me.call("POST", "/users/me/two-factor/setup", { password: PASSWORD });
    const phone = new Phone(db, userId, setup.body.key.replaceAll(" ", ""));
    const { body } = await me.call("POST", "/users/me/two-factor/confirm", { code: phone.code() });
    expect((await mails())[0]).toEqual({ subject: "Two-factor sign-in is on", kind: "two_factor" });
    await me.call("POST", "/users/me/two-factor/recovery-codes", { password: PASSWORD, code: body.recoveryCodes[0] });
    await me.call("POST", "/users/me/two-factor/turn-off", { password: PASSWORD, code: await phone.fresh() });
    expect(await events()).toEqual(["two_factor_on", "recovery_code_used", "recovery_codes_made", "two_factor_off"]);

    // Encrypted where they're kept, and left out of the audit log, the email log and stored answers.
    const [{ orgId }] = (await db.select({ orgId: member.organizationId }).from(member).where(eq(member.userId, userId))) as [{ orgId: string }];
    const written = JSON.stringify([
      await db.select().from(auditLog).where(eq(auditLog.orgId, orgId)),
      await db.select().from(emailLog).where(eq(emailLog.toAddress, email)),
      await db.select().from(idempotencyKeys).where(eq(idempotencyKeys.userId, userId)),
      await db.select().from(verification),
      await db.select().from(twoFactor),
    ]);
    for (const secret of [phone.key, setup.body.key, ...body.recoveryCodes]) expect(written).not.toContain(secret);
  });

  it("the same Idempotency-Key never turns it on twice, nor shows the answer again", async () => {
    const key = { "Idempotency-Key": randomUUID() };
    const first = await me.call("POST", "/users/me/two-factor/setup", { password: PASSWORD }, key);
    expect(first.status).toBe(200);
    const again = await me.call("POST", "/users/me/two-factor/setup", { password: PASSWORD }, key);
    expect(again.status).toBe(409);
    expect(JSON.stringify(again.body)).not.toContain(first.body.key);
  });
});
