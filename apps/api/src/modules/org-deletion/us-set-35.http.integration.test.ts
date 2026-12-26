import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BusinessDeleted, BusinessDeletionStatus, DeletionBackupState } from "@spine/shared";
import { and, eq, sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createDb, type Database } from "../../db/client";
import { auditLog, contacts, files, member, organization, session as sessionTable, settings, user } from "../../db/schema";
import { backupsToPrune } from "../../ops/backup/remote";
import { restoreBackup } from "../../ops/backup/restore";
import { fakeBucket, type FakeBucket } from "../../test-utils/fake-bucket";
import { pgTool } from "../../test-utils/pg-tools";
import { Browser, turnOnTwoFactor } from "../../test-utils/two-factor";
import { createTestApp, signUp, type TestApp } from "../../test-utils/test-app";
import { EmailService, type SendEmailInput } from "../email/email.service";
import { LocalStorageDriver } from "../files/storage/local-storage.driver";
import { fileKey } from "../files/storage/storage-driver";
import { QueueService } from "../queue/queue.service";
import { FinalBackupService } from "./final-backup.service";
import { OrgDeletionService } from "./org-deletion.service";
import { DELETED_BUSINESS_FILES_QUEUE, OrgDeletionWorker } from "./org-deletion.worker";

type Who = { cookie: string; userId: string; email: string };
const PASSWORD = "testpassword123";
const BUSINESS = "Harbour Road Builders";

/**
 * US-SET-35 (D-290) — the Primary Owner deletes the business and everything
 * in it, after a checked backup. Requires local Postgres and pg_dump 16.
 * Runs in its worker's own database, which it empties.
 */
describe("US-SET-35 · delete the business and everything in it (requires local Postgres)", () => {
  let testApp: TestApp;
  let db: Database;
  let bucket: FakeBucket;
  let orgId: string;
  let primary: Who;
  let owner: Who;
  let staff: Who;
  let field: Who;
  let fileId: string;
  const databaseUrl = process.env.DATABASE_URL!;
  const dir = mkdtempSync(join(tmpdir(), "us-set-35-"));
  const filesDir = join(dir, "files");
  const snapshots = join(dir, "snapshots");
  const stored = Buffer.from("%PDF-1.7 receipt for Harbour Road");
  const savedEnv = { ...process.env };
  const sent: SendEmailInput[] = [];

  const call = (who: Who | null, method: string, path: string, body?: unknown) =>
    fetch(`${testApp.baseUrl}${path}`, {
      method,
      headers: { ...(who ? { cookie: who.cookie } : {}), "Content-Type": "application/json", ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const status = async () => (await (await call(primary, "GET", "/org/deletion")).json()) as BusinessDeletionStatus;
  const remove = (body: Record<string, unknown> = {}, who = primary) => call(who, "DELETE", "/org", { name: BUSINESS, password: PASSWORD, ...body });

  async function backUp(body: Record<string, unknown>): Promise<DeletionBackupState> {
    const res = await call(primary, "POST", "/org/deletion/backup", body);
    expect(res.status, await res.clone().text()).toBe(202);
    for (;;) {
      const { backup } = await status();
      if (backup && backup.status !== "running") return backup;
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  /** Rows in every table of `public`, by name; the tables with none are left out. */
  async function rows(url = databaseUrl): Promise<Record<string, number>> {
    const client = postgres(url, { max: 1, onnotice: () => {} });
    try {
      const counts: Record<string, number> = {};
      for (const { t } of await client<{ t: string }[]>`select tablename as t from pg_tables where schemaname = 'public'`) {
        const n = (await client.unsafe<{ n: number }[]>(`select count(*)::int as n from public."${t}"`))[0]!.n;
        if (n) counts[t] = n;
      }
      return counts;
    } finally {
      await client.end();
    }
  }

  async function join_(name: string, role: string): Promise<Who> {
    const email = `us-set-35-${randomUUID()}@example.com`;
    const who = await signUp(testApp.baseUrl, { email, password: PASSWORD, name });
    const [own] = await db.select().from(member).where(eq(member.userId, who.userId));
    await db.insert(member).values({ id: randomUUID(), organizationId: orgId, userId: who.userId, role, createdAt: new Date() });
    await db.update(sessionTable).set({ activeOrganizationId: orgId }).where(eq(sessionTable.userId, who.userId));
    await db.delete(organization).where(eq(organization.id, own!.organizationId));
    return { ...who, email };
  }

  beforeAll(async () => {
    bucket = await fakeBucket();
    Object.assign(process.env, { FILES_DIR: filesDir, SNAPSHOTS_DIR: snapshots, PG_DUMP: pgTool("pg_dump"), SMTP_HOST: "localhost" });
    for (const key of ["S3_ENDPOINT", "STORAGE_DRIVER"]) delete process.env[key];
    vi.spyOn(EmailService.prototype, "send").mockImplementation(async (input) => void sent.push(input));
    testApp = await createTestApp();
    db = createDb(databaseUrl);
  }, 60_000);

  /** A business with four people, a contact, a stored file and a snapshot from its last upgrade. */
  beforeEach(async () => {
    const tables = await db.execute<{ t: string }>(sql`select tablename as t from pg_tables where schemaname = 'public'`);
    await db.execute(sql.raw(`truncate table ${tables.map(({ t }) => `public."${t}"`).join(", ")} restart identity cascade`));
    await testApp.app.get(FinalBackupService).forget();
    sent.length = 0;
    Object.assign(process.env, { BACKUP_PASSPHRASE: "kitchen table lamp", BACKUP_REMOTE: "s3://spine-backups/harbour", BACKUP_REMOTE_ENDPOINT: bucket.url, BACKUP_REMOTE_ACCESS_KEY: "id", BACKUP_REMOTE_SECRET_KEY: "key" });
    Object.assign(bucket, { refuse: null, damage: false });
    bucket.objects.clear();

    const email = `us-set-35-${randomUUID()}@example.com`;
    primary = { ...(await signUp(testApp.baseUrl, { email, password: PASSWORD, name: "Priya Raman" })), email };
    orgId = (await db.select().from(member).where(eq(member.userId, primary.userId)))[0]!.organizationId;
    owner = await join_("Alan Brooks", "owner");
    staff = await join_("Kavya Iyer", "staff");
    field = await join_("Dev Patel", "field");
    await db.insert(settings).values({ orgId, key: "business_profile", value: { name: BUSINESS } }).onConflictDoUpdate({ target: [settings.orgId, settings.key], set: { value: { name: BUSINESS } } });
    await db.insert(contacts).values({ orgId, type: "customer", name: "Meera Nair" } as typeof contacts.$inferInsert);
    fileId = randomUUID();
    await new LocalStorageDriver(filesDir).save(fileKey(orgId, fileId), stored);
    await db.insert(files).values({ id: fileId, orgId, key: fileKey(orgId, fileId), storageDriver: "local", originalFilename: "receipt.pdf", mimeType: "application/pdf", sizeBytes: stored.length });
    mkdirSync(snapshots, { recursive: true });
    writeFileSync(join(snapshots, "spine-snapshot-20261201-020000-before-2-migrations.dump"), "PGDMP");
  }, 60_000);

  afterEach(() => vi.clearAllMocks());

  afterAll(async () => {
    await testApp?.close();
    await bucket?.close();
    vi.restoreAllMocks();
    for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
    Object.assign(process.env, savedEnv);
  });

  it("only the Primary Owner: another Owner is told who can, and Staff, Field and strangers are refused", async () => {
    const routes: [string, string, unknown?][] = [
      ["GET", "/org/deletion"],
      ["POST", "/org/deletion/backup", { to: "bucket" }],
      ["GET", "/org/deletion/backup/download"],
      ["DELETE", "/org", { name: BUSINESS, password: PASSWORD, withoutBackup: true }],
    ];
    for (const [method, path, body] of routes) {
      const other = await call(owner, method, path, body);
      expect(other.status, `${method} ${path} as another Owner`).toBe(403);
      expect(await other.json()).toMatchObject({ error: "PRIMARY_OWNER_ONLY", message: "Only the Primary Owner, Priya Raman, can delete the business." });
      for (const who of [staff, field]) expect((await call(who, method, path, body)).status, `${method} ${path}`).toBe(403);
      expect((await call(null, method, path, body)).status).toBe(401);
    }
    expect(bucket.objects.size).toBe(0);
    expect((await rows()).organization).toBe(1);
  });

  it("says what goes, and where a backup can go", async () => {
    expect(await status()).toMatchObject({
      businessName: BUSINESS,
      counts: { contacts: 1, quotes: 0, invoices: 0, jobs: 0, files: 1, fileBytes: stored.length, people: 4, sharedQuotes: 0, connectedAgents: 0 },
      bucket: "spine-backups / harbour",
      bucketProblem: null,
      hasPassphrase: true,
      backup: null,
    });
    delete process.env.BACKUP_PASSPHRASE;
    expect(await status()).toMatchObject({ bucket: null, bucketProblem: expect.stringContaining("BACKUP_PASSPHRASE"), hasPassphrase: false });
    expect((await call(primary, "POST", "/org/deletion/backup", { to: "bucket" })).status).toBe(409);
  });

  it("without a backup nothing can be deleted, even asking to go without one", async () => {
    for (const body of [{}, { withoutBackup: true }]) {
      const res = await remove(body);
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ error: "BACKUP_NEEDED" });
    }
    expect((await rows()).organization).toBe(1);
  });

  it("a backup to the bucket is complete, read back, checked and never pruned", async () => {
    const backup = await backUp({ to: "bucket" });
    expect(backup).toMatchObject({ status: "ready", to: "bucket", place: "spine-backups / harbour", saved: true, missingFiles: 0 });
    if (backup.status !== "ready") throw new Error("not ready");
    expect(backup.name).toMatch(/^spine-final-\d{8}-\d{6}\.tar\.gz\.enc$/);
    const bytes = bucket.objects.get(`harbour/${backup.name}`)!;
    expect(bytes.length).toBe(backup.bytes);
    expect(bytes.subarray(0, 8).toString()).toBe("SPINEBK1");
    expect(backupsToPrune([backup.name, ...Array.from({ length: 60 }, (_, i) => `spine-backup-2027${String(1 + Math.floor(i / 28)).padStart(2, "0")}${String((i % 28) + 1).padStart(2, "0")}-020000.tar.gz.enc`)])).not.toContain(backup.name);
    expect((await status()).lastBackupAt).toBeTruthy();
    const entries = await db.select().from(auditLog).where(and(eq(auditLog.orgId, orgId), eq(auditLog.entityType, "final_backup")));
    expect(entries.map((e) => [e.action, e.actorUserId])).toEqual([["prepared", primary.userId]]);
    // An hour later it no longer counts.
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61 * 60_000);
    try {
      expect(testApp.app.get(FinalBackupService).state()).toBeNull();
    } finally {
      vi.mocked(Date.now).mockRestore();
    }
  }, 60_000);

  it("a failed backup says why, deletes nothing, and only then lets the business go without one", async () => {
    bucket.refuse = { status: 403, code: "AccessDenied" };
    expect(await backUp({ to: "bucket" })).toEqual({ status: "failed", to: "bucket", reason: "Your backup storage refused the upload: its access key was turned down or isn't allowed to write there." });
    // A copy that comes back different is a failure too, and isn't left in the bucket.
    Object.assign(bucket, { refuse: null, damage: true });
    expect(await backUp({ to: "bucket" })).toMatchObject({ status: "failed", reason: expect.stringContaining("doesn't match") });
    expect(bucket.objects.size).toBe(0);
    expect((await rows()).organization).toBe(1);
    expect((await remove()).status).toBe(409);
    const res = await remove({ withoutBackup: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ businessName: BUSINESS, backup: null });
    expect(await rows()).toEqual({});
  }, 60_000);

  it("a download on a server with no passphrase takes one with the password, and counts once it's been downloaded", async () => {
    for (const key of ["BACKUP_PASSPHRASE", "BACKUP_REMOTE"]) delete process.env[key];
    const ask = (body: Record<string, unknown>) => call(primary, "POST", "/org/deletion/backup", { to: "download", ...body });
    expect(await (await ask({})).json()).toMatchObject({ error: "PASSPHRASE_NEEDED", field: "passphrase" });
    expect((await ask({ passphrase: "too short", password: PASSWORD })).status).toBe(400);
    expect(await (await ask({ passphrase: "three blue kettles" })).json()).toMatchObject({ error: "PASSWORD_NEEDED", field: "password" });
    expect(await (await ask({ passphrase: "three blue kettles", password: "wrong password" })).json()).toMatchObject({ error: "WRONG_PASSWORD" });

    expect(await backUp({ to: "download", passphrase: "three blue kettles", password: PASSWORD })).toMatchObject({ status: "ready", to: "download", place: null, saved: false });
    expect(await (await remove()).json()).toMatchObject({ error: "BACKUP_NOT_DOWNLOADED" });

    const res = await call(primary, "GET", "/org/deletion/backup/download");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="spine-final-\d{8}-\d{6}\.tar\.gz\.enc"$/);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const archive = join(dir, "downloaded.tar.gz.enc");
    writeFileSync(archive, Buffer.from(await res.arrayBuffer()));
    await vi.waitFor(async () => expect((await status()).backup).toMatchObject({ saved: true }));

    // The passphrase is kept nowhere: not in any table, not in the queue.
    const found = await db.execute(sql`select 1 from public.idempotency_keys k where k::text like '%three blue kettles%' union all select 1 from pgboss.job j where j::text like '%three blue kettles%' union all select 1 from public.audit_log a where a::text like '%three blue kettles%'`);
    expect(found.length).toBe(0);

    // US-SET-35: the last backup restores into a clean install.
    const before = await rows();
    const name = `us_set_35_${randomUUID().replace(/-/g, "").slice(0, 10)}`;
    const url = new URL(databaseUrl);
    url.pathname = `/${name}`;
    const admin = postgres(databaseUrl, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${name}`);
    try {
      const target = new LocalStorageDriver(join(dir, "restored"));
      const options = { archive, databaseUrl: url.toString(), readers: { local: target }, primary: target, primaryName: "local" as const, pgRestore: pgTool("pg_restore") };
      await expect(restoreBackup({ ...options, passphrase: "another passphrase" })).rejects.toThrow(/passphrase/);
      expect((await restoreBackup({ ...options, passphrase: "three blue kettles" })).files).toBe(1);
      const after = await rows(url.toString());
      for (const table of ["organization", "user", "member", "contacts", "files", "settings"]) expect(after[table], table).toBe(table === "settings" ? before[table]! - 1 : before[table]);
      expect(await target.exists(fileKey(orgId, fileId))).toBe(true);
    } finally {
      await admin.unsafe(`drop database if exists ${name} with (force)`);
      await admin.end();
    }
    expect((await remove()).status).toBe(200);
    expect((await call(primary, "GET", "/org/deletion/backup/download")).status).toBe(401);
    expect(testApp.app.get(FinalBackupService).state()).toBeNull();
  }, 120_000);

  it("needs the exact name and the password, and stops guesses after five", async () => {
    await backUp({ to: "bucket" });
    expect(await (await remove({ name: "harbour road builders" })).json()).toMatchObject({ statusCode: 400, error: "NAME_MISMATCH", field: "name" });
    for (let i = 0; i < 5; i++) expect(await (await remove({ password: "not my password" })).json()).toMatchObject({ statusCode: 400, error: "WRONG_PASSWORD", field: "password" });
    const res = await remove();
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ error: "TOO_MANY_PASSWORDS" });
    expect((await rows()).organization).toBe(1);
  }, 60_000);

  it("US-AUTH-23: with two-factor on, a chosen passphrase and the deletion each need a code too", async () => {
    const browser = new Browser(testApp.baseUrl, primary.cookie);
    const { phone, recoveryCodes } = await turnOnTwoFactor(db, browser, primary.userId, PASSWORD);
    for (const key of ["BACKUP_PASSPHRASE", "BACKUP_REMOTE"]) delete process.env[key];
    const ask = { to: "download", passphrase: "three blue kettles", password: PASSWORD };
    expect((await browser.call("POST", "/org/deletion/backup", ask)).body).toMatchObject({ error: "CODE_NEEDED", field: "code" });
    expect((await browser.call("POST", "/org/deletion/backup", { ...ask, code: phone.wrong() })).body.error).toBe("WRONG_CODE");
    expect((await status()).backup).toBeNull();
    // A server with its own passphrase asks for neither, as before.
    Object.assign(process.env, { BACKUP_PASSPHRASE: "kitchen table lamp", BACKUP_REMOTE: "s3://spine-backups/harbour" });
    await backUp({ to: "bucket" });

    expect(await (await remove()).json()).toMatchObject({ statusCode: 400, error: "CODE_NEEDED", field: "code" });
    expect(await (await remove({ code: phone.wrong() })).json()).toMatchObject({ error: "WRONG_CODE" });
    expect((await rows()).organization).toBe(1);
    expect((await remove({ code: recoveryCodes[0] })).status).toBe(200);
    expect(await rows()).toEqual({});
  }, 60_000);

  it("when the deletion fails part-way, everything is as it was", async () => {
    await backUp({ to: "bucket" });
    const before = await rows();
    const spy = vi.spyOn(testApp.app.get(QueueService), "sendWithin").mockRejectedValue(new Error("connection lost"));
    try {
      const res = await remove();
      expect(res.status).toBe(500);
      expect(await res.json()).toMatchObject({ error: "DELETION_FAILED", message: expect.stringContaining("Nothing has changed") });
    } finally {
      spy.mockRestore();
    }
    expect(await rows()).toEqual(before);
    expect(existsSync(join(filesDir, fileKey(orgId, fileId)))).toBe(true);
    expect(sent).toHaveLength(0);
    // And it can be tried again with the same backup.
    expect((await remove()).status).toBe(200);
  }, 60_000);

  it("deletes every row, file, job and snapshot, signs everyone out, tells the Owners, and is a new install", async () => {
    const queue = testApp.app.get(QueueService);
    const boss = async () => ({
      queues: (await db.execute<{ n: number }>(sql`select count(*)::int as n from pgboss.queue`))[0]!.n,
      schedules: (await db.execute<{ n: number }>(sql`select count(*)::int as n from pgboss.schedule`))[0]!.n,
    });
    await queue.getBoss().send(DELETED_BUSINESS_FILES_QUEUE, { orgIds: [], strayFiles: [], deletedAt: "", about: BUSINESS }, { startAfter: 3600 });
    const running = await boss();
    // A file no row points at any more goes too, and a snapshot of a later install stays.
    const orphan = fileKey(orgId, randomUUID());
    await new LocalStorageDriver(filesDir).save(orphan, stored);
    writeFileSync(join(snapshots, "spine-snapshot-29991201-020000-before-1-migration.dump"), "PGDMP");

    const backup = await backUp({ to: "bucket" });
    const res = await remove({ name: `  ${BUSINESS} ` });
    expect(res.status, await res.clone().text()).toBe(200);
    const done = (await res.json()) as BusinessDeleted;
    expect(done).toMatchObject({ businessName: BUSINESS, backup: { name: backup.status === "ready" ? backup.name : "", place: "spine-backups / harbour" } });

    expect(await rows()).toEqual({});
    expect((await db.execute(sql`select 1 from pgboss.job j where j::text like ${`%${BUSINESS}%`}`)).length).toBe(0);
    expect(await boss()).toEqual(running);
    for (const who of [primary, owner, staff, field]) expect((await call(who, "GET", "/users/me")).status).toBe(401);
    // The worker removes the files within seconds.
    await vi.waitFor(() => expect(existsSync(join(filesDir, orgId))).toBe(false), { timeout: 15_000, interval: 200 });
    await vi.waitFor(() => expect(readdirSync(snapshots)).toEqual(["spine-snapshot-29991201-020000-before-1-migration.dump"]), { timeout: 5_000 });
    expect(bucket.objects.size).toBe(1);

    await vi.waitFor(() => expect(sent.map((e) => e.to).sort()).toEqual([primary.email, owner.email].sort()));
    expect(sent[0]).toMatchObject({ subject: `${BUSINESS} was deleted from Spine` });
    expect(sent[0]!.text).toContain("Priya Raman");
    expect(sent[0]!.text).toContain(done.backup!.name);
    expect(sent[0]!.log).toBeUndefined();

    // As on a first install: whoever signs up first owns the new business, and background work goes on.
    expect(await (await call(null, "GET", "/public/signup-status")).json()).toMatchObject({ open: true, newInstall: true });
    const next = await signUp(testApp.baseUrl, { email: `us-set-35-${randomUUID()}@example.com`, password: PASSWORD, name: "New Owner" });
    expect(await db.select({ primary: member.isPrimaryOwner }).from(member).where(eq(member.userId, next.userId))).toEqual([{ primary: true }]);
    expect(await db.select({ id: user.id }).from(user)).toHaveLength(1);
    expect(await queue.reachable()).toBe(true);
  }, 90_000);

  it("clears what a killed backup or its check left on the server, and never one that's still going", async () => {
    const left = ["spine-final-", "spine-backup-", "spine-restore-"].map((prefix) => mkdtempSync(join(tmpdir(), prefix)));
    const going = mkdtempSync(join(tmpdir(), "spine-restore-"));
    const twoDaysAgo = new Date(Date.now() - 2 * 86_400_000);
    for (const path of left) utimesSync(path, twoDaysAgo, twoDaysAgo);
    await testApp.app.get(FinalBackupService).forget();
    expect(left.filter((path) => existsSync(path))).toEqual([]);
    expect(existsSync(going)).toBe(true);
    rmSync(going, { recursive: true });
  });

  it("a file that can't be removed is tried again, and holds nothing else up", async () => {
    const worker = testApp.app.get(OrgDeletionWorker);
    const stray = { driver: "s3", key: "old/key" };
    await expect(worker.remove({ orgIds: [orgId], strayFiles: [stray], deletedAt: new Date().toISOString() })).rejects.toThrow(/still stored; trying again later/);
    expect(existsSync(join(filesDir, orgId))).toBe(false);
    expect(readdirSync(snapshots).filter((n) => n.includes("20261201"))).toEqual([]);
    const [job] = await db.execute<{ limit: number }>(sql`select retry_limit as limit from pgboss.job where name = ${DELETED_BUSINESS_FILES_QUEUE} order by created_on desc limit 1`);
    if (job) expect(job.limit).toBeGreaterThan(50);
  });

  it("a server with more than one business refuses: everything in it would go", async () => {
    await db.insert(organization).values({ id: `org_${randomUUID().slice(0, 8)}`, name: "Another", slug: randomUUID(), createdAt: new Date() });
    expect(await (await remove()).json()).toMatchObject({ statusCode: 409, error: "MORE_THAN_ONE_BUSINESS" });
    expect((await rows()).organization).toBe(2);
  });
});
