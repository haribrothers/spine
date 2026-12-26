import { z } from "zod";
import { secondFactorSchema } from "./two-factor.ts";

/**
 * US-SET-35 (D-290) — deleting the business and everything in it: the Primary
 * Owner only, after a complete backup made in the last hour (or, once a
 * backup has failed, after choosing to go without one).
 */

/** How long a finished backup unlocks the deletion, and can be downloaded. */
export const DELETION_BACKUP_VALID_MINUTES = 60;

/** A passphrase chosen for a downloaded backup, when the server has none. */
export const BACKUP_PASSPHRASE_MIN = 12;

export type DeletionBackupTarget = "bucket" | "download";

/** `POST /org/deletion/backup`. `passphrase` and `password` are only for a download on a server without a backup passphrase. */
export const startDeletionBackupSchema = z.object({
  to: z.enum(["bucket", "download"]),
  passphrase: z.string().min(BACKUP_PASSPHRASE_MIN, { error: `Use at least ${BACKUP_PASSPHRASE_MIN} characters.` }).max(200).optional(),
  password: z.string().min(1).max(200).optional(),
  /** US-AUTH-23 — with the password, when two-factor is on. */
  code: secondFactorSchema.optional(),
});
export type StartDeletionBackup = z.infer<typeof startDeletionBackupSchema>;

/** `DELETE /org`. */
export const deleteBusinessSchema = z.object({
  name: z.string().min(1, { error: "Type the business's name." }).max(300),
  password: z.string().min(1, { error: "Enter your password." }).max(200),
  /** US-AUTH-23 — needed when two-factor is on. */
  code: secondFactorSchema.optional(),
  withoutBackup: z.boolean().optional(),
});
export type DeleteBusiness = z.infer<typeof deleteBusinessSchema>;

export const PRIMARY_OWNER_ONLY_ERROR = "PRIMARY_OWNER_ONLY";

/** What the backup is doing, in order. `check` reads the finished backup back and checks every file in it. */
export type DeletionBackupStage = "database" | "files" | "archive" | "upload" | "check";

export type DeletionBackupState =
  | { status: "running"; to: DeletionBackupTarget; stage: DeletionBackupStage; percent: number; doneBytes: number | null; totalBytes: number | null }
  | { status: "failed"; to: DeletionBackupTarget; reason: string }
  | {
      status: "ready";
      to: DeletionBackupTarget;
      name: string;
      /** "spine-backups / riverstone" for a bucket; null for a download. */
      place: string | null;
      bytes: number;
      finishedAt: string;
      /** Until when it unlocks the deletion and can be downloaded. */
      validUntil: string;
      /** Always true for a bucket; for a download, once the whole file has been sent. */
      saved: boolean;
      /** Stored files whose contents were already gone, so they couldn't be included. */
      missingFiles: number;
    };

/** `GET /org/deletion`. */
export interface BusinessDeletionStatus {
  businessName: string;
  counts: { contacts: number; quotes: number; invoices: number; jobs: number; files: number; fileBytes: number; people: number; sharedQuotes: number; connectedAgents: number };
  /** The backup storage set up on the server, "spine-backups / riverstone"; null when there's none that can be used. */
  bucket: string | null;
  /** Why the backup storage that's set up can't be used, when that's so. */
  bucketProblem: string | null;
  lastBackupAt: string | null;
  /** The server has a backup passphrase, so a download doesn't ask for one. */
  hasPassphrase: boolean;
  backup: DeletionBackupState | null;
}

/** `DELETE /org`. */
export interface BusinessDeleted {
  businessName: string;
  deletedAt: string;
  backup: { name: string; place: string | null } | null;
}

/** The name typed to confirm matches exactly, apart from spaces around it. */
export function businessNameMatches(typed: string, name: string): boolean {
  return typed.trim().normalize("NFC") === name.trim().normalize("NFC");
}
