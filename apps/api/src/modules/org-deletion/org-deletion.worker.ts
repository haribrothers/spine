import { Injectable, Logger, OnModuleInit } from "@nestjs/common";
import { deleteSnapshots } from "../../db/migrate-on-start";
import { createStorageDrivers } from "../files/storage/storage-config";
import type { StorageDriverName } from "../files/storage/storage-driver";
import { QueueService } from "../queue/queue.service";
import type { StoredKey } from "./empty-install";

export const DELETED_BUSINESS_FILES_QUEUE = "deleted-business-files";

export interface DeletedBusinessFiles {
  orgIds: string[];
  strayFiles: StoredKey[];
  deletedAt: string;
}

/**
 * US-SET-35 — after the database has been emptied: removes the stored files
 * and the pre-upgrade snapshots. A failure (the storage can't be reached)
 * fails the job, which is tried again until everything is gone; each part is
 * attempted every time, so one that's unreachable never holds up the others.
 */
@Injectable()
export class OrgDeletionWorker implements OnModuleInit {
  private readonly logger = new Logger(OrgDeletionWorker.name);

  constructor(private readonly queue: QueueService) {}

  async onModuleInit() {
    await this.queue.work<DeletedBusinessFiles>(DELETED_BUSINESS_FILES_QUEUE, async (job) => this.remove(job.data));
  }

  async remove(data: DeletedBusinessFiles): Promise<void> {
    const { readers } = createStorageDrivers();
    const problems: string[] = [];
    const attempt = (work: Promise<unknown>) => work.then(() => undefined, (err: unknown) => void problems.push(err instanceof Error ? err.message : String(err)));
    for (const driver of Object.values(readers)) {
      for (const orgId of data.orgIds) await attempt(driver.deleteAllFor(orgId));
    }
    for (const file of data.strayFiles) {
      const driver = readers[file.driver as StorageDriverName];
      // Storage that's no longer set up on this server can't be reached to be cleared.
      if (!driver) problems.push(`the ${file.driver} storage isn't set up any more`);
      else await attempt(driver.delete(file.key));
    }
    await attempt(deleteSnapshots(new Date(data.deletedAt)));
    if (problems.length) throw new Error(`Some of the deleted business's files are still stored; trying again later. ${problems[0]}`);
    this.logger.log("Every stored file and snapshot of the deleted business is gone.");
  }
}
