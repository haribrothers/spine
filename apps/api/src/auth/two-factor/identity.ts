import { BadRequestException, HttpException, HttpStatus } from "@nestjs/common";
import { CODE_NEEDED_MESSAGE, TOO_MANY_CODES_MESSAGE, USED_CODE_MESSAGE, WRONG_CODE_MESSAGE, WRONG_RECOVERY_CODE_MESSAGE, appCode } from "@spine/shared";
import { and, eq } from "drizzle-orm";
import type { Database } from "../../db/client";
import { account, user } from "../../db/schema";
import { auth } from "../auth";
import { verifyPassword } from "../password";
import { SlidingWindowLimiter } from "../password-reset";
import { emailTwoFactor, recordTwoFactor } from "./notice";
import { checkSecondFactor, decryptRecoveryCodes, loadTwoFactor, type SecretKey } from "./second-factor";
import type { Who } from "./who";

export type { Who } from "./who";

/** Wrong passwords and wrong codes, each, from someone who's signed in. */
export const IDENTITY_LIMIT = { max: 5, windowMs: 15 * 60_000 };
const passwordTries = new SlidingWindowLimiter(IDENTITY_LIMIT);
const codeTries = new SlidingWindowLimiter(IDENTITY_LIMIT);

export const secretKey = async (): Promise<SecretKey> => (await auth.$context).secretConfig;

const refuse = (error: string, message: string, field: string) => new BadRequestException({ statusCode: 400, error, message, field });
const tooMany = (error: string, message: string, field: string) => new HttpException({ statusCode: 429, error, message, field }, HttpStatus.TOO_MANY_REQUESTS);

/** The person's own password, asked again before something that matters. A right one clears the count. */
export async function requirePassword(db: Database, userId: string, password: string | undefined, field = "password"): Promise<void> {
  if (!password) throw refuse("PASSWORD_NEEDED", "Enter your password.", field);
  if (!passwordTries.hit(userId)) throw tooMany("TOO_MANY_PASSWORDS", "Too many tries. Wait 15 minutes and try again.", field);
  const [credential] = await db.select({ password: account.password }).from(account).where(and(eq(account.userId, userId), eq(account.providerId, "credential")));
  if (!credential?.password || !(await verifyPassword({ password, hash: credential.password }))) throw refuse("WRONG_PASSWORD", "That password isn't right.", field);
  passwordTries.clear(userId);
}

/** Counts a try at a code; a right one gives the count back with `codeAccepted`. */
export function countCodeTry(userId: string): void {
  if (!codeTries.hit(userId)) throw tooMany("TOO_MANY_CODES", TOO_MANY_CODES_MESSAGE, "code");
}
export const codeAccepted = (userId: string): void => codeTries.clear(userId);

/**
 * US-AUTH-23 — a code from someone who has two-factor on, or nothing at all
 * from someone who hasn't. Called last, after every other check: a right code
 * is used up, so a refusal after it would cost them a wait for the next.
 */
export async function requireSecondFactor(db: Database, who: Who, code: string | undefined): Promise<void> {
  const [person] = await db.select({ enabled: user.twoFactorEnabled }).from(user).where(eq(user.id, who.userId));
  if (!person?.enabled) return;
  if (!code) throw refuse("CODE_NEEDED", CODE_NEEDED_MESSAGE, "code");
  countCodeTry(who.userId);
  const row = await loadTwoFactor(db, who.userId);
  const secret = await secretKey();
  // On without a row can't happen; if it ever did, nothing would be let through.
  const result = row ? await checkSecondFactor(db, secret, row, code) : "wrong";
  if (result === "used") throw refuse("USED_CODE", USED_CODE_MESSAGE, "code");
  if (result === "wrong") throw refuse("WRONG_CODE", appCode(code) ? WRONG_CODE_MESSAGE : WRONG_RECOVERY_CODE_MESSAGE, "code");
  codeAccepted(who.userId);
  if (result === "recovery") await recoveryCodeUsed(db, secret, who);
}

/** Someone who isn't them may hold the codes, so its use is recorded and emailed with how many are left. */
export async function recoveryCodeUsed(db: Database, secret: SecretKey, who: Who): Promise<void> {
  const row = await loadTwoFactor(db, who.userId);
  const left = row ? (await decryptRecoveryCodes(secret, row.backupCodes)).length : 0;
  const change = { orgId: who.orgId, userId: who.userId, actorUserId: who.userId, event: "recovery_code_used" as const };
  await recordTwoFactor(db, db, change, { field: "recoveryCodesLeft", from: left + 1, to: left });
  void emailTwoFactor(db, change, who.from, left);
}
