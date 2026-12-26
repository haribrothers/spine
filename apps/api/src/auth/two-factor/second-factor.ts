import { randomInt } from "node:crypto";
import { symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto";
import { RECOVERY_CODE_COUNT, appCode, plainCode } from "@spine/shared";
import { and, eq, isNull, lt, or } from "drizzle-orm";
import type { Database, Transaction } from "../../db/client";
import { twoFactor, user, verification } from "../../db/schema";
import { matchTotpStep } from "./totp";

/** Better Auth's own secret setting (`AUTH_SECRET`), so its plugin can read what's written here and the other way round. */
export type SecretKey = Parameters<typeof symmetricEncrypt>[0]["key"];

/** How the plugin marks a key kept as base32. */
const KEY_PREFIX = "base32:";
/** No 0, 1, l, o or i, which look like each other. */
const RECOVERY_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

type Row = typeof twoFactor.$inferSelect;

export const encryptKey = (secret: SecretKey, key: string): Promise<string> => symmetricEncrypt({ key: secret, data: `${KEY_PREFIX}${key}` });

export async function decryptKey(secret: SecretKey, encrypted: string): Promise<string> {
  return (await symmetricDecrypt({ key: secret, data: encrypted })).replace(KEY_PREFIX, "");
}

/** Ten codes like "k7mwq-3xnpt": about 49 bits each, typed only at a step that allows a few tries. */
export function newRecoveryCodes(): string[] {
  const part = () => Array.from({ length: 5 }, () => RECOVERY_ALPHABET[randomInt(RECOVERY_ALPHABET.length)]).join("");
  return Array.from({ length: RECOVERY_CODE_COUNT }, () => `${part()}-${part()}`);
}

export const encryptRecoveryCodes = (secret: SecretKey, codes: string[]): Promise<string> => symmetricEncrypt({ key: secret, data: JSON.stringify(codes) });

export async function decryptRecoveryCodes(secret: SecretKey, encrypted: string): Promise<string[]> {
  return JSON.parse(await symmetricDecrypt({ key: secret, data: encrypted })) as string[];
}

/** A typed recovery code as it's kept: lower case, with its dash. */
export function recoveryCodeAsKept(typed: string): string {
  const plain = plainCode(typed);
  return `${plain.slice(0, 5)}-${plain.slice(5)}`;
}

export async function loadTwoFactor(db: Database | Transaction, userId: string): Promise<Row | null> {
  const [row] = await db.select().from(twoFactor).where(eq(twoFactor.userId, userId));
  return row ?? null;
}

/**
 * Marks a code's step as used, and says whether it was still unused. The
 * update is the check, so the same code can't be accepted twice even by two
 * requests at once.
 */
export async function claimStep(db: Database | Transaction, userId: string, step: number): Promise<boolean> {
  const claimed = await db
    .update(twoFactor)
    .set({ lastUsedStep: step })
    .where(and(eq(twoFactor.userId, userId), or(isNull(twoFactor.lastUsedStep), lt(twoFactor.lastUsedStep, step))))
    .returning({ id: twoFactor.id });
  return claimed.length > 0;
}

/** Removes a recovery code, and says whether it was there. Compares with what was read, so one code works once. */
async function useRecoveryCode(db: Database | Transaction, secret: SecretKey, row: Row, typed: string): Promise<boolean> {
  const code = recoveryCodeAsKept(typed);
  const codes = await decryptRecoveryCodes(secret, row.backupCodes);
  if (!codes.includes(code)) return false;
  const left = await encryptRecoveryCodes(secret, codes.filter((c) => c !== code));
  const used = await db
    .update(twoFactor)
    .set({ backupCodes: left })
    .where(and(eq(twoFactor.id, row.id), eq(twoFactor.backupCodes, row.backupCodes)))
    .returning({ id: twoFactor.id });
  return used.length > 0;
}

export type CodeCheck = "app" | "recovery" | "wrong" | "used";

/**
 * Checks a code from the app, or a recovery code, for someone who has
 * two-factor on; a right one is used up. The 15-minute refusal at sign-in
 * doesn't count here: someone else with their password could cause it, and
 * they're signed in, with their own limit on tries.
 */
export async function checkSecondFactor(db: Database | Transaction, secret: SecretKey, row: Row, typed: string): Promise<CodeCheck> {
  const code = appCode(typed);
  if (!code) return (await useRecoveryCode(db, secret, row, typed)) ? "recovery" : "wrong";
  const step = matchTotpStep(await decryptKey(secret, row.secret), code);
  if (step === null) return "wrong";
  return (await claimStep(db, row.userId, step)) ? "app" : "used";
}

/** Where a new key waits for its first code. */
export const setupId = (userId: string) => `two-factor-setup-${userId}`;

/** Off: the key and codes go with it, and any key still waiting for its first code. */
export async function removeTwoFactor(tx: Database | Transaction, userId: string): Promise<void> {
  await tx.delete(twoFactor).where(eq(twoFactor.userId, userId));
  await tx.delete(verification).where(eq(verification.identifier, setupId(userId)));
  await tx.update(user).set({ twoFactorEnabled: false }).where(eq(user.id, userId));
}
