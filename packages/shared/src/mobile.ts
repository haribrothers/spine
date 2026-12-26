/**
 * Phase 5 — the contract between the field app and the API that isn't a
 * route: the client-version header (D-071, US-MOB-10) and the error the API
 * answers when a member's access was removed (US-MOB-02, US-TEAM-04).
 */

/** Sent by the field app on every request: its own marketing version, "X.Y.Z". */
export const CLIENT_VERSION_HEADER = "X-Spine-Client-Version";

/** 426 — the app is older than the server's `MOBILE_MIN_VERSION`. */
export const CLIENT_TOO_OLD_ERROR = "CLIENT_TOO_OLD";
export const CLIENT_TOO_OLD_MESSAGE = "Update Spine to keep going";

/**
 * US-MOB-32 (D-291) — sent by the field app from the first version that knows
 * the code step. An app that sends its version without this one is told to
 * update, but only when the person signing in has two-factor on or needs it.
 */
export const TWO_FACTOR_CLIENT_HEADER = "X-Spine-Two-Factor";
/**
 * The sign-in waiting for its code. A browser keeps it in a cookie; the field
 * app has none (D-016), so it gets it in this header with the answer to the
 * password, and sends it back with the code.
 */
export const TWO_FACTOR_STEP_HEADER = "X-Spine-Two-Factor-Step";
/**
 * What an app from before the code step gets in place of a session token.
 * It only shows "Update Spine to keep going" for requests after sign-in, so
 * it's let that far; this is nobody's session, and every request carrying it
 * is answered 426.
 */
export const UPDATE_FIRST_TOKEN = "update-first";
export const TWO_FACTOR_APP_TOO_OLD_MESSAGE = "Update the Spine app to sign in with a code.";

/** 403 — the Owner requires two-factor for this role and it isn't on yet (US-AUTH-22). */
export const TWO_FACTOR_SETUP_REQUIRED_ERROR = "TWO_FACTOR_SETUP_REQUIRED";
export const TWO_FACTOR_SETUP_REQUIRED_MESSAGE = "Turn on two-factor sign-in to keep going.";

/** 403 — the caller's membership of the active organisation was deactivated. */
export const ACCESS_REMOVED_ERROR = "ACCESS_REMOVED";

/** 403 — an Owner set this person's password; they choose their own before anything else (US-TEAM-24, D-233). */
export const PASSWORD_CHANGE_REQUIRED_ERROR = "PASSWORD_CHANGE_REQUIRED";
export const PASSWORD_CHANGE_REQUIRED_MESSAGE = "Choose your own password to keep going.";
export const SAME_AS_GIVEN_PASSWORD_MESSAGE = "That's the password you were given. Choose a different one.";

/** "Your access to <Business> was removed." */
export function accessRemovedMessage(businessName: string): string {
  return `Your access to ${businessName} was removed.`;
}

/** Parses "1.2.3" (a leading "v" and a pre-release suffix are ignored); null when it isn't a version. */
export function parseVersion(version: string): [number, number, number] | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** True when `version` is below `minimum`. An unparseable value on either side never blocks. */
export function isClientTooOld(version: string, minimum: string): boolean {
  const have = parseVersion(version);
  const need = parseVersion(minimum);
  if (!have || !need) return false;
  for (let i = 0; i < 3; i++) {
    if (have[i]! !== need[i]!) return have[i]! < need[i]!;
  }
  return false;
}
