import { ConflictException, Inject, Injectable } from "@nestjs/common";
import type { SignInSecurity, TwoFactorRequirement } from "@spine/shared";
import { SIGN_IN_SECURITY_KEY, forgetRequirement, loadRequirement, twoFactorState } from "../../auth/two-factor/requirement";
import type { Database } from "../../db/client";
import { DATABASE } from "../../db/db.module";
import { settings } from "../../db/schema";
import { AuditLogService } from "../audit/audit-log.service";

const LABELS: Record<TwoFactorRequirement, string> = { nobody: "Nobody", owners: "Owners", owners_staff: "Owners and Staff", everyone: "Everyone" };

/**
 * US-AUTH-22 (D-291) — Settings › Sign-in security. Nobody to start with. An
 * Owner turns it on for themselves before requiring it, so they've seen what
 * they're asking for and can't shut themselves out.
 */
@Injectable()
export class SignInSecurityService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditLogService,
  ) {}

  async get(orgId: string): Promise<SignInSecurity> {
    forgetRequirement(orgId);
    return { requiredFor: await loadRequirement(this.db, orgId) };
  }

  async update(orgId: string, actorUserId: string, input: SignInSecurity): Promise<SignInSecurity> {
    const { requiredFor: before } = await this.get(orgId);
    if (input.requiredFor === before) return input;
    if (input.requiredFor !== "nobody" && !(await twoFactorState(this.db, orgId, actorUserId)).enabled) {
      throw new ConflictException({ statusCode: 409, error: "TWO_FACTOR_NOT_ON", message: "Turn on two-factor for yourself first, in Password & security." });
    }
    await this.db.transaction(async (tx) => {
      await tx
        .insert(settings)
        .values({ orgId, key: SIGN_IN_SECURITY_KEY, value: input })
        .onConflictDoUpdate({ target: [settings.orgId, settings.key], set: { value: input, updatedAt: new Date() } });
      await this.audit.record(tx, { orgId, actorUserId, action: "updated", entityType: "sign_in_security", entityId: orgId, contactId: null, changes: [{ field: "Two-factor required for", from: LABELS[before], to: LABELS[input.requiredFor] }] });
    });
    forgetRequirement(orgId);
    return input;
  }
}
