import { createReadStream } from "node:fs";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { DELETION_BACKUP_VALID_MINUTES, type DeletionBackupStage, type DeletionBackupState, type DeletionBackupTarget } from "@spine/shared";
import type { Response } from "express";
import { redact } from "../../common/logging/redact";
import type { Database } from "../../db/client";
import { DATABASE } from "../../db/db.module";
import { createBackup } from "../../ops/backup/backup";
import { recordBackup } from "../../ops/backup/backup-status";
import { type RemoteConfig, remoteConfig, uploadAndReadBack } from "../../ops/backup/remote";
import { checkBackup } from "../../ops/backup/restore";
import { createStorageDrivers } from "../files/storage/storage-config";

const VALID_MS = DELETION_BACKUP_VALID_MINUTES * 60_000;
const FOLDER = "spine-final-";
/** What a backup or its check works in; the last two hold the business's data unencrypted. */
const WORKING_FOLDERS = [FOLDER, "spine-backup-", "spine-restore-"];

/** Where each stage starts on the progress bar, in percent. */
const STAGES: Record<DeletionBackupTarget, Record<DeletionBackupStage, [from: number, to: number]>> = {
  bucket: { database: [2, 10], files: [10, 45], archive: [45, 55], upload: [55, 80], check: [80, 95] },
  download: { database: [2, 10], files: [10, 65], archive: [65, 80], upload: [80, 80], check: [80, 95] },
};

interface Finished {
  state: DeletionBackupState;
  at: number;
  /** A download's archive on this server, until it expires or the business is deleted. */
  file: string | null;
}

/** "spine-backups / riverstone" */
export function bucketPlace(config: RemoteConfig): string {
  return [config.bucket, config.prefix.replace(/\/$/, "")].filter(Boolean).join(" / ");
}

/** The backup storage set up on the server, or why the one that's set up can't be used. */
export function backupStorage(env: NodeJS.ProcessEnv = process.env): { config: RemoteConfig | null; problem: string | null } {
  try {
    const config = remoteConfig(env);
    if (config && !env.BACKUP_PASSPHRASE) return { config: null, problem: "Backups only leave this server encrypted, and it has no BACKUP_PASSPHRASE. Set one on the server, or download the backup instead." };
    return { config, problem: null };
  } catch (err) {
    return { config: null, problem: err instanceof Error ? err.message : String(err) };
  }
}

/** Why a backup failed, in words an owner can act on. Never a secret: the original is redacted. */
export function backupFailure(err: unknown): string {
  const e = err as { name?: string; code?: string; message?: string };
  const code = e?.code ?? e?.name ?? "";
  if (/ENOSPC/.test(code) || /No space left/i.test(e?.message ?? "")) return "This server ran out of disk space. A backup needs about three times the size of your files while it's being made.";
  if (/^Couldn't run pg_dump/.test(e?.message ?? "")) return "pg_dump, which copies the database, isn't installed on this server.";
  if (/InvalidAccessKeyId|SignatureDoesNotMatch|AccessDenied|Forbidden|Unauthorized|ExpiredToken|InvalidToken/.test(code)) return "Your backup storage refused the upload: its access key was turned down or isn't allowed to write there.";
  if (/NoSuchBucket/.test(code)) return "Your backup storage has no bucket with that name.";
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|ECONNRESET|EHOSTUNREACH|EAI_AGAIN|TimeoutError|NetworkingError/.test(code)) return "Your backup storage couldn't be reached.";
  const message = redact((e?.message ?? String(err)).split("\n")[0]!.trim()).slice(0, 300);
  return /[.!?…]$/.test(message) ? message : `${message}.`;
}

/**
 * US-SET-35 (D-290) — the complete backup made before the business is
 * deleted: the same archive as `backup.sh` (US-OPS-03), always encrypted, sent
 * to the backup storage and read back, or kept here to download, and opened
 * and checked as a restore would.
 *
 * Runs in this process and is remembered only in memory (Spine is one API
 * process). A queued job would write a passphrase someone chose, and a "still
 * running" marker, into the very database being backed up. A restart forgets
 * the backup, so another has to be made; nothing is ever deleted because of it.
 */
@Injectable()
export class FinalBackupService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(FinalBackupService.name);
  private running: Extract<DeletionBackupState, { status: "running" }> | null = null;
  private finished: Finished | null = null;
  private expiry: NodeJS.Timeout | null = null;

  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /** Archives a restart left behind. */
  async onModuleInit() {
    await this.removeLeftBehind();
  }

  async onModuleDestroy() {
    await this.dropFile();
  }

  state(now = Date.now()): DeletionBackupState | null {
    if (this.running) return this.running;
    return this.finished && now - this.finished.at < VALID_MS ? this.finished.state : null;
  }

  /** Starts it and returns at once; `state()` follows it. The caller has checked that none is running. */
  start(to: DeletionBackupTarget, passphrase: string, remote: RemoteConfig | null): void {
    this.running = { status: "running", to, stage: "database", percent: STAGES[to].database[0], doneBytes: null, totalBytes: null };
    void this.run(to, passphrase, remote);
  }

  private step(to: DeletionBackupTarget, stage: DeletionBackupStage, done?: number, total?: number) {
    const [from, until] = STAGES[to][stage];
    const share = total ? Math.min(1, (done ?? 0) / total) : 0;
    this.running = { status: "running", to, stage, percent: Math.round(from + (until - from) * share), doneBytes: total ? (done ?? 0) : null, totalBytes: total || null };
  }

  private async run(to: DeletionBackupTarget, passphrase: string, remote: RemoteConfig | null): Promise<void> {
    let dir: string | null = null;
    try {
      await this.dropFile();
      dir = await mkdtemp(join(tmpdir(), FOLDER));
      const now = new Date();
      const name = `spine-final-${now.toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15)}.tar.gz.enc`;
      const archive = join(dir, name);
      const result = await createBackup({
        db: this.db,
        databaseUrl: process.env.DATABASE_URL!,
        readers: createStorageDrivers().readers,
        output: archive,
        passphrase,
        pgDump: process.env.PG_DUMP,
        now,
        onProgress: (stage, done, total) => this.step(to, stage, done, total),
      });
      if (to === "bucket") {
        this.step(to, "upload", 0, result.bytes);
        await uploadAndReadBack(remote!, archive, {
          sent: (bytes) => this.step(to, "upload", bytes, result.bytes),
          read: (bytes) => this.step(to, "check", bytes, result.bytes),
        });
      }
      this.step(to, "check", result.bytes, result.bytes);
      await checkBackup(archive, passphrase);
      if (to === "bucket") await rm(dir, { recursive: true, force: true });
      if (to === "bucket") await recordBackup(this.db, now);
      const at = Date.now();
      this.finished = {
        at,
        file: to === "download" ? archive : null,
        state: {
          status: "ready",
          to,
          name,
          place: remote && to === "bucket" ? bucketPlace(remote) : null,
          bytes: result.bytes,
          finishedAt: new Date(at).toISOString(),
          validUntil: new Date(at + VALID_MS).toISOString(),
          saved: to === "bucket",
          missingFiles: result.manifest.files.missing.length,
        },
      };
      this.expiry = setTimeout(() => void this.dropFile(), VALID_MS);
      this.expiry.unref();
    } catch (err) {
      const reason = backupFailure(err);
      this.logger.warn(`The backup before deleting the business failed: ${reason}`);
      if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
      this.finished = { at: Date.now(), file: null, state: { status: "failed", to, reason } };
    } finally {
      this.running = null;
    }
  }

  /** The finished download, or null when there's none (or its hour is over). */
  async file(): Promise<{ path: string; name: string; bytes: number } | null> {
    const state = this.state();
    if (state?.status !== "ready" || !this.finished?.file) return null;
    const info = await stat(this.finished.file).catch(() => null);
    return info ? { path: this.finished.file, name: state.name, bytes: info.size } : null;
  }

  /** Sends the download. It counts as saved, and unlocks the deletion, only once every byte has gone out. */
  async send(file: { path: string }, res: Response): Promise<void> {
    await pipeline(createReadStream(file.path), res);
    if (this.finished?.file !== file.path || this.finished.state.status !== "ready") return;
    this.finished.state = { ...this.finished.state, saved: true };
    await recordBackup(this.db, new Date(this.finished.at));
  }

  /** After the deletion: nothing of the business stays here, not even an encrypted copy or a killed backup's working files. */
  async forget(): Promise<void> {
    await this.dropFile();
    this.finished = null;
    await this.removeLeftBehind();
  }

  private async dropFile(): Promise<void> {
    if (this.expiry) clearTimeout(this.expiry);
    this.expiry = null;
    const file = this.finished?.file;
    if (!file || !this.finished) return;
    this.finished = null;
    await rm(join(file, ".."), { recursive: true, force: true }).catch((err: Error) => this.logger.warn(`Couldn't remove a finished backup: ${err.message}`));
  }

  /** Working folders over a day old, which only a killed backup leaves: one that's running now is never touched. */
  private async removeLeftBehind(): Promise<void> {
    for (const name of await readdir(tmpdir()).catch(() => [] as string[])) {
      if (!WORKING_FOLDERS.some((prefix) => name.startsWith(prefix))) continue;
      const path = join(tmpdir(), name);
      const info = await stat(path).catch(() => null);
      if (info?.isDirectory() && Date.now() - info.mtimeMs > 86_400_000) await rm(path, { recursive: true, force: true }).catch(() => {});
    }
  }
}
