import { randomUUID } from "node:crypto";
import { BadRequestException, ConflictException, ForbiddenException, HttpException, HttpStatus, Inject, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { PRIMARY_OWNER_ONLY_ERROR, businessNameMatches, type BusinessDeleted, type BusinessDeletionStatus, type DeleteBusiness, type StartDeletionBackup } from "@spine/shared";
import { and, count, eq, gt, isNull, sql } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import type { Response } from "express";
import { SlidingWindowLimiter } from "../../auth/password-reset";
import { verifyPassword } from "../../auth/password";
import { orgLocale } from "../../common/money-format";
import { orgTimeZone } from "../../common/org-clock";
import type { Database } from "../../db/client";
import { DATABASE } from "../../db/db.module";
import { account, agentConnections, contacts, files, invoices, jobs, member, organization, quotePublicTokens, quotes, user } from "../../db/schema";
import { backupStatus } from "../../ops/backup/backup-status";
import { AuditLogService } from "../audit/audit-log.service";
import { loadBusinessName, loadEmailBrand } from "../email/email-brand";
import { renderEmail, type EmailBrand } from "../email/email-layout";
import { EmailService } from "../email/email.service";
import { businessDeletedEmail } from "../email/email-templates";
import { QueueService } from "../queue/queue.service";
import { emptyInstall } from "./empty-install";
import { FinalBackupService, backupStorage, bucketPlace } from "./final-backup.service";
import { DELETED_BUSINESS_FILES_QUEUE, type DeletedBusinessFiles } from "./org-deletion.worker";

/** Passwords tried on this page, per person. */
export const DELETION_PASSWORD_LIMIT = { max: 5, windowMs: 15 * 60_000 };

const refuse = (status: 400 | 409, error: string, message: string, field?: string) => {
  const body = { statusCode: status, error, message, ...(field ? { field } : {}) };
  return status === 400 ? new BadRequestException(body) : new ConflictException(body);
};

/**
 * US-SET-35 (D-290) — deletes the business and everything in this install.
 * The one place an issued document or a journal entry is ever deleted, and
 * only with everything else. Every method starts with `requirePrimaryOwner`.
 */
@Injectable()
export class OrgDeletionService {
  private readonly logger = new Logger(OrgDeletionService.name);
  private readonly passwordTries = new SlidingWindowLimiter(DELETION_PASSWORD_LIMIT);
  private deleting = false;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly backups: FinalBackupService,
    private readonly queue: QueueService,
    private readonly audit: AuditLogService,
    private readonly email: EmailService,
  ) {}

  /** What goes, the backup storage and the last backup made here. */
  async status(orgId: string, userId: string): Promise<BusinessDeletionStatus> {
    await this.requirePrimaryOwner(orgId, userId);
    const { config, problem } = backupStorage();
    const [fileTotals] = await this.db.select({ n: count(), bytes: sql<string>`coalesce(sum(${files.sizeBytes}), 0)` }).from(files).where(eq(files.orgId, orgId));
    const [links] = await this.db
      .select({ n: sql<number>`count(distinct ${quotePublicTokens.quoteId})::int` })
      .from(quotePublicTokens)
      .where(and(eq(quotePublicTokens.orgId, orgId), isNull(quotePublicTokens.revokedAt), gt(quotePublicTokens.expiresAt, new Date())));
    const [agents] = await this.db.select({ n: count() }).from(agentConnections).where(and(eq(agentConnections.orgId, orgId), isNull(agentConnections.endedAt)));
    const [people] = await this.db.select({ n: count() }).from(member).where(and(eq(member.organizationId, orgId), eq(member.isActive, true)));
    return {
      businessName: await loadBusinessName(this.db, orgId),
      counts: {
        contacts: await this.countOf(contacts, contacts.orgId, orgId),
        quotes: await this.countOf(quotes, quotes.orgId, orgId),
        invoices: await this.countOf(invoices, invoices.orgId, orgId),
        jobs: await this.countOf(jobs, jobs.orgId, orgId),
        files: fileTotals?.n ?? 0,
        fileBytes: Number(fileTotals?.bytes ?? 0),
        people: people?.n ?? 0,
        sharedQuotes: links?.n ?? 0,
        connectedAgents: agents?.n ?? 0,
      },
      bucket: config ? bucketPlace(config) : null,
      bucketProblem: problem,
      lastBackupAt: (await backupStatus(this.db, orgId)).lastBackupAt,
      hasPassphrase: Boolean(process.env.BACKUP_PASSPHRASE),
      backup: this.backups.state(),
    };
  }

  /**
   * Starts the backup and answers at once. A download on a server without a
   * passphrase takes one here, and the password with it: that archive holds
   * everyone's sign-in details, and whoever chose its passphrase can open it.
   */
  async startBackup(orgId: string, userId: string, input: StartDeletionBackup): Promise<BusinessDeletionStatus> {
    await this.requirePrimaryOwner(orgId, userId);
    await this.requireOneBusiness();
    if (this.deleting) throw refuse(409, "DELETION_RUNNING", "The business is being deleted.");
    if (this.backups.state()?.status === "running") return this.status(orgId, userId);

    const { config, problem } = backupStorage();
    if (input.to === "bucket" && !config) throw refuse(409, "NO_BACKUP_STORAGE", problem ?? "No backup storage is set up on this server. Download the backup instead.");
    let passphrase = process.env.BACKUP_PASSPHRASE;
    if (!passphrase) {
      if (!input.passphrase) throw refuse(400, "PASSPHRASE_NEEDED", "Choose a passphrase for this backup.", "passphrase");
      if (!input.password) throw refuse(400, "PASSWORD_NEEDED", "Enter your password.", "password");
      await this.requirePassword(userId, input.password);
      passphrase = input.passphrase;
    }
    await this.audit.record(this.db, { orgId, actorUserId: userId, action: "prepared", entityType: "final_backup", entityId: randomUUID(), contactId: null, changes: { to: input.to === "bucket" ? "Backup storage" : "Download" } });
    // Two requests can pass the check above together; only the first starts one.
    if (this.backups.state()?.status !== "running") this.backups.start(input.to, passphrase, config);
    return this.status(orgId, userId);
  }

  async sendBackup(orgId: string, userId: string, res: Response): Promise<void> {
    await this.requirePrimaryOwner(orgId, userId);
    const file = await this.backups.file();
    if (!file) throw new NotFoundException("This backup isn't here any more. Make another one.");
    await this.audit.record(this.db, { orgId, actorUserId: userId, action: "downloaded", entityType: "final_backup", entityId: randomUUID(), contactId: null, changes: null });
    res.setHeader("Content-Type", "application/octet-stream");
    res.setHeader("Content-Disposition", `attachment; filename="${file.name}"`);
    res.setHeader("Content-Length", String(file.bytes));
    res.setHeader("Cache-Control", "no-store");
    // The person cancelled, or the connection dropped: it isn't saved, and they can download it again.
    await this.backups.send(file, res).catch((err: Error) => this.logger.warn(`The backup's download didn't finish: ${err.message}`));
  }

  async deleteBusiness(orgId: string, userId: string, input: DeleteBusiness): Promise<BusinessDeleted> {
    const { name: deletedBy } = await this.requirePrimaryOwner(orgId, userId);
    await this.requireOneBusiness();
    const businessName = await loadBusinessName(this.db, orgId);
    if (!businessNameMatches(input.name, businessName)) throw refuse(400, "NAME_MISMATCH", `Type ${businessName} exactly as it's written here.`, "name");
    const backup = this.usableBackup(input.withoutBackup === true);
    await this.requirePassword(userId, input.password);
    if (this.deleting) throw refuse(409, "DELETION_RUNNING", "The business is already being deleted.");

    this.deleting = true;
    try {
      // Read before it's all gone; sent after.
      const notice = await this.prepareNotice(orgId).catch((err: Error) => {
        this.logger.warn(`Owners won't be emailed about the deletion: ${err.message}`);
        return null;
      });
      const deletedAt = new Date();
      await this.empty(deletedAt);
      // Nothing about the business in the log, only that it happened.
      this.logger.warn("The business was deleted by its Primary Owner. This is a new install now.");
      await this.backups.forget();
      if (notice) void this.sendNotice(notice, { businessName, deletedBy, deletedAt, backup });
      return { businessName, deletedAt: deletedAt.toISOString(), backup };
    } finally {
      this.deleting = false;
    }
  }

  /** One transaction: all of it, with the files to remove queued in it, or none. Tried three times, as a busy server can turn a lock down. */
  private async empty(deletedAt: Date): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try {
        await this.db.transaction(async (tx) => {
          const { orgIds, strayFiles } = await emptyInstall(tx);
          await this.queue.sendWithin(tx, DELETED_BUSINESS_FILES_QUEUE, { orgIds, strayFiles, deletedAt: deletedAt.toISOString() } satisfies DeletedBusinessFiles);
        });
        return;
      } catch (err) {
        this.logger.error(`Deleting the business failed (attempt ${attempt}); nothing was changed: ${(err as Error).message}`);
        if (attempt < 3) continue;
        throw new HttpException({ statusCode: 500, error: "DELETION_FAILED", message: "The business couldn't be deleted. Nothing has changed. Try again in a minute." }, HttpStatus.INTERNAL_SERVER_ERROR);
      }
    }
  }

  /** The backup that unlocks the deletion; null when going without one, which is allowed only after one has failed. */
  private usableBackup(without: boolean): BusinessDeleted["backup"] {
    const state = this.backups.state();
    if (state?.status === "running") throw refuse(409, "BACKUP_RUNNING", "The backup is still being made. Wait for it to finish.");
    if (state?.status === "ready" && state.saved) return { name: state.name, place: state.place };
    if (state?.status === "ready") throw refuse(409, "BACKUP_NOT_DOWNLOADED", "Download the backup before deleting the business.");
    if (state?.status === "failed" && without) return null;
    throw refuse(409, "BACKUP_NEEDED", state ? "The backup didn't finish. Try again, or choose to delete without one." : "Back up first. The last backup has to be less than an hour old.");
  }

  private async requirePrimaryOwner(orgId: string, userId: string): Promise<{ name: string }> {
    const [primary] = await this.db
      .select({ userId: member.userId, name: user.name })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(and(eq(member.organizationId, orgId), eq(member.isPrimaryOwner, true), eq(member.isActive, true)));
    if (!primary || primary.userId !== userId) {
      throw new ForbiddenException({ statusCode: 403, error: PRIMARY_OWNER_ONLY_ERROR, message: `Only the Primary Owner${primary ? `, ${primary.name},` : ""} can delete the business.` });
    }
    return { name: primary.name };
  }

  /** Everything in the install goes, so it has to be one business's (Spine is one business per install). */
  private async requireOneBusiness(): Promise<void> {
    const [orgs] = await this.db.select({ n: count() }).from(organization);
    if ((orgs?.n ?? 0) > 1) throw refuse(409, "MORE_THAN_ONE_BUSINESS", "This server holds more than one business, so one can't be deleted from here.");
  }

  private async requirePassword(userId: string, password: string): Promise<void> {
    if (!this.passwordTries.hit(userId)) {
      throw new HttpException({ statusCode: 429, error: "TOO_MANY_PASSWORDS", message: "Too many tries. Wait 15 minutes and try again.", field: "password" }, HttpStatus.TOO_MANY_REQUESTS);
    }
    const [credential] = await this.db.select({ password: account.password }).from(account).where(and(eq(account.userId, userId), eq(account.providerId, "credential")));
    if (!credential?.password || !(await verifyPassword({ password, hash: credential.password }))) throw refuse(400, "WRONG_PASSWORD", "That password isn't right.", "password");
  }

  private async countOf(table: PgTable, column: Parameters<typeof eq>[0], orgId: string): Promise<number> {
    const [row] = await this.db.select({ n: count() }).from(table).where(eq(column, orgId));
    return row?.n ?? 0;
  }

  private async prepareNotice(orgId: string) {
    if (!this.email.isConfigured()) return null;
    const brand = await loadEmailBrand(this.db, orgId);
    const locale = await orgLocale(this.db, orgId);
    const owners = await this.db
      .select({ name: user.name, email: user.email })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(and(eq(member.organizationId, orgId), eq(member.role, "owner"), eq(member.isActive, true)));
    return { brand, locale, owners };
  }

  /** Straight to the mail server, with no queue and no email log: nothing about the business is written again. */
  private async sendNotice(
    to: { brand: EmailBrand; locale: string; owners: { name: string; email: string }[] },
    d: { businessName: string; deletedBy: string; deletedAt: Date; backup: BusinessDeleted["backup"] },
  ): Promise<void> {
    const when = new Intl.DateTimeFormat(to.locale, { dateStyle: "medium", timeStyle: "short", timeZone: orgTimeZone() }).format(d.deletedAt);
    for (const owner of to.owners) {
      const template = businessDeletedEmail({ name: owner.name, businessName: d.businessName, deletedBy: d.deletedBy, when, backup: d.backup });
      const email = renderEmail(to.brand, template.content);
      await this.email
        .send({ to: owner.email, fromName: to.brand.name, subject: template.subject, text: email.text, html: email.html, attachments: email.attachments })
        .catch((err: Error) => this.logger.warn(`An owner couldn't be emailed about the deletion: ${err.message}`));
    }
  }
}
