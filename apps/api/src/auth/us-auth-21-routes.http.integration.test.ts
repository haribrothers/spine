import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Database } from "../db/client";
import { invitation, member, organization, user } from "../db/schema";
import { createTestApp, signUp, type TestApp } from "../test-utils/test-app";
import { auth } from "./auth";
import { OPEN_AUTH_ROUTES } from "./open-routes";

/**
 * US-AUTH-21 (D-291) — Better Auth serves many more routes than Spine uses,
 * and they don't pass through Spine's own checks: with an Owner's session
 * alone, some would delete the business, change anyone's role or invite
 * another Owner. Requires local Postgres.
 */
describe("US-AUTH-21 · only the sign-in routes Spine uses are served (requires local Postgres)", () => {
  let testApp: TestApp;
  let db: Database;
  let cookie: string;
  let orgId: string;
  const email = `us-auth-21-routes-${randomUUID()}@example.com`;
  const post = (path: string, body: unknown) =>
    fetch(`${testApp.baseUrl}/api/auth${path}`, { method: "POST", headers: { cookie, "Content-Type": "application/json", Origin: process.env.APP_URL ?? "http://localhost:3000" }, body: JSON.stringify(body) });

  beforeAll(async () => {
    testApp = await createTestApp();
    db = createDb(process.env.DATABASE_URL!);
    ({ cookie } = await signUp(testApp.baseUrl, { email, password: "Harbour-view-2026", name: "Priya Raman" }));
    [{ orgId }] = (await db.select({ orgId: member.organizationId }).from(member).innerJoin(user, eq(user.id, member.userId)).where(eq(user.email, email))) as [{ orgId: string }];
  }, 60_000);

  afterAll(async () => {
    await testApp?.close();
    await db.delete(organization).where(eq(organization.id, orgId));
    await db.delete(user).where(inArray(user.email, [email]));
  });

  it("an Owner's session can't delete the business, invite an Owner or change a role through them", async () => {
    const [me] = await db.select({ id: member.id }).from(member).where(eq(member.organizationId, orgId));
    const invited = `us-auth-21-invited-${randomUUID()}@example.com`;
    expect((await post("/organization/invite-member", { email: invited, role: "owner", organizationId: orgId })).status).toBe(404);
    expect(await db.select().from(invitation).where(eq(invitation.email, invited))).toEqual([]);
    expect((await post("/organization/update-member-role", { memberId: me!.id, role: ["owner", "field"], organizationId: orgId })).status).toBe(404);
    expect((await db.select({ role: member.role }).from(member).where(eq(member.id, me!.id)))[0]!.role).toBe("owner");
    expect((await post("/organization/delete", { organizationId: orgId })).status).toBe(404);
    expect(await db.select({ id: organization.id }).from(organization).where(and(eq(organization.id, orgId)))).toHaveLength(1);
  });

  it("every other route is closed, including any a later version of Better Auth adds", async () => {
    const routes = Object.values(auth.api as Record<string, { path?: string; options?: { method?: string | string[] } }>).flatMap((e) => (e.path ? [{ path: e.path, methods: [e.options?.method ?? "GET"].flat() }] : []));
    expect(routes.length).toBeGreaterThan(80);
    // A name here that Better Auth doesn't serve is a typo or a route it renamed.
    expect([...OPEN_AUTH_ROUTES].filter((path) => !routes.some((r) => r.path === path))).toEqual([]);
    const answered: string[] = [];
    for (const { path, methods } of routes.filter((r) => !OPEN_AUTH_ROUTES.has(r.path))) {
      for (const method of methods) {
        const res = await fetch(`${testApp.baseUrl}/api/auth${path.replace(/:\w+/g, "x")}`, { method, redirect: "manual", headers: { cookie, "Content-Type": "application/json" }, body: method === "GET" ? undefined : "{}" });
        if (res.status !== 404) answered.push(`${method} ${path} ${res.status}`);
      }
    }
    expect(answered).toEqual([]);
  });

  it("everything an agent is told to use is open", async () => {
    const at = async (path: string) => (await (await fetch(`${testApp.baseUrl}${path}`)).json()) as Record<string, unknown>;
    const { authorization_servers } = (await at("/.well-known/oauth-protected-resource/mcp")) as { authorization_servers: string[] };
    const told = await at(`/.well-known/oauth-authorization-server${new URL(authorization_servers[0]!).pathname}`);
    const paths = Object.entries(told).flatMap(([key, value]) => (/(_endpoint|_uri)$/.test(key) && typeof value === "string" ? [new URL(value).pathname.replace("/api/auth", "")] : []));
    expect(paths).toEqual(expect.arrayContaining(["/oauth2/authorize", "/oauth2/token", "/oauth2/register"]));
    expect(paths.filter((path) => !OPEN_AUTH_ROUTES.has(path))).toEqual([]);
  });
});
