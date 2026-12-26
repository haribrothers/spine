import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware, getIP, getSessionFromCtx } from "better-auth/api";
import { twoFactor } from "better-auth/plugins/two-factor";
import { CLIENT_VERSION_HEADER, TOO_MANY_CODES_MESSAGE, TWO_FACTOR_CLIENT_HEADER, TWO_FACTOR_STEP_HEADER, UPDATE_FIRST_TOKEN, appCode } from "@spine/shared";
import type { Database } from "../../db/client";
import { SlidingWindowLimiter } from "../password-reset";
import { emailTwoFactor, recordTwoFactor } from "./notice";
import { claimStep, decryptKey, decryptRecoveryCodes, loadTwoFactor, recoveryCodeAsKept } from "./second-factor";
import { matchTotpStep } from "./totp";

const VERIFY_APP_CODE = "/two-factor/verify-totp";
const VERIFY_RECOVERY_CODE = "/two-factor/verify-backup-code";

/** Ten wrong codes in a row refuse every code for 15 minutes. */
const LOCK = { maxFailedAttempts: 10, durationSeconds: 15 * 60 };

/** Tries at a code while signing in. The plugin counts wrong ones after comparing, so many sent at once would all be compared. */
const codeTries = new SlidingWindowLimiter({ max: LOCK.maxFailedAttempts, windowMs: LOCK.durationSeconds * 1000 });

/** One cookie's value and nothing after it, so the header can't add a cookie of its own. */
const COOKIE_VALUE = /^(?:[\w.~!*'()-]|%[2-7][0-9A-F])+$/;

/** Codes the plugin can never find right, so it counts the try itself. */
const NOT_A_CODE = "refused";

/**
 * US-AUTH-21 (D-291) — the code step at sign-in: Better Auth's two-factor
 * plugin, for authenticator apps only (leaving out `otpOptions` means there
 * are no codes by email), and what Spine adds around it. Both go first in
 * the list: `bearer` and `mcp` act on a new session as soon as they see one,
 * and by then this has taken back the one the password made.
 */
export const twoFactorPlugins = (db: Database, orgOf: (userId: string) => Promise<string | null>) => [
  twoFactor({ issuer: "Spine", twoFactorCookieMaxAge: 10 * 60, accountLockout: { enabled: true, ...LOCK } }),
  {
    id: "spine-two-factor",
    hooks: {
      before: [
        {
          matcher: (ctx) => ctx.path === VERIFY_APP_CODE || ctx.path === VERIFY_RECOVERY_CODE,
          handler: createAuthMiddleware(async (ctx) => {
            // Signed in, these would answer whether a code is right, with no limit on tries.
            // (A token in the header is a session too; it isn't read as one until after this.)
            if (ctx.headers?.get("authorization") || (await getSessionFromCtx(ctx))) throw new APIError("FORBIDDEN", { message: "You're already signed in.", code: "ALREADY_SIGNED_IN" });
            // US-MOB-32: the field app's sign-in, from its header into the cookie the plugin reads.
            const step = ctx.headers?.get(TWO_FACTOR_STEP_HEADER);
            const waiting = step && COOKIE_VALUE.test(step) ? step : null;
            const headers = waiting ? { headers: new Headers({ cookie: `${ctx.context.createAuthCookie("two_factor").name}=${waiting}` }) } : {};
            const typed = typeof ctx.body?.code === "string" ? ctx.body.code.slice(0, 40) : "";
            const row = await waitingFor(ctx, db, waiting);
            if (row && !codeTries.hit(triesKey(row))) throw new APIError("TOO_MANY_REQUESTS", { message: TOO_MANY_CODES_MESSAGE, code: "ACCOUNT_TEMPORARILY_LOCKED" });
            const code = ctx.path === VERIFY_RECOVERY_CODE ? recoveryCodeAsKept(typed) : ((await unusedAppCode(ctx, db, typed, row)) ?? NOT_A_CODE);
            // Every sign-in asks for a code: a device is never remembered, whatever the request says.
            return { context: { ...headers, body: { code, trustDevice: false, ...(ctx.path === VERIFY_RECOVERY_CODE ? { disableSession: false } : {}) } } };
          }),
        },
      ],
      after: [
        {
          // US-MOB-32: the field app gets the waiting sign-in; one from before the code step is sent on to be told to update.
          matcher: (ctx) => ctx.path === "/sign-in/email",
          handler: createAuthMiddleware(async (ctx) => {
            const answer = ctx.context.returned as { twoFactorRedirect?: boolean } | undefined;
            if (!answer?.twoFactorRedirect || !ctx.headers?.get(CLIENT_VERSION_HEADER)) return;
            if (ctx.headers.get(TWO_FACTOR_CLIENT_HEADER)) {
              const { name } = ctx.context.createAuthCookie("two_factor");
              const kept = ctx.context.responseHeaders?.getSetCookie().find((line) => line.startsWith(`${name}=`));
              if (kept) ctx.setHeader(TWO_FACTOR_STEP_HEADER, kept.slice(name.length + 1).split(";")[0]!);
              return;
            }
            ctx.setHeader("set-auth-token", UPDATE_FIRST_TOKEN);
          }),
        },
        {
          matcher: (ctx) => ctx.path === VERIFY_APP_CODE || ctx.path === VERIFY_RECOVERY_CODE,
          handler: createAuthMiddleware(async (ctx) => {
            const userId = ctx.context.newSession?.user.id;
            const row = userId ? await loadTwoFactor(db, userId) : null;
            if (row) codeTries.clear(triesKey(row));
            if (!userId || ctx.path !== VERIFY_RECOVERY_CODE) return;
            const left = row ? (await decryptRecoveryCodes(ctx.context.secretConfig, row.backupCodes)).length : 0;
            const change = { orgId: await orgOf(userId), userId, actorUserId: userId, event: "recovery_code_used" as const };
            await recordTwoFactor(db, db, change, { field: "recoveryCodesLeft", from: left + 1, to: left });
            void emailTwoFactor(db, change, { userAgent: ctx.headers?.get("user-agent") ?? null, ip: (ctx.request && getIP(ctx.request, ctx.context.options)) || null }, left);
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin,
];

type HookContext = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0];

/** Whose sign-in waits for a code, if there is one. The plugin checks it again, with its signature. */
async function waitingFor(ctx: HookContext, db: Database, fromHeader: string | null) {
  const challenge = fromHeader ? decodeURIComponent(fromHeader).split(".")[0] : await ctx.getSignedCookie(ctx.context.createAuthCookie("two_factor").name, ctx.context.secret);
  const waiting = challenge ? await ctx.context.internalAdapter.findVerificationValue(challenge) : null;
  return waiting ? loadTwoFactor(db, waiting.value) : null;
}

type Row = NonNullable<Awaited<ReturnType<typeof loadTwoFactor>>>;

/** One count for each 15 minutes of refusals, so the tries after them start again. */
const triesKey = (row: Row) => `${row.userId}:${row.lockedUntil?.getTime() ?? 0}`;

/**
 * The code, if it's right and nobody has used it; it's used up here. The
 * plugin accepts the same code again for as long as it's shown (up to 90
 * seconds), so someone who saw it typed could use it too.
 */
async function unusedAppCode(ctx: HookContext, db: Database, typed: string, row: Row | null): Promise<string | null> {
  const code = appCode(typed);
  if (!code || !row || (row.lockedUntil && row.lockedUntil.getTime() > Date.now())) return code;
  const step = matchTotpStep(await decryptKey(ctx.context.secretConfig, row.secret), code);
  return step !== null && (await claimStep(db, row.userId, step)) ? code : null;
}
