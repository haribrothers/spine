import { Body, Controller, Delete, Get, HttpCode, Post, Res, UseInterceptors } from "@nestjs/common";
import { OrgRoles, Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { deleteBusinessSchema, startDeletionBackupSchema, type BusinessDeleted, type BusinessDeletionStatus, type DeleteBusiness, type StartDeletionBackup } from "@spine/shared";
import type { Response } from "express";
import { IdempotencyInterceptor } from "../../common/idempotency.interceptor";
import { ZodValidationPipe } from "../../common/zod-validation.pipe";
import { requireOrgId } from "../org/settings.controller";
import { OrgDeletionService } from "./org-deletion.service";

/** US-SET-35 (D-290) — Owners only here; the service narrows every route to the Primary Owner. */
@Controller("org")
export class OrgDeletionController {
  constructor(private readonly deletion: OrgDeletionService) {}

  @Get("deletion")
  @OrgRoles(["owner"])
  async status(@Session() session: UserSession): Promise<BusinessDeletionStatus> {
    return this.deletion.status(requireOrgId(session), session.user.id);
  }

  @Post("deletion/backup")
  @HttpCode(202)
  @OrgRoles(["owner"])
  @UseInterceptors(IdempotencyInterceptor)
  async backUp(@Session() session: UserSession, @Body(new ZodValidationPipe(startDeletionBackupSchema)) body: StartDeletionBackup): Promise<BusinessDeletionStatus> {
    return this.deletion.startBackup(requireOrgId(session), session.user.id, body);
  }

  @Get("deletion/backup/download")
  @OrgRoles(["owner"])
  async download(@Session() session: UserSession, @Res() res: Response): Promise<void> {
    await this.deletion.sendBackup(requireOrgId(session), session.user.id, res);
  }

  @Delete()
  @OrgRoles(["owner"])
  @UseInterceptors(IdempotencyInterceptor)
  async remove(@Session() session: UserSession, @Body(new ZodValidationPipe(deleteBusinessSchema)) body: DeleteBusiness): Promise<BusinessDeleted> {
    return this.deletion.deleteBusiness(requireOrgId(session), session.user.id, body);
  }
}
