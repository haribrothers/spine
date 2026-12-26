import { Logger } from "@nestjs/common";
import { deviceName } from "@spine/shared";
import { and, eq, ne } from "drizzle-orm";
import { orgLocale } from "../../common/money-format";
import { orgTimeZone } from "../../common/org-clock";
import type { Database, Transaction } from "../../db/client";
import { member, user } from "../../db/schema";
import { AuditLogService } from "../../modules/audit/audit-log.service";
import { loadEmailBrand } from "../../modules/email/email-brand";
import { renderEmail } from "../../modules/email/email-layout";
import { EmailService } from "../../modules/email/email.service";
import { twoFactorEmail } from "../../modules/email/email-templates";

export type TwoFactorEvent = "two_factor_on" | "two_factor_off" | "two_factor_moved" | "two_factor_reset" | "recovery_codes_made" | "recovery_code_used";

/** Where a request came from, for the email. */
export interface RequestFrom {
  userAgent: string | null;
  ip: string | null;
}

export interface TwoFactorChange {
  orgId: string | null;
  /** Whose two-factor it is. */
  userId: string;
  /** Who did it; null for the command on the server. */
  actorUserId: string | null;
  event: TwoFactorEvent;
}

const logger = new Logger("TwoFactor");

/** In the audit log, with the change itself. Never the key or a code. */
export async function recordTwoFactor(db: Database, tx: Database | Transaction, change: TwoFactorChange, detail?: { field: string; from: unknown; to: unknown }): Promise<void> {
  if (!change.orgId) return;
  await new AuditLogService(db).record(tx, { orgId: change.orgId, actorUserId: change.actorUserId, action: change.event, entityType: "user", entityId: change.userId, contactId: null, changes: detail ? [detail] : null });
}

/** Emails the person that it happened, when and from where. An email outage never fails the change. */
export async function emailTwoFactor(db: Database, change: TwoFactorChange, from: RequestFrom | string, codesLeft?: number): Promise<void> {
  const { orgId, userId } = change;
  if (!orgId) return;
  try {
    const [person] = await db.select({ name: user.name, email: user.email }).from(user).where(eq(user.id, userId));
    if (!person) return;
    const brand = await loadEmailBrand(db, orgId);
    const owners = await db
      .select({ name: user.name })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(and(eq(member.organizationId, orgId), eq(member.role, "owner"), eq(member.isActive, true), ne(member.userId, userId)));
    const when = new Intl.DateTimeFormat(await orgLocale(db, orgId), { dateStyle: "medium", timeStyle: "short", timeZone: orgTimeZone() }).format(new Date());
    const place = typeof from === "string" ? from : [deviceName(from.userAgent), from.ip].filter(Boolean).join(" · ");
    const template = twoFactorEmail({ event: change.event, name: person.name, businessName: brand.name, when, from: place, ownerNames: owners.map((o) => o.name).join(", "), codesLeft });
    const emailService = new EmailService(db);
    const log = { orgId, kind: "two_factor" as const, userId };
    if (!emailService.isConfigured()) {
      await emailService.recordNotSent(log, person.email, template.subject);
      return;
    }
    const email = renderEmail(brand, template.content);
    await emailService.send({ to: person.email, fromName: brand.name, subject: template.subject, text: email.text, html: email.html, attachments: email.attachments, log });
  } catch (err) {
    logger.error("Two-factor notice failed to send", err instanceof Error ? err.message : String(err));
  }
}
