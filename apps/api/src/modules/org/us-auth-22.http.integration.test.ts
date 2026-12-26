import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDb, type Database } from "../../db/client";
import { agentConnections, auditLog, emailLog, member, oauthClient, session as sessionTable, twoFactor, user } from "../../db/schema";
import { turnOffTwoFactor } from "../../ops/turn-off-two-factor";
import { createTestApp, signUp, type TestApp } from "../../test-utils/test-app";
import { Browser, PASSWORD, turnOnTwoFactor, type Phone } from "../../test-utils/two-factor";

/** US-AUTH-22 (D-291) — requiring two-factor, and help for someone locked out. Requires local Postgres. */
describe("US-AUTH-22 · require two-factor, and help someone who's locked out (requires local Postgres)", () => {
  let testApp: TestApp;
  let db: Database;
  let orgId: string;
  const people: Record<string, { email: string; userId: string; memberId: string; browser: Browser }> = {};
  let ownersPhone: Phone;

  async function join(key: string, role: string, name: string) {
    const email = `us-auth-22-${key}-${randomUUID()}@example.com`;
    const person = await signUp(testApp.baseUrl, { email, password: PASSWORD, name });
    let memberId: string = randomUUID();
    if (key === "owner") {
      const [row] = await db.select().from(member).where(eq(member.userId, person.userId));
      memberId = row!.id;
      orgId = row!.organizationId;
    } else {
      await db.delete(member).where(eq(member.userId, person.userId));
      await db.insert(member).values({ id: memberId, organizationId: orgId, userId: person.userId, role, createdAt: new Date() });
      await db.update(sessionTable).set({ activeOrganizationId: orgId }).where(eq(sessionTable.userId, person.userId));
    }
    people[key] = { email, userId: person.userId, memberId, browser: new Browser(testApp.baseUrl, person.cookie) };
  }
  const as = (key: string) => people[key]!.browser;
  /** A connected agent of theirs; the answer reads why it ended. */
  async function agentOf(key: string) {
    const clientId = `us-auth-22-${randomUUID()}`;
    await db.insert(oauthClient).values({ id: clientId, clientId, redirectUris: ["http://localhost:47999/callback"] });
    const [row] = await db.insert(agentConnections).values({ orgId, userId: people[key]!.userId, oauthClientId: clientId, clientName: "Code Agent", clientHost: "localhost", verified: false, scopes: ["spine:read"] }).returning();
    return async () => (await db.select({ reason: agentConnections.endedReason }).from(agentConnections).where(eq(agentConnections.id, row!.id)))[0]!.reason;
  }
  const require = (requiredFor: string) => as("owner").call("PUT", "/org/sign-in-security", { requiredFor });

  beforeAll(async () => {
    testApp = await createTestApp();
    db = createDb(process.env.DATABASE_URL ?? "postgres://spine:spine@localhost:5432/spine");
    await join("owner", "owner", "Priya Raman");
    await join("other", "owner", "Arjun Mehta");
    await join("staff", "staff", "Sarah Mendes");
    await join("field", "field", "Marcus Webb");
  });
  afterAll(async () => {
    await testApp?.close();
    await db.delete(user).where(inArray(user.email, Object.values(people).map((p) => p.email)));
  });

  it("is Nobody to start with; only an Owner reads or changes it, after turning it on for themselves", async () => {
    expect((await as("owner").call("GET", "/org/sign-in-security")).body).toEqual({ requiredFor: "nobody" });
    for (const key of ["staff", "field"]) {
      expect((await as(key).call("GET", "/org/sign-in-security")).status).toBe(403);
      expect((await as(key).call("PUT", "/org/sign-in-security", { requiredFor: "everyone" })).status).toBe(403);
    }
    // Nor round it, through the settings every member can read.
    expect((await as("owner").call("PUT", "/org/settings/sign_in_security", { value: { requiredFor: "nobody" } })).status).toBe(403);
    expect((await as("staff").call("GET", "/org/settings/sign_in_security")).status).toBe(403);
    expect((await as("staff").call("GET", "/org/settings")).body).not.toHaveProperty("sign_in_security");

    expect(await require("everyone")).toMatchObject({ status: 409, body: { error: "TWO_FACTOR_NOT_ON" } });
    ({ phone: ownersPhone } = await turnOnTwoFactor(db, as("owner"), people.owner!.userId, PASSWORD));
    expect((await require("owners")).status).toBe(200);
    const [entry] = await db.select().from(auditLog).where(and(eq(auditLog.orgId, orgId), eq(auditLog.entityType, "sign_in_security")));
    expect(entry).toMatchObject({ actorUserId: people.owner!.userId, changes: [{ field: "Two-factor required for", from: "Nobody", to: "Owners" }] });
  });

  it("covers the roles it names, and holds back everything but setting it up", async () => {
    const held = async (key: string) => (await as(key).call("GET", "/users/me")).body?.error === "TWO_FACTOR_SETUP_REQUIRED";
    expect([await held("owner"), await held("other"), await held("staff"), await held("field")]).toEqual([false, true, false, false]);
    await require("owners_staff");
    expect([await held("other"), await held("staff"), await held("field")]).toEqual([true, true, false]);
    await require("everyone");
    expect([await held("staff"), await held("field")]).toEqual([true, true]);

    for (const [method, path] of [["GET", "/contacts"], ["GET", "/org/settings"], ["GET", "/invoices"], ["POST", "/contacts"], ["PUT", "/users/me"], ["PUT", "/users/me/password"]] as const) {
      const res = await as("staff").call(method, path, method === "GET" ? undefined : {});
      expect(res, `${method} ${path}`).toMatchObject({ status: 403, body: { error: "TWO_FACTOR_SETUP_REQUIRED" } });
    }
    expect((await as("staff").call("GET", "/org/members/me")).body).toMatchObject({ role: "staff", mustSetUpTwoFactor: true });
    expect((await as("staff").call("GET", "/users/me/two-factor")).body).toMatchObject({ enabled: false, required: true });
    // US-MOB-32: a field app that can't set it up is told to update.
    expect((await as("field").call("GET", "/users/me", undefined, { "X-Spine-Client-Version": "1.0.0" })).status).toBe(426);
    expect((await as("field").call("GET", "/users/me", undefined, { "X-Spine-Client-Version": "1.0.0", "X-Spine-Two-Factor": "1" })).status).toBe(403);
  });

  it("once it's on, everything opens, and it can be moved but not turned off", async () => {
    const agentEnded = await agentOf("staff");
    const { phone } = await turnOnTwoFactor(db, as("staff"), people.staff!.userId, PASSWORD);
    // An agent allowed before with the password alone connects again, with the code.
    expect(await agentEnded()).toBe("two_factor");
    expect((await as("staff").call("GET", "/users/me")).status).toBe(200);
    expect((await as("staff").call("GET", "/org/members/me")).body.mustSetUpTwoFactor).toBe(false);
    expect(await as("staff").call("POST", "/users/me/two-factor/turn-off", { password: PASSWORD, code: await phone.fresh() })).toMatchObject({ status: 409, body: { error: "TWO_FACTOR_REQUIRED" } });
    expect((await as("staff").call("POST", "/users/me/two-factor/setup", { password: PASSWORD, code: await phone.fresh() })).status).toBe(200);
  });

  it("Owners see who has it on; everyone else's list doesn't say", async () => {
    const rows = (await as("owner").call("GET", "/org/members")).body as { userId: string; twoFactorEnabled: boolean }[];
    const on = Object.fromEntries(rows.map((r) => [r.userId, r.twoFactorEnabled]));
    expect([on[people.owner!.userId], on[people.staff!.userId], on[people.field!.userId]]).toEqual([true, true, false]);
    expect((await as("staff").call("GET", "/org/members")).body[0]).not.toHaveProperty("twoFactorEnabled");
  });

  it("an Owner resets it for Staff with their own password and code: off, signed out everywhere, emailed and audited", async () => {
    await require("nobody");
    const path = `/org/members/${people.staff!.memberId}/reset-two-factor`;
    const staffId = people.staff!.userId;
    expect((await as("field").call("POST", path, { password: PASSWORD })).status).toBe(403);
    expect((await as("owner").call("POST", path, { password: "not-it-at-all", code: await ownersPhone.fresh() })).body.error).toBe("WRONG_PASSWORD");
    expect((await as("owner").call("POST", path, { password: PASSWORD })).body.error).toBe("CODE_NEEDED");
    expect((await as("owner").call("POST", path, { password: PASSWORD, code: ownersPhone.wrong() })).body.error).toBe("WRONG_CODE");
    expect(await as("staff").signedIn()).toBe(true);
    const agentEnded = await agentOf("staff");

    expect((await as("owner").call("POST", path, { password: PASSWORD, code: await ownersPhone.fresh() })).status).toBe(200);
    expect(await as("staff").signedIn()).toBe(false);
    expect(await agentEnded()).toBe("two_factor");
    expect(await db.select().from(twoFactor).where(eq(twoFactor.userId, staffId))).toHaveLength(0);
    const [entry] = await db.select().from(auditLog).where(and(eq(auditLog.entityId, staffId), eq(auditLog.action, "two_factor_reset")));
    expect(entry).toMatchObject({ actorUserId: people.owner!.userId, orgId });
    await vi.waitFor(async () => expect((await db.select().from(emailLog).where(eq(emailLog.toAddress, people.staff!.email))).map((e) => e.subject)).toContain("Your two-factor sign-in was reset"));
    expect((await as("staff").signIn(people.staff!.email, PASSWORD)).body.twoFactorRedirect).toBeUndefined();
    // Nothing left to reset.
    expect((await as("owner").call("POST", path, { password: PASSWORD, code: await ownersPhone.fresh() })).body.error).toBe("TWO_FACTOR_NOT_ON");
  });

  it("never the Primary Owner's, whatever role they're given", async () => {
    await db.update(member).set({ role: "staff" }).where(eq(member.id, people.owner!.memberId));
    try {
      const other = as("other");
      expect((await other.call("POST", `/org/members/${people.owner!.memberId}/reset-two-factor`, { password: PASSWORD })).status).toBe(403);
      expect((await other.call("PUT", `/org/members/${people.owner!.memberId}/password`, { newPassword: "harbor-Velvet-73-quill" })).status).toBe(403);
    } finally {
      await db.update(member).set({ role: "owner" }).where(eq(member.id, people.owner!.memberId));
    }
  });

  it("never another Owner's, nor your own", async () => {
    await turnOnTwoFactor(db, as("other"), people.other!.userId, PASSWORD);
    expect((await as("owner").call("POST", `/org/members/${people.other!.memberId}/reset-two-factor`, { password: PASSWORD, code: await ownersPhone.fresh() })).status).toBe(403);
    expect((await as("owner").call("POST", `/org/members/${people.owner!.memberId}/reset-two-factor`, { password: PASSWORD, code: await ownersPhone.fresh() })).status).toBe(400);
    expect((await as("other").call("GET", "/users/me/two-factor")).body.enabled).toBe(true);
  });

  it("the server's command turns it off by email: signed out, audited as the server's, emailed", async () => {
    const { email, userId } = people.other!;
    expect(await turnOffTwoFactor(db, "nobody-here@example.com")).toBe("no_account");
    const agentEnded = await agentOf("other");
    expect(await turnOffTwoFactor(db, ` ${email.toUpperCase()} `)).toBe("done");
    expect(await agentEnded()).toBe("two_factor");
    expect(await as("other").signedIn()).toBe(false);
    expect((await as("other").signIn(email, PASSWORD)).body.twoFactorRedirect).toBeUndefined();
    const [entry] = await db.select().from(auditLog).where(and(eq(auditLog.entityId, userId), eq(auditLog.action, "two_factor_reset")));
    expect(entry).toMatchObject({ actorUserId: null, orgId });
    expect((await db.select().from(emailLog).where(eq(emailLog.toAddress, email))).map((e) => e.subject)).toContain("Your two-factor sign-in was reset");
    expect(await turnOffTwoFactor(db, email)).toBe("not_on");
  });
});
