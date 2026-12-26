import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDb, type Database } from "../../db/client";
import { member, session as sessionTable, twoFactor, user } from "../../db/schema";
import { createTestApp, signUp, type TestApp } from "../../test-utils/test-app";
import { Browser, PASSWORD, turnOnTwoFactor } from "../../test-utils/two-factor";

const NEW_PASSWORD = "harbor-Velvet-73-quill";

/** US-AUTH-23 (D-291) — a code with the password for the biggest actions. Requires local Postgres. */
describe("US-AUTH-23 · confirm the biggest actions with a code (requires local Postgres)", () => {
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
  const newPerson = async (name: string) => {
    const address = `us-auth-23-${randomUUID()}@example.com`;
    emails.push(address);
    return { address, ...(await signUp(testApp.baseUrl, { email: address, password: PASSWORD, name })) };
  };
  beforeEach(async () => {
    const person = await newPerson("Priya Raman");
    email = person.address;
    userId = person.userId;
    me = new Browser(testApp.baseUrl, person.cookie);
  });
  afterAll(async () => {
    await testApp?.close();
    await db.delete(user).where(inArray(user.email, emails));
  });

  async function otherOwner() {
    const [mine] = await db.select().from(member).where(eq(member.userId, userId));
    const other = await newPerson("Arjun Mehta");
    await db.delete(member).where(eq(member.userId, other.userId));
    const id = randomUUID();
    await db.insert(member).values({ id, organizationId: mine!.organizationId, userId: other.userId, role: "owner", createdAt: new Date() });
    await db.update(sessionTable).set({ activeOrganizationId: mine!.organizationId }).where(eq(sessionTable.userId, other.userId));
    return id;
  }
  const isPrimary = async () => (await me.call("GET", "/org/members/me")).body.isPrimaryOwner as boolean;

  it("changing the password: refused without a code or with a wrong one, and nothing changes", async () => {
    const { phone } = await turnOnTwoFactor(db, me, userId, PASSWORD);
    const change = (code?: string, currentPassword = PASSWORD, newPassword = NEW_PASSWORD) => me.call("PUT", "/users/me/password", { currentPassword, newPassword, code });
    expect((await change()).body).toMatchObject({ error: "CODE_NEEDED", field: "code" });
    expect((await change(phone.wrong())).body).toMatchObject({ error: "WRONG_CODE", field: "code" });
    const code = await phone.fresh();
    // These refuse before the code is used up, so the same one still works after.
    expect((await change(code, "not-it-at-all")).body).toMatchObject({ error: "WRONG_PASSWORD", field: "currentPassword" });
    expect((await change(code, PASSWORD, "password123")).body.error).toBe("PASSWORD_TOO_COMMON");
    expect((await new Browser(testApp.baseUrl).signIn(email, PASSWORD)).status).toBe(200);
    expect((await change(code)).status).toBe(200);
    expect((await new Browser(testApp.baseUrl).signIn(email, PASSWORD)).status).toBe(401);
    // And it's used up now.
    expect((await change(code, NEW_PASSWORD, PASSWORD)).body.error).toBe("USED_CODE");
  });

  it("changing the sign-in email", async () => {
    const { phone, recoveryCodes } = await turnOnTwoFactor(db, me, userId, PASSWORD);
    const newEmail = `us-auth-23-${randomUUID()}@example.com`;
    emails.push(newEmail);
    expect((await me.call("PUT", "/users/me/email", { newEmail, currentPassword: PASSWORD })).body.error).toBe("CODE_NEEDED");
    expect((await me.call("PUT", "/users/me/email", { newEmail, currentPassword: PASSWORD, code: phone.wrong() })).body.error).toBe("WRONG_CODE");
    expect((await me.call("PUT", "/users/me/email", { newEmail, currentPassword: PASSWORD, code: recoveryCodes[0] })).body.email).toBe(newEmail);
  });

  it("transferring primary ownership asks for the password and a code", async () => {
    const { phone } = await turnOnTwoFactor(db, me, userId, PASSWORD);
    const newPrimaryOwnerMemberId = await otherOwner();
    const transfer = (extra: object) => me.call("POST", "/org/members/transfer-primary-owner", { newPrimaryOwnerMemberId, ...extra });
    expect((await transfer({})).body.error).toBe("PASSWORD_NEEDED");
    expect((await transfer({ password: PASSWORD })).body.error).toBe("CODE_NEEDED");
    expect((await transfer({ password: "not-it-at-all", code: await phone.fresh() })).body.error).toBe("WRONG_PASSWORD");
    expect(await isPrimary()).toBe(true);
    expect((await transfer({ password: PASSWORD, code: await phone.fresh() })).body).toEqual({ transferred: true });
    expect(await isPrimary()).toBe(false);
  });

  it("with two-factor off, nothing changes from before", async () => {
    const newPrimaryOwnerMemberId = await otherOwner();
    expect((await me.call("PUT", "/users/me/password", { currentPassword: PASSWORD, newPassword: NEW_PASSWORD })).status).toBe(200);
    const newEmail = `us-auth-23-${randomUUID()}@example.com`;
    emails.push(newEmail);
    expect((await me.call("PUT", "/users/me/email", { newEmail, currentPassword: NEW_PASSWORD })).status).toBe(200);
    expect((await me.call("POST", "/org/members/transfer-primary-owner", { newPrimaryOwnerMemberId })).body).toEqual({ transferred: true });
  });

  it("five wrong passwords in 15 minutes, then a wait, whether two-factor is on or not", async () => {
    const newEmail = `us-auth-23-${randomUUID()}@example.com`;
    const wrong = "not-it-at-all";
    for (let i = 0; i < 3; i++) expect((await me.call("PUT", "/users/me/email", { newEmail, currentPassword: wrong })).body).toMatchObject({ error: "WRONG_PASSWORD", field: "currentPassword" });
    for (let i = 0; i < 2; i++) expect((await me.call("PUT", "/users/me/password", { currentPassword: wrong, newPassword: NEW_PASSWORD })).body).toMatchObject({ error: "WRONG_PASSWORD", field: "currentPassword" });
    expect(await me.call("PUT", "/users/me/password", { currentPassword: PASSWORD, newPassword: NEW_PASSWORD })).toMatchObject({ status: 429, body: { error: "TOO_MANY_PASSWORDS" } });
  });

  it("someone else's wrong codes at sign-in don't stop the person who's signed in", async () => {
    const { phone } = await turnOnTwoFactor(db, me, userId, PASSWORD);
    await db.update(twoFactor).set({ lockedUntil: new Date(Date.now() + 10 * 60_000) }).where(eq(twoFactor.userId, userId));
    expect((await me.call("PUT", "/users/me/password", { currentPassword: PASSWORD, newPassword: NEW_PASSWORD, code: await phone.fresh() })).status).toBe(200);
  });

  it("five wrong codes in 15 minutes, then a wait, whichever action they're for", async () => {
    const { phone } = await turnOnTwoFactor(db, me, userId, PASSWORD);
    const change = (code: string) => me.call("PUT", "/users/me/password", { currentPassword: PASSWORD, newPassword: NEW_PASSWORD, code });
    for (let i = 0; i < 5; i++) expect((await change(phone.wrong())).status).toBe(400);
    expect(await change(await phone.fresh())).toMatchObject({ status: 429, body: { error: "TOO_MANY_CODES", field: "code" } });
    expect((await me.call("POST", "/users/me/two-factor/turn-off", { password: PASSWORD, code: await phone.fresh() })).status).toBe(429);
  });
});
