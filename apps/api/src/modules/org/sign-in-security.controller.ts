import { Body, Controller, Get, Put, UseInterceptors } from "@nestjs/common";
import { signInSecuritySchema, type SignInSecurity } from "@spine/shared";
import { OrgRoles, Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { IdempotencyInterceptor } from "../../common/idempotency.interceptor";
import { ZodValidationPipe } from "../../common/zod-validation.pipe";
import { requireOrgId } from "./settings.controller";
import { SignInSecurityService } from "./sign-in-security.service";

/** US-AUTH-22 — who has to have two-factor on. Owners only, to read and to change. */
@Controller("org/sign-in-security")
export class SignInSecurityController {
  constructor(private readonly signInSecurity: SignInSecurityService) {}

  @Get()
  @OrgRoles(["owner"])
  async get(@Session() session: UserSession): Promise<SignInSecurity> {
    return this.signInSecurity.get(requireOrgId(session));
  }

  @Put()
  @OrgRoles(["owner"])
  @UseInterceptors(IdempotencyInterceptor)
  async update(@Session() session: UserSession, @Body(new ZodValidationPipe(signInSecuritySchema)) body: SignInSecurity): Promise<SignInSecurity> {
    return this.signInSecurity.update(requireOrgId(session), session.user.id, body);
  }
}
