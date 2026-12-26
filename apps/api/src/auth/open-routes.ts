/**
 * The Better Auth routes served over HTTP: the ones Spine's web app, field
 * app and connected agents use. Every other one answers 404 (the hook in
 * auth.ts). Better Auth's plugins bring dozens more that don't pass through
 * Spine's guards: they delete the business, change roles, invite, or change a
 * password or two-factor, asking only for a session. Spine's own routes for
 * those (`/org/…`, `/users/me/…`) check the capability, the Primary Owner and
 * the person's password and code. Code in the API can still call them
 * through `auth.api`.
 */
export const OPEN_AUTH_ROUTES: ReadonlySet<string> = new Set([
  "/sign-in/email",
  "/sign-up/email",
  "/sign-out",
  "/get-session",
  "/request-password-reset",
  "/reset-password",
  "/two-factor/verify-totp",
  "/two-factor/verify-backup-code",
  // The person invited has no membership yet, so there's no Spine route for these. Each needs a session with the invited email.
  "/organization/get-invitation",
  "/organization/accept-invitation",
  "/organization/reject-invitation",
  // Connected agents (US-MCP-03): what the OAuth metadata names, and the consent page.
  "/.well-known/oauth-authorization-server",
  "/.well-known/openid-configuration",
  "/jwks",
  "/oauth2/authorize",
  "/oauth2/consent",
  "/oauth2/token",
  "/oauth2/register",
  "/oauth2/revoke",
  "/oauth2/introspect",
  "/oauth2/userinfo",
  "/oauth2/end-session",
  "/oauth2/end-session/confirm",
  // Where a refused OAuth request is sent when it can't go back to the agent.
  "/error",
]);
