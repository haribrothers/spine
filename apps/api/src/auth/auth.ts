import { randomUUID } from "node:crypto";
import { Logger } from "@nestjs/common";
import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware, getIP, getSessionFromCtx } from "better-auth/api";
import { isCommonPassword, linkInUse, linkUploadFirst, PASSWORD_TOO_COMMON_MESSAGE } from "@spine/shared";
import { assertLinkable } from "../modules/files/files.service";
import { assertSignupAllowed, claimDemoBusiness } from "./signup-policy";
import { RESET_TOKEN_TTL_SECONDS, RESET_TOO_MANY_MESSAGE, SlidingWindowLimiter, resetIpLimiter, sendResetPasswordEmail } from "./password-reset";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { bearer } from "better-auth/plugins/bearer";
import { jwt } from "better-auth/plugins/jwt";
import { organization } from "better-auth/plugins/organization";
import { mcp } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
import { AGENT_SCOPES, AGENT_SUPPORTED_SCOPES, agentsOffMessage } from "@spine/shared";
import { fetchClientMetadataResource } from "../modules/agents/client-metadata-fetch";
import { endAgentConnections, recordAgentConnection } from "../modules/agents/agent-connections";
import { moduleOn } from "../common/modules";
import { mcpAvailable, mcpUrl } from "../modules/agents/mcp-url";
import { and, desc, eq, gt } from "drizzle-orm";
import { createDb } from "../db/client";
import {
  invitation as invitationTable,
  member,
  organization as organizationTable,
  session as sessionTable,
  user as userTable,
} from "../db/schema";
import { EmailService } from "../modules/email/email.service";
import { loadEmailBrand } from "../modules/email/email-brand";
import { appUrl, renderEmail } from "../modules/email/email-layout";
import { applyInvitationTeams } from "./invitation-teams";
import { invitationEmail } from "../modules/email/email-templates";
import { seedChartOfAccounts } from "../db/seed/chart-of-accounts";
import { seedDefaultTeam } from "../db/seed/default-team";
import { seedLeadStages } from "../db/seed/lead-stages";
import { accessControl, fieldRole, ownerRole, staffRole } from "./access-control";
import { hashPassword, verifyPassword } from "./password";
import { spineLogger } from "../common/logging/spine-logger";
import { CLIENT_IP_HEADER } from "../common/trust-proxy";
import { sameLocalOrigin } from "./local-origins";
import { OPEN_AUTH_ROUTES } from "./open-routes";
import { twoFactorPlugins } from "./two-factor/plugin";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("DATABASE_URL is required");
}

const db = createDb(databaseUrl);
const authLogger = new Logger("Auth");
/** US-MCP-03 — agents registering themselves (DCR): 20 an hour per IP. */
const registerIpLimiter = new SlidingWindowLimiter({ max: 20, windowMs: 60 * 60_000 });

/** The business someone last joined, for what's recorded and emailed before they have a session. */
async function newestOrg(userId: string): Promise<string | null> {
  const [membership] = await db.select({ orgId: member.organizationId }).from(member).where(eq(member.userId, userId)).orderBy(desc(member.createdAt)).limit(1);
  return membership?.orgId ?? null;
}

/**
 * Cookie sessions for web, a Bearer-sent session token for mobile — see
 * the `bearer()` plugin's own doc comment below for why this is the
 * `bearer` plugin, not the `jwt` plugin, despite docs/archive/spine-prd.md §5's
 * original "JWT for mobile" phrasing (a real design correction made
 * during Phase 5's mobile-auth build, not the original plan). The
 * organization plugin is what makes membership/role per-org (§2.1); `jwt()`
 * stays configured for future third-party/external JWKS-verification needs,
 * unrelated to how this API's own AuthGuard authenticates mobile's requests.
 */
export const auth = betterAuth({
  database: drizzleAdapter(db, { provider: "pg" }),
  // `baseURL` is where Better Auth's own handler is reachable (this API
  // process, mounted at basePath "/api/auth" by @thallesp/nestjs-better-auth
  // — see main.ts for the port). It is NOT the web app's origin — APP_URL is
  // used below only as the CORS-allowed origin, i.e. where browser requests
  // originate from, which is a different concern.
  // US-OPS-01: only the origin. Better Auth takes its route prefix from this address's path, and
  // behind Caddy API_URL is `<address>/api` while sign-in lives at `<address>/api/auth` — the same
  // path the API sees, since Caddy passes /api/auth/* through unchanged (docker/Caddyfile).
  baseURL: new URL(process.env.API_URL ?? `http://localhost:${process.env.PORT ?? 4000}`).origin,
  secret: process.env.AUTH_SECRET,
  // US-OPS-07: Better Auth's own messages go through the API's logger, redacted and with the request id.
  logger: {
    log: (level, message, ...args) => {
      const text = [message, ...args.map((a) => (a instanceof Error ? a.message : typeof a === "string" ? a : JSON.stringify(a)))].join(" ");
      if (level === "error") spineLogger.error(text, "BetterAuth");
      else if (level === "warn") spineLogger.warn(text, "BetterAuth");
      else if (level === "debug") spineLogger.debug(text, "BetterAuth");
      else spineLogger.log(text, "BetterAuth");
    },
  },
  // D-279: APP_URL, and the local address a request came to (any address on
  // Spine's port: localhost, this machine's IP), never another site's.
  trustedOrigins: (request) => [...(process.env.APP_URL ? [process.env.APP_URL] : []), ...sameLocalOrigin(request)],
  emailAndPassword: {
    enabled: true,
    password: {
      hash: hashPassword,
      verify: verifyPassword,
    },
    // US-AUTH-09/10 — reset by emailed link. One use, one hour, and a
    // successful reset signs the account out everywhere else.
    sendResetPassword: async ({ user, token }) => {
      const orgId = await newestOrg(user.id);
      await sendResetPasswordEmail({ user, token }, orgId ? await loadEmailBrand(db, orgId) : undefined, { db, orgId });
    },
    resetPasswordTokenExpiresIn: RESET_TOKEN_TTL_SECONDS,
    revokeSessionsOnPasswordReset: true,
    // US-TEAM-24 — a password chosen through a reset link is their own: no "choose your own" step after it.
    onPasswordReset: async ({ user: resetUser }) => {
      await db.update(userTable).set({ mustChangePassword: false }).where(eq(userTable.id, resetUser.id));
      // US-MCP-03 (D-258): a reset ends every agent connection too; they connect again.
      await endAgentConnections(db, { userId: resetUser.id, reason: "password_reset", actorUserId: resetUser.id });
    },
  },
  hooks: {
    /**
     * US-AUTH-09 — reset requests are limited per IP here (Better Auth's own
     * rate limiter is off outside production and would also throttle
     * sign-in); the per-email limit lives in `sendResetPasswordEmail`.
     */
    before: createAuthMiddleware(async (ctx) => {
      // US-AUTH-21: over HTTP, only the routes Spine uses.
      if (ctx.request && !OPEN_AUTH_ROUTES.has(ctx.path)) throw new APIError("NOT_FOUND");
      // US-MCP-03 (D-258): agents registering themselves are limited per IP.
      if (ctx.path === "/oauth2/register") {
        const ip = (ctx.request && getIP(ctx.request, ctx.context.options)) || "unknown";
        if (!registerIpLimiter.hit(ip)) throw new APIError("TOO_MANY_REQUESTS", { message: "Too many agents registered from this network. Try again later." });
      }
      // US-MCP-03: Allow only while connected agents are on, and only for an active member.
      if (ctx.path === "/oauth2/consent" && ctx.body?.accept === true) {
        const current = await getSessionFromCtx(ctx);
        const orgId = (current?.session as { activeOrganizationId?: string | null } | undefined)?.activeOrganizationId;
        if (!current || !orgId) throw new APIError("UNAUTHORIZED", { message: "Sign in to Spine to connect an agent." });
        const [membership] = await db.select({ isActive: member.isActive }).from(member).where(and(eq(member.userId, current.user.id), eq(member.organizationId, orgId)));
        if (!membership?.isActive) throw new APIError("FORBIDDEN", { message: "Your access to this business was removed." });
        if (!(await moduleOn(db, orgId, "agents"))) throw new APIError("FORBIDDEN", { message: agentsOffMessage((await loadEmailBrand(db, orgId)).name), code: "MODULE_OFF" });
      }
      // US-AUTH-15 (D-207): the most common passwords are refused wherever one is chosen.
      const chosen = ctx.path === "/sign-up/email" ? ctx.body?.password : ctx.path === "/reset-password" || ctx.path === "/change-password" ? ctx.body?.newPassword : undefined;
      if (typeof chosen === "string" && isCommonPassword(chosen)) {
        throw new APIError("BAD_REQUEST", { message: PASSWORD_TOO_COMMON_MESSAGE, code: "PASSWORD_TOO_COMMON" });
      }
      // D-250: a profile photo that's a Spine file must be the person's own upload that nothing else uses —
      // avatars are read by everyone in the organisation, so it can't be a way to read someone else's file.
      if (ctx.path === "/update-user" && typeof ctx.body?.image === "string") {
        const fileId = /\/files\/([0-9a-f-]{36})/i.exec(ctx.body.image)?.[1];
        if (fileId) {
          const current = await getSessionFromCtx(ctx);
          if (current && current.user.image !== ctx.body.image) {
            const orgId = (current.session as { activeOrganizationId?: string | null }).activeOrganizationId;
            if (!orgId) throw new APIError("BAD_REQUEST", { message: linkUploadFirst("photo") });
            try {
              await assertLinkable(db, orgId, current.user.id, fileId, { uploadFirst: linkUploadFirst("photo"), inUse: linkInUse("photo") });
            } catch (err) {
              throw new APIError("BAD_REQUEST", { message: err instanceof Error ? err.message : linkUploadFirst("photo") });
            }
          }
        }
      }
      if (ctx.path !== "/request-password-reset") return;
      const ip = (ctx.request && getIP(ctx.request, ctx.context.options)) || "unknown";
      if (!resetIpLimiter.hit(ip)) throw new APIError("TOO_MANY_REQUESTS", { message: RESET_TOO_MANY_MESSAGE });
    }),
    /** US-MCP-03 (D-258) — once a person presses Allow, their connection to the agent is recorded (and audited). */
    after: createAuthMiddleware(async (ctx) => {
      if (ctx.path !== "/oauth2/consent" || ctx.body?.accept !== true || typeof ctx.body?.oauth_query !== "string") return;
      const clientId = new URLSearchParams(ctx.body.oauth_query).get("client_id");
      const current = await getSessionFromCtx(ctx);
      const orgId = (current?.session as { activeOrganizationId?: string | null } | undefined)?.activeOrganizationId;
      if (!clientId || !current || !orgId) return;
      await recordAgentConnection(db, { userId: current.user.id, orgId, clientId });
    }),
  },
  // US-AUTH-21: the visitor's address as the API works it out, so the limits on tries count per visitor
  // behind any number of proxies. Better Auth's own reading gives up when there are two.
  advanced: { ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] } },
  /**
   * Explicit, not Better Auth's undocumented defaults (7-day expiresIn /
   * 1-day updateAge) — Phase 5 (Mobile) needs "log in once, stay logged
   * in" (S-11.1) to be a real, intentional value rather than an implicit
   * one nobody chose. There is no per-client-type session config in Better
   * Auth (confirmed against @better-auth/core's init-options.d.mts before
   * assuming otherwise) — web and the Expo app share this one setting.
   * 30 days with a 7-day rolling refresh means any session used at least
   * once a week never actually expires (each use resets the clock), which
   * covers a field crew's realistic weekly-or-more usage pattern without
   * an unboundedly long session on a device that's lost or reassigned.
   * Mobile sends this session's own token directly as a Bearer header on
   * every request (via the `bearer()` plugin below, persisted through
   * `expo-secure-store` by `expoClient`) rather than minting a separate
   * short-lived token per request — only a session that's actually
   * expired or revoked forces mobile back to a real login screen. See
   * CHANGELOG's Phase 5 Stage 4 entry for the full auth-flow design.
   */
  session: {
    expiresIn: 60 * 60 * 24 * 30,
    updateAge: 60 * 60 * 24 * 7,
  },
  plugins: [
    // US-AUTH-21 (D-291): first, so that by the time `bearer` hands over a session's token or `mcp` carries on
    // an agent's sign-in, the session the password made has been taken back.
    ...twoFactorPlugins(db, newestOrg),
    organization({
      ac: accessControl,
      roles: {
        owner: ownerRole,
        staff: staffRole,
        field: fieldRole,
      },
      creatorRole: "owner",
      // The only path to a new org is signup (via the hook below), which
      // calls auth.api.createOrganization server-side — that bypasses this
      // flag, which only gates the public /organization/create endpoint.
      // Invited members join an existing org; nobody self-serves a second
      // one in v1.
      allowUserToCreateOrganization: false,
      // US-SET-35 is the only way to delete the business.
      disableOrganizationDeletion: true,
      /**
       * Without this, POST /org/invitations (InvitationsController, wrapping
       * auth.api.createInvitation) still creates the `invitation` row but
       * the plugin silently skips sending anything — no error, no log, just
       * a real invite an invitee never learns about. `EmailService` is a
       * plain class with no DI dependencies (only reads process.env
       * internally, same as this file's own `createDb` usage), so it's
       * constructed directly here rather than injected — this module lives
       * outside Nest's DI graph entirely.
       *
       * Better Auth does not generate the accept-invitation URL itself (see
       * this option's own doc comment in node_modules) — id is the
       * invitation's own id, used to build the link to the web app's
       * accept-invite page, which calls auth.api.acceptInvitation with it.
       */
      sendInvitationEmail: async (data) => {
        const emailService = new EmailService(db);
        const acceptUrl = appUrl(`/accept-invite/${data.id}`);
        // US-NTF-11: the business name from the business profile, not the
        // organisation row ("<Owner>'s Organisation" until US-TEAM-15).
        const brand = await loadEmailBrand(db, data.organization.id);
        const template = invitationEmail({ businessName: brand.name, inviterName: data.inviter.user.name, role: data.role, acceptUrl });
        // US-SET-27 (D-220): recorded in the email log, sent or not.
        const log = { orgId: data.organization.id, kind: "invitation" as const, userId: data.inviter.user.id };
        if (!emailService.isConfigured()) {
          await emailService.recordNotSent(log, data.email, template.subject);
          return;
        }
        const email = renderEmail(brand, template.content);
        await emailService.send({
          to: data.email,
          fromName: brand.name,
          subject: template.subject,
          text: email.text,
          html: email.html,
          attachments: email.attachments,
          log,
        });
      },
      organizationHooks: {
        // US-ONB-35 — the demo's invites can't be accepted, whoever holds the link.
        beforeAcceptInvitation: async ({ invitation }) => {
          const [row] = await db.select({ isDemo: invitationTable.isDemo }).from(invitationTable).where(eq(invitationTable.id, invitation.id));
          if (row?.isDemo) throw new APIError("FORBIDDEN", { message: "This invitation can't be used. Ask whoever invited you to send a new one." });
        },
        // US-TEAM-21 — a Staff invite joins its Teams the moment it's accepted.
        afterAcceptInvitation: async ({ invitation, member: joined, organization }) => {
          await applyInvitationTeams(db, { invitationId: invitation.id, memberId: joined.id, role: joined.role, orgId: organization.id });
        },
      },
    }),
    jwt({
      jwt: {
        expirationTime: "15m",
      },
    }),
    /**
     * Phase 5 (Mobile) — corrects a real design gap found while building
     * mobile's auth flow: `@thallesp/nestjs-better-auth`'s `AuthGuard`
     * forwards every request header (including `Authorization`) into
     * `auth.api.getSession(...)`, but that only ever resolves a COOKIE or
     * (with this plugin) a raw session token sent as `Authorization:
     * Bearer <session token>` — it never verifies a `jwt()`-minted JWT.
     * The two plugins solve different problems: `jwt()` above issues
     * short-lived, JWKS-verifiable tokens for a THIRD PARTY to verify
     * independently (no round-trip to this API); `bearer()` here is the
     * standard "send the session over a header instead of a cookie"
     * mechanism RN needs since it has no cookie jar. Mobile's own auth
     * client (`apps/mobile/src/lib/auth/auth-client.ts`) sends the
     * session token `expoClient` already persists via `expo-secure-store`
     * as this Bearer value — no separate JWT-minting round trip per
     * request. See CHANGELOG's Phase 5 Stage 4 entry for the full
     * corrected auth-flow design and how this was discovered (a live
     * 401 against a real endpoint, not a typecheck).
     */
    bearer(),
    /**
     * US-MCP-03 (D-257, D-258) — AI agents sign in as a person through
     * OAuth 2.1: Better Auth's MCP authorization server (authorization code +
     * PKCE S256, `resource` bound to the MCP address, RFC 9728 metadata) with
     * Client ID Metadata Documents preferred and dynamic registration kept for
     * agents that don't do CIMD. Access tokens are 15-minute JWTs; `/mcp`
     * also checks the connection, the member and the module on every call.
     * Only on an https (or localhost) address — OAuth 2.1 allows nothing else.
     */
    ...(mcpAvailable()
      ? [
          mcp({
            resource: mcpUrl(),
            loginPage: appUrl("/login"),
            consentPage: appUrl("/oauth/consent"),
            scopes: [...AGENT_SUPPORTED_SCOPES],
            accessTokenExpiresIn: 15 * 60,
            allowDynamicClientRegistration: true,
            allowUnauthenticatedClientRegistration: true,
            clientRegistrationDefaultScopes: [AGENT_SCOPES.read, AGENT_SCOPES.draft, "offline_access"],
            clientRegistrationAllowedScopes: [...AGENT_SUPPORTED_SCOPES],
            // Local agents (Claude Code, Cursor) are native apps that come back to http://localhost:<port> (RFC 8252).
            clientRegistrationDefaultApplicationType: "infer",
          }),
          cimd({ fetchClientMetadataResource, metadataProfile: "mcp-2026-07-28" }),
        ]
      : []),
  ],
  databaseHooks: {
    user: {
      create: {
        /**
         * Every sign-up is a brand-new organisation's owner — there is no
         * "join an existing org" self-serve path in v1 (§12 Phase 0 exit:
         * "sign up ... complete the onboarding wizard") — EXCEPT when this
         * signup is completing a pending invitation (the `/signup?inviteId=`
         * flow from `NeedsAccountPrompt` in accept-invite-view.tsx). That
         * user is about to call `acceptInvitation` and get a real org
         * membership within seconds; giving them a second, throwaway solo
         * org first was a real, live-reported bug — not just clutter in the
         * DB, but a source of a second membership row that a later
         * re-login's `session.create.after` hook (below) could pick over
         * the real invited org, since ordering by recency alone can't
         * distinguish "a solo org nobody asked for" from "a real org the
         * user works in" when both are real membership rows. The only
         * robust fix is to never create the throwaway org in the first
         * place. Checked server-side (a pending, unexpired `invitation` row
         * matching this email) rather than trusting a client-supplied flag,
         * so it can't be bypassed or missed if the client forgets to signal
         * it — same trust model as `acceptInvitation` itself, which also
         * re-validates the invitation server-side rather than trusting the
         * caller. Matched case-insensitively, same as `acceptInvitation`'s
         * own `invitation.email.toLowerCase() !== session.user.email.toLowerCase()`
         * check.
         *
         * MUST NOT let org creation fail silently when it DOES run.
         * `databaseHooks.user.create.after` runs after the `user` row is
         * already committed — if `createOrganization`/`seedChartOfAccounts`
         * throws and this hook lets that propagate uncaught, Better Auth's
         * own hook runner may swallow it (observed live: a real account
         * ended up with a `user` row, zero `organization`/`member` rows,
         * and a session whose `activeOrganizationId` pointed at nothing —
         * every `@OrgRoles()`-guarded request then 403'd with "You are not
         * a member of this organization" forever, with no way to recover
         * short of manual DB surgery). Since a user with no org and no
         * pending invite is completely unusable regardless (S-01.1 onward
         * assumes one), the only sound recovery in that case is to delete
         * the just-created user on failure, so the whole signup genuinely
         * fails end-to-end and the client sees a real error — leaving them
         * free to retry with the same email — rather than a phantom
         * "successful" signup that's broken forever.
         */
        /** US-AUTH-08 — closed sign-up: only the first account, or an invited email, may be created. */
        before: async (user) => {
          await assertSignupAllowed(db, user.email);
          return { data: user };
        },
        after: async (user) => {
          const [pendingInvitation] = await db
            .select({ id: invitationTable.id })
            .from(invitationTable)
            .where(
              and(
                eq(invitationTable.email, user.email.toLowerCase()),
                eq(invitationTable.status, "pending"),
                gt(invitationTable.expiresAt, new Date()),
                eq(invitationTable.isDemo, false),
              ),
            )
            .limit(1);
          if (pendingInvitation) {
            return;
          }
          let createdOrgId: string | undefined;
          try {
            // US-OPS-02 (D-086): on a SEED_DEMO instance, the first sign-up owns the demo business instead of a new one.
            if (await claimDemoBusiness(db, user.id)) {
              return;
            }

            const org = await auth.api.createOrganization({
              body: {
                name: `${user.name}'s Organisation`,
                slug: `org-${randomUUID()}`,
                userId: user.id,
              },
            });
            if (!org?.id) {
              throw new Error("auth.api.createOrganization returned no organisation id");
            }
            createdOrgId = org.id;

            // Every org needs a chart of accounts to post anything to the
            // ledger — without this, a real signup produced a functionally
            // broken org (no accounts to post to, nothing for the onboarding
            // wizard's CoA-review step to show). Previously this only ran
            // from the standalone seed script, never from real signup.
            await seedChartOfAccounts(db, org.id);

            // PRD §2.1/§7 — the first signup on a fresh instance is always
            // this org's Primary Owner (super-admin). auth.api.createOrganization
            // creates the member row (role: "owner", per creatorRole above)
            // but Better Auth's organization plugin has no concept of
            // "primary owner" — set directly via Drizzle, same pattern as
            // the session hook below backfilling activeOrganizationId.
            // allowUserToCreateOrganization: false guarantees this call is
            // always exactly one brand-new org's first (and only) member,
            // so there is no ambiguity about who the Primary Owner is.
            await db
              .update(member)
              .set({ isPrimaryOwner: true })
              .where(and(eq(member.organizationId, org.id), eq(member.userId, user.id)));

            // Seed the "General Staff" team so a newly invited Staff user
            // has sensible default access with zero extra owner setup.
            await seedDefaultTeam(db, org.id);

            // US-CRM-19 — the default pipeline stages.
            await seedLeadStages(db, org.id);
          } catch (err) {
            authLogger.error(
              `Signup for ${user.email} (user ${user.id}) failed to create its organisation — deleting the orphaned user${createdOrgId ? " and organisation" : ""} row(s) so signup fails cleanly instead of leaving a permanently broken account`,
              err instanceof Error ? err.stack : String(err),
            );
            // member cascades on user delete (onDelete: "cascade"), but
            // `organization` has no FK back to the user/member that created
            // it, so it would otherwise leak as a permanent, empty,
            // unowned org — deleted explicitly here when we got far enough
            // to have created one.
            if (createdOrgId) {
              await db.delete(organizationTable).where(eq(organizationTable.id, createdOrgId));
            }
            await db.delete(userTable).where(eq(userTable.id, user.id));
            throw err;
          }
        },
      },
    },
    session: {
      create: {
        /**
         * `auth.api.createOrganization` (above) does not set the *session's*
         * `activeOrganizationId` — it only creates the org/membership rows.
         * Left unset, `session.activeOrganizationId` stays `null` forever
         * for a user who only ever has one org, which silently breaks every
         * `@OrgRoles()`-guarded endpoint (`checkOrgRole` in
         * @thallesp/nestjs-better-auth requires an active org on the
         * session and returns false without one) — a real bug that would
         * otherwise 403 every onboarding-wizard call for a brand-new user.
         * Since v1 has no multi-org self-serve path (§12), defaulting a
         * fresh session to the user's first (and normally only) org
         * membership is safe and correct for both signup and later logins.
         *
         * The organization plugin marks `session.activeOrganizationId` as
         * `input: false` (see its schema config) — a client/hook-supplied
         * value on session *create* is silently dropped by Better Auth's
         * own field filtering, so mutating the `before` payload has no
         * effect. Setting it via a direct `after`-hook UPDATE instead,
         * which goes through Drizzle directly and bypasses that filter,
         * reliably lands the value.
         *
         * Ordered by `member.createdAt` DESC (most-recently-joined org
         * wins), not an arbitrary row. Belt-and-suspenders alongside
         * `user.create.after`'s pending-invitation check above (which stops
         * an invited user from ever getting a throwaway solo org in the
         * first place, so a normal invited user has exactly one membership
         * here, not two) — this ordering is what makes the fallback correct
         * on its own terms for any user who does legitimately end up with
         * multiple memberships, rather than silently picking whatever
         * unordered row Postgres happens to return first. An earlier,
         * unordered `.limit(1)` here was a real, live-reproduced bug (found
         * before the `user.create.after` fix above existed): it could
         * non-deterministically pick a solo org over the org the user
         * actually works in, silently scoping every list/read endpoint
         * (`requireOrgId(session)`) to the wrong, empty organisation with no
         * error — contacts/catalogue/etc. all appeared empty.
         */
        after: async (createdSession) => {
          if (createdSession.activeOrganizationId) {
            return;
          }
          const [membership] = await db
            .select({ organizationId: member.organizationId })
            .from(member)
            .where(eq(member.userId, createdSession.userId))
            .orderBy(desc(member.createdAt))
            .limit(1);
          if (!membership) {
            return;
          }
          await db
            .update(sessionTable)
            .set({ activeOrganizationId: membership.organizationId })
            .where(eq(sessionTable.id, createdSession.id));
        },
      },
    },
  },
});

export type Auth = typeof auth;
