import { Body, Controller, Get, HttpCode, Post, Req, UseInterceptors } from "@nestjs/common";
import { confirmTwoFactorSchema, passwordAndCodeSchema, setUpTwoFactorSchema, type ConfirmTwoFactor, type PasswordAndCode, type RecoveryCodes, type SetUpTwoFactor, type TwoFactorSetup, type TwoFactorStatus } from "@spine/shared";
import { Session, type UserSession } from "@thallesp/nestjs-better-auth";
import type { Request } from "express";
import { AllowBeforeTwoFactor } from "../../auth/two-factor/two-factor-setup.guard";
import { whoIs } from "../../auth/two-factor/who";
import { AnswerShownOnce, IdempotencyInterceptor } from "../../common/idempotency.interceptor";
import { ZodValidationPipe } from "../../common/zod-validation.pipe";
import { TwoFactorService } from "./two-factor.service";

/** US-AUTH-20 — the caller's own two-factor sign-in, whatever their role. Every change asks for the password again. */
@Controller("users/me/two-factor")
export class TwoFactorController {
  constructor(private readonly twoFactor: TwoFactorService) {}

  @Get()
  @AllowBeforeTwoFactor()
  async status(@Session() session: UserSession, @Req() request: Request): Promise<TwoFactorStatus> {
    return this.twoFactor.status(whoIs(session, request));
  }

  @Post("setup")
  @HttpCode(200)
  @AllowBeforeTwoFactor()
  @AnswerShownOnce()
  @UseInterceptors(IdempotencyInterceptor)
  async setUp(@Session() session: UserSession, @Req() request: Request, @Body(new ZodValidationPipe(setUpTwoFactorSchema)) body: SetUpTwoFactor): Promise<TwoFactorSetup> {
    return this.twoFactor.setUp(whoIs(session, request), body);
  }

  @Post("confirm")
  @HttpCode(200)
  @AllowBeforeTwoFactor()
  @AnswerShownOnce()
  @UseInterceptors(IdempotencyInterceptor)
  async confirm(@Session() session: UserSession, @Req() request: Request, @Body(new ZodValidationPipe(confirmTwoFactorSchema)) body: ConfirmTwoFactor): Promise<RecoveryCodes> {
    return this.twoFactor.confirm(whoIs(session, request), (session.session as { id?: string }).id ?? null, body.code);
  }

  @Post("recovery-codes")
  @HttpCode(200)
  @AnswerShownOnce()
  @UseInterceptors(IdempotencyInterceptor)
  async newCodes(@Session() session: UserSession, @Req() request: Request, @Body(new ZodValidationPipe(passwordAndCodeSchema)) body: PasswordAndCode): Promise<RecoveryCodes> {
    return this.twoFactor.newCodes(whoIs(session, request), body);
  }

  @Post("turn-off")
  @HttpCode(200)
  @UseInterceptors(IdempotencyInterceptor)
  async turnOff(@Session() session: UserSession, @Req() request: Request, @Body(new ZodValidationPipe(passwordAndCodeSchema)) body: PasswordAndCode): Promise<{ enabled: false }> {
    await this.twoFactor.turnOff(whoIs(session, request), body);
    return { enabled: false };
  }
}
