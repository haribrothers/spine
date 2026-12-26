import { TWO_FACTOR_REQUIREMENTS, twoFactorRequiredFor, type TwoFactorRequirement } from "@spine/shared";
import { and, eq } from "drizzle-orm";
import type { Database, Transaction } from "../../db/client";
import { member, settings, user } from "../../db/schema";

/** US-AUTH-22 — who has to have two-factor on. Read and changed only through `/org/sign-in-security`. */
export const SIGN_IN_SECURITY_KEY = "sign_in_security";
const TTL_MS = 5_000;
const cache = new Map<string, { at: number; value: TwoFactorRequirement }>();

/** Asked on every request, so it's kept for a few seconds; changing it clears it at once. */
export async function loadRequirement(db: Database | Transaction, orgId: string): Promise<TwoFactorRequirement> {
  const hit = cache.get(orgId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const [row] = await db.select({ value: settings.value }).from(settings).where(and(eq(settings.orgId, orgId), eq(settings.key, SIGN_IN_SECURITY_KEY)));
  const saved = (row?.value as { requiredFor?: string } | undefined)?.requiredFor;
  const value = TWO_FACTOR_REQUIREMENTS.find((r) => r === saved) ?? "nobody";
  cache.set(orgId, { at: Date.now(), value });
  return value;
}

export function forgetRequirement(orgId: string): void {
  cache.delete(orgId);
}

/** Whether this person has to have two-factor on, and whether they do. */
export async function twoFactorState(db: Database | Transaction, orgId: string | null, userId: string): Promise<{ enabled: boolean; required: boolean }> {
  const [row] = await db.select({ enabled: user.twoFactorEnabled }).from(user).where(eq(user.id, userId));
  const enabled = row?.enabled ?? false;
  const requirement = orgId ? await loadRequirement(db, orgId) : "nobody";
  if (!orgId || requirement === "nobody") return { enabled, required: false };
  const [membership] = await db.select({ role: member.role }).from(member).where(and(eq(member.organizationId, orgId), eq(member.userId, userId)));
  return { enabled, required: twoFactorRequiredFor(requirement, membership?.role) };
}
