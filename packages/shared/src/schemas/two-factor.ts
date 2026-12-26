import { z } from "zod";

/**
 * US-AUTH-20 to US-AUTH-23 (D-291) — two-factor sign-in: a 6-digit code from
 * an authenticator app after the password, with recovery codes for a lost
 * phone. There are no codes by email or SMS, and no remembered devices.
 */

/** Recovery codes made each time. */
export const RECOVERY_CODE_COUNT = 10;
/** Settings warns from here down. */
export const RECOVERY_CODES_LOW = 3;

/** Who has to have two-factor on (US-AUTH-22). */
export const TWO_FACTOR_REQUIREMENTS = ["nobody", "owners", "owners_staff", "everyone"] as const;
export type TwoFactorRequirement = (typeof TWO_FACTOR_REQUIREMENTS)[number];

/** Whether a role has to have it. A role Spine doesn't know counts as covered from "Everyone" only. */
export function twoFactorRequiredFor(requirement: TwoFactorRequirement, role: string | null | undefined): boolean {
  if (requirement === "everyone") return true;
  if (requirement === "owners_staff") return role === "owner" || role === "staff";
  if (requirement === "owners") return role === "owner";
  return false;
}

/** `PUT /org/sign-in-security`. */
export const signInSecuritySchema = z.object({ requiredFor: z.enum(TWO_FACTOR_REQUIREMENTS) }).strict();
export type SignInSecurity = z.infer<typeof signInSecuritySchema>;

/** Letters and digits only, lower case: "ABCDE-23456" and "abcde 23456" are the same recovery code. */
export const plainCode = (code: string): string => code.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Six digits from the app, however they were typed; null when it isn't one. */
export function appCode(code: string): string | null {
  const plain = plainCode(code);
  return /^\d{6}$/.test(plain) ? plain : null;
}

/** A code from the app or a recovery code. */
export const secondFactorSchema = z.string().trim().min(1, "Enter your code.").max(40);

/** `POST /users/me/two-factor/setup` — `code` only when it's on already, to move it to another phone. */
export const setUpTwoFactorSchema = z.object({ password: z.string().min(1, "Enter your password."), code: secondFactorSchema.optional() }).strict();
export type SetUpTwoFactor = z.infer<typeof setUpTwoFactorSchema>;

/** `POST /users/me/two-factor/confirm` — the first code from the new phone. */
export const confirmTwoFactorSchema = z.object({ code: secondFactorSchema }).strict();
export type ConfirmTwoFactor = z.infer<typeof confirmTwoFactorSchema>;

/** `POST /users/me/two-factor/recovery-codes` and `…/turn-off`. */
export const passwordAndCodeSchema = z.object({ password: z.string().min(1, "Enter your password."), code: secondFactorSchema }).strict();
export type PasswordAndCode = z.infer<typeof passwordAndCodeSchema>;

/** `POST /org/members/:id/reset-two-factor` — the Owner's own password, and code when theirs is on. */
export const resetMemberTwoFactorSchema = z.object({ password: z.string().min(1, "Enter your password."), code: secondFactorSchema.optional() }).strict();
export type ResetMemberTwoFactor = z.infer<typeof resetMemberTwoFactorSchema>;

/** `GET /users/me/two-factor`. */
export interface TwoFactorStatus {
  enabled: boolean;
  /** When it was turned on or last moved to another phone. */
  since: string | null;
  recoveryCodesLeft: number;
  /** The Owner requires it for this person's role. */
  required: boolean;
}

/** `POST /users/me/two-factor/setup`. */
export interface TwoFactorSetup {
  /** The key as text, in groups of four, for typing in. */
  key: string;
  /** `otpauth://…`, which opens an authenticator app on a phone. */
  uri: string;
  /** The same as a QR code, as an image address. */
  qr: string;
}

/** The answer that shows recovery codes, once. */
export interface RecoveryCodes {
  recoveryCodes: string[];
}

export const WRONG_CODE_MESSAGE = "That code isn't right. Use the newest one in your app, and check that your phone sets its time automatically.";
export const USED_CODE_MESSAGE = "That code has been used. Wait for your app to show the next one.";
export const WRONG_RECOVERY_CODE_MESSAGE = "That recovery code isn't right, or it's been used.";
export const CODE_NEEDED_MESSAGE = "Enter the code from your authenticator app.";
export const TOO_MANY_CODES_MESSAGE = "Too many wrong codes. Wait 15 minutes and try again.";
/** The code step at sign-in is over: five wrong codes, or ten minutes. */
export const CODE_STEP_ENDED_MESSAGE = "Too many wrong codes. Log in again to get another try.";
export const CODE_STEP_TIMED_OUT_MESSAGE = "That took too long. Log in again to get another try.";
const TOO_FAST_MESSAGE = "Too many tries. Wait a few seconds, then try again.";
const CODE_CHECK_FAILED_MESSAGE = "The code couldn't be checked. Check your connection and try again.";

/** What to say about a refused code at sign-in, the same on the web and in the field app; `startOver` goes back to the password. */
export function codeStepProblem(error: { status?: number; code?: string }, recovery: boolean): { message: string; startOver: boolean } {
  const stay = (message: string) => ({ message, startOver: false });
  switch (error.code) {
    case "TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE":
      return { message: CODE_STEP_ENDED_MESSAGE, startOver: true };
    case "INVALID_TWO_FACTOR_COOKIE":
      return { message: CODE_STEP_TIMED_OUT_MESSAGE, startOver: true };
    case "ACCOUNT_TEMPORARILY_LOCKED":
      return stay(TOO_MANY_CODES_MESSAGE);
    case "INVALID_CODE":
    case "INVALID_BACKUP_CODE":
      return stay(recovery ? WRONG_RECOVERY_CODE_MESSAGE : WRONG_CODE_MESSAGE);
  }
  if (error.status === 429) return stay(TOO_FAST_MESSAGE);
  return stay(error.status === 401 || error.status === 400 ? (recovery ? WRONG_RECOVERY_CODE_MESSAGE : WRONG_CODE_MESSAGE) : CODE_CHECK_FAILED_MESSAGE);
}
