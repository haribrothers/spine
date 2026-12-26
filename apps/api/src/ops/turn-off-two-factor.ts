import { desc, eq, sql } from "drizzle-orm";
import { emailTwoFactor, recordTwoFactor, type TwoFactorChange } from "../auth/two-factor/notice";
import { removeTwoFactor } from "../auth/two-factor/second-factor";
import type { Database } from "../db/client";
import { endAgentConnections } from "../modules/agents/agent-connections";
import { member, session as sessionTable, user } from "../db/schema";

export type TurnOffResult = "done" | "not_on" | "no_account";

/**
 * US-AUTH-22 (D-291) — for an Owner with no phone and no recovery codes, run
 * by whoever looks after the server. Off, signed out everywhere, recorded as
 * the server's doing, and emailed. Their password stays as it is.
 */
export async function turnOffTwoFactor(db: Database, email: string): Promise<TurnOffResult> {
  const [person] = await db.select({ id: user.id, enabled: user.twoFactorEnabled }).from(user).where(sql`lower(${user.email}) = ${email.trim().toLowerCase()}`);
  if (!person) return "no_account";
  if (!person.enabled) return "not_on";
  const [membership] = await db.select({ orgId: member.organizationId }).from(member).where(eq(member.userId, person.id)).orderBy(desc(member.createdAt)).limit(1);
  const change: TwoFactorChange = { orgId: membership?.orgId ?? null, userId: person.id, actorUserId: null, event: "two_factor_reset" };
  await db.transaction(async (tx) => {
    await removeTwoFactor(tx, person.id);
    await tx.delete(sessionTable).where(eq(sessionTable.userId, person.id));
    await endAgentConnections(tx, { userId: person.id, reason: "two_factor", actorUserId: null });
    await recordTwoFactor(db, tx, change, { field: "by", from: null, to: "A command on the server" });
  });
  await emailTwoFactor(db, change, "A command on the server");
  return "done";
}
