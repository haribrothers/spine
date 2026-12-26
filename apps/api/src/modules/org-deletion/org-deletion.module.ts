import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { EmailModule } from "../email/email.module";
import { FinalBackupService } from "./final-backup.service";
import { OrgDeletionController } from "./org-deletion.controller";
import { OrgDeletionService } from "./org-deletion.service";
import { OrgDeletionWorker } from "./org-deletion.worker";

/** US-SET-35 (D-290) — Settings › Data › Delete business. */
@Module({
  imports: [AuditModule, EmailModule],
  controllers: [OrgDeletionController],
  providers: [FinalBackupService, OrgDeletionService, OrgDeletionWorker],
})
export class OrgDeletionModule {}
