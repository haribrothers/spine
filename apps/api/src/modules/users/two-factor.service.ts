import { randomUUID } from "node:crypto";
import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable } from "@nestjs/common";
import { WRONG_CODE_MESSAGE, appCode, type RecoveryCodes, type TwoFactorSetup, type TwoFactorStatus } from "@spine/shared";
import { and, eq, gt } from "drizzle-orm";
import QRCode from "qrcode";
import { codeAccepted, countCodeTry, requirePassword, requireSecondFactor, secretKey } from "../../auth/two-factor/identity";
import { emailTwoFactor, recordTwoFactor, type TwoFactorChange } from "../../auth/two-factor/notice";
import { twoFactorState } from "../../auth/two-factor/requirement";
import { decryptKey, decryptRecoveryCodes, encryptKey, encryptRecoveryCodes, loadTwoFactor, newRecoveryCodes, removeTwoFactor, setupId } from "../../auth/two-factor/second-factor";
import { matchTotpStep, newTotpKey, totpUri } from "../../auth/two-factor/totp";
import type { Who } from "../../auth/two-factor/who";
import type { Database, Transaction } from "../../db/client";
import { DATABASE } from "../../db/db.module";
import { member, session as sessionTable, twoFactor, user, verification } from "../../db/schema";
import { endAgentConnections } from "../agents/agent-connections";
import { UsersService } from "./users.service";

/** How long a new key waits for its first code. */
const SETUP_MINUTES = 15;

const conflict = (error: string, message: string) => new ConflictException({ statusCode: 409, error, message });

/**
 * US-AUTH-20 and US-AUTH-22 (D-291) — turning two-factor on, moving it to
 * another phone, new recovery codes, turning it off, and an Owner resetting
 * it for Staff or Field. The code step at sign-in is `auth/two-factor/plugin`.
 */
@Injectable()
export class TwoFactorService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly users: UsersService,
  ) {}

  async status(who: Who): Promise<TwoFactorStatus> {
    const { enabled, required } = await twoFactorState(this.db, who.orgId, who.userId);
    const row = enabled ? await loadTwoFactor(this.db, who.userId) : null;
    return {
      enabled,
      since: row?.createdAt.toISOString() ?? null,
      recoveryCodesLeft: row ? (await decryptRecoveryCodes(await secretKey(), row.backupCodes)).length : 0,
      required,
    };
  }

  /**
   * A new key, waiting for its first code; nothing about signing in changes
   * yet. With two-factor on already, this is a move to another phone and
   * needs a code from the old one, or a recovery code.
   */
  async setUp(who: Who, input: { password: string; code?: string }): Promise<TwoFactorSetup> {
    await requirePassword(this.db, who.userId, input.password);
    await requireSecondFactor(this.db, who, input.code);
    const [person] = await this.db.select({ email: user.email }).from(user).where(eq(user.id, who.userId));
    const key = newTotpKey();
    const value = await encryptKey(await secretKey(), key);
    await this.db.transaction(async (tx) => {
      await tx.delete(verification).where(eq(verification.identifier, setupId(who.userId)));
      await tx.insert(verification).values({ id: randomUUID(), identifier: setupId(who.userId), value, expiresAt: new Date(Date.now() + SETUP_MINUTES * 60_000) });
    });
    const uri = totpUri(key, person!.email);
    return { key: key.match(/.{4}/g)!.join(" "), uri, qr: await QRCode.toDataURL(uri, { errorCorrectionLevel: "M", margin: 2, width: 384 }) };
  }

  /** The first right code turns it on (or moves it) and gives new recovery codes. Their other devices are signed out. */
  async confirm(who: Who, currentSessionId: string | null, typed: string): Promise<RecoveryCodes> {
    const waiting = and(eq(verification.identifier, setupId(who.userId)), gt(verification.expiresAt, new Date()));
    const [setup] = await this.db.select().from(verification).where(waiting);
    if (!setup) throw conflict("SETUP_ENDED", "This key has expired. Start again to get a new one.");
    countCodeTry(who.userId);
    const secret = await secretKey();
    const code = appCode(typed);
    const step = code ? matchTotpStep(await decryptKey(secret, setup.value), code) : null;
    if (step === null) throw new BadRequestException({ statusCode: 400, error: "WRONG_CODE", message: WRONG_CODE_MESSAGE, field: "code" });
    codeAccepted(who.userId);

    const recoveryCodes = newRecoveryCodes();
    const row = { secret: setup.value, backupCodes: await encryptRecoveryCodes(secret, recoveryCodes), verified: true, failedVerificationCount: 0, lockedUntil: null, lastUsedStep: step, createdAt: new Date() };
    const change = await this.db.transaction(async (tx) => {
      // Taken away as it's used, so one key is confirmed once.
      const [taken] = await tx.delete(verification).where(eq(verification.id, setup.id)).returning({ id: verification.id });
      if (!taken) throw conflict("SETUP_ENDED", "This key has expired. Start again to get a new one.");
      const [before] = await tx.select({ enabled: user.twoFactorEnabled }).from(user).where(eq(user.id, who.userId));
      await tx.insert(twoFactor).values({ id: randomUUID(), userId: who.userId, ...row }).onConflictDoUpdate({ target: twoFactor.userId, set: row });
      await tx.update(user).set({ twoFactorEnabled: true }).where(eq(user.id, who.userId));
      await this.users.endOtherSessions(who.userId, currentSessionId, tx);
      await endAgentConnections(tx, { userId: who.userId, reason: "two_factor", actorUserId: who.userId });
      return this.record(tx, who, before?.enabled ? "two_factor_moved" : "two_factor_on");
    });
    void emailTwoFactor(this.db, change, who.from);
    return { recoveryCodes };
  }

  /** Ten new ones; the old stop working. */
  async newCodes(who: Who, input: { password: string; code: string }): Promise<RecoveryCodes> {
    await this.requireOn(who);
    await requirePassword(this.db, who.userId, input.password);
    await requireSecondFactor(this.db, who, input.code);
    const recoveryCodes = newRecoveryCodes();
    const backupCodes = await encryptRecoveryCodes(await secretKey(), recoveryCodes);
    const change = await this.db.transaction(async (tx) => {
      await tx.update(twoFactor).set({ backupCodes }).where(eq(twoFactor.userId, who.userId));
      return this.record(tx, who, "recovery_codes_made");
    });
    void emailTwoFactor(this.db, change, who.from);
    return { recoveryCodes };
  }

  async turnOff(who: Who, input: { password: string; code: string }): Promise<void> {
    await this.requireOn(who);
    if ((await twoFactorState(this.db, who.orgId, who.userId)).required) throw conflict("TWO_FACTOR_REQUIRED", "An owner requires two-factor for you, so it can't be turned off. You can move it to another phone.");
    await requirePassword(this.db, who.userId, input.password);
    await requireSecondFactor(this.db, who, input.code);
    const change = await this.db.transaction(async (tx) => {
      await removeTwoFactor(tx, who.userId);
      return this.record(tx, who, "two_factor_off");
    });
    void emailTwoFactor(this.db, change, who.from);
  }

  /**
   * US-AUTH-22 — for a Staff or Field member who has lost their phone and
   * codes, with the Owner's own password and code. Never another Owner's: one
   * Owner's stolen session mustn't open the others' accounts.
   */
  async resetMember(orgId: string, memberId: string, owner: Who, input: { password: string; code?: string }): Promise<void> {
    const [target] = await this.db
      .select({ userId: member.userId, role: member.role, isPrimaryOwner: member.isPrimaryOwner, name: user.name, enabled: user.twoFactorEnabled })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(and(eq(member.organizationId, orgId), eq(member.id, memberId)));
    if (!target) throw new BadRequestException("Member not found");
    if (target.userId === owner.userId) throw new BadRequestException("Change your own two-factor in Settings.");
    if (target.isPrimaryOwner || (target.role !== "staff" && target.role !== "field")) throw new ForbiddenException(`${target.name} is an owner, so only they can turn off their two-factor.`);
    if (!target.enabled) throw conflict("TWO_FACTOR_NOT_ON", `${target.name} doesn't have two-factor on.`);
    await requirePassword(this.db, owner.userId, input.password);
    await requireSecondFactor(this.db, owner, input.code);
    const change: TwoFactorChange = { orgId, userId: target.userId, actorUserId: owner.userId, event: "two_factor_reset" };
    await this.db.transaction(async (tx) => {
      await removeTwoFactor(tx, target.userId);
      await tx.delete(sessionTable).where(eq(sessionTable.userId, target.userId));
      await endAgentConnections(tx, { userId: target.userId, reason: "two_factor", actorUserId: owner.userId });
      await recordTwoFactor(this.db, tx, change);
    });
    const [me] = await this.db.select({ name: user.name }).from(user).where(eq(user.id, owner.userId));
    void emailTwoFactor(this.db, change, `${me?.name ?? "An owner"}, in Spine`);
  }

  private async requireOn(who: Who): Promise<void> {
    if (!(await twoFactorState(this.db, who.orgId, who.userId)).enabled) throw conflict("TWO_FACTOR_NOT_ON", "Two-factor sign-in isn't on.");
  }

  private async record(tx: Transaction, who: Who, event: TwoFactorChange["event"]): Promise<TwoFactorChange> {
    const change = { orgId: who.orgId, userId: who.userId, actorUserId: who.userId, event };
    await recordTwoFactor(this.db, tx, change);
    return change;
  }
}
