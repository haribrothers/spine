import { sql } from "drizzle-orm";
import type { Transaction } from "../../db/client";

/** What pg-boss needs to keep running: its version, queues and schedules, none of which hold a business's data. */
const PGBOSS_KEPT = new Set(["version", "queue", "schedule", "subscription", "bam"]);

export interface StoredKey {
  driver: string;
  key: string;
}

const tablesIn = async (tx: Transaction, schema: string) =>
  (await tx.execute<{ name: string }>(sql`select tablename as name from pg_tables where schemaname = ${schema} order by tablename`)).map((r) => r.name);

const list = (schema: string, names: string[]) => sql.raw(names.map((n) => `"${schema}"."${n.replace(/"/g, '""')}"`).join(", "));

/**
 * US-SET-35 (D-290) — empties the install inside the caller's transaction:
 * every row of every table in `public`, read from `pg_tables` so a table a
 * later migration adds is never left behind, and every queued or finished
 * job. The schema, the migration log and pg-boss's queues stay, so the
 * running server carries on as a new install.
 *
 * Every table is locked first, so nothing can be written between reading
 * which files are stored and removing the rows that say so. Returns the
 * organisations that were here and any stored file that isn't under its
 * organisation's own folder.
 */
export async function emptyInstall(tx: Transaction): Promise<{ orgIds: string[]; strayFiles: StoredKey[] }> {
  // Requests under way finish or give way; past this the deletion fails and nothing has changed.
  await tx.execute(sql`set local lock_timeout = '20s'`);
  const tables = await tablesIn(tx, "public");
  await tx.execute(sql`lock table ${list("public", tables)} in access exclusive mode`);
  const orgIds = (await tx.execute<{ id: string }>(sql`select id from public.organization`)).map((r) => r.id);
  const strayFiles = (await tx.execute<{ driver: string; key: string }>(sql`select storage_driver as driver, key from public.files where not starts_with(key, org_id || '/')`)).map((r) => ({ driver: r.driver, key: r.key }));
  await tx.execute(sql`truncate table ${list("public", tables)} restart identity cascade`);
  const jobs = (await tablesIn(tx, "pgboss")).filter((name) => !PGBOSS_KEPT.has(name));
  if (jobs.length) await tx.execute(sql`truncate table ${list("pgboss", jobs)} cascade`);
  return { orgIds, strayFiles };
}
