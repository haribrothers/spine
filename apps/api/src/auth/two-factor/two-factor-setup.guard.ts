import { CanActivate, ExecutionContext, ForbiddenException, HttpException, Inject, Injectable, SetMetadata } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { CLIENT_TOO_OLD_ERROR, CLIENT_VERSION_HEADER, TWO_FACTOR_APP_TOO_OLD_MESSAGE, TWO_FACTOR_CLIENT_HEADER, TWO_FACTOR_SETUP_REQUIRED_ERROR, TWO_FACTOR_SETUP_REQUIRED_MESSAGE } from "@spine/shared";
import { fromNodeHeaders } from "better-auth/node";
import type { Database } from "../../db/client";
import { DATABASE } from "../../db/db.module";
import { auth } from "../auth";
import { loadRequirement, twoFactorState } from "./requirement";

const ALLOW_KEY = "allowBeforeTwoFactor";

/** A route someone can use while they still have to turn on two-factor (who they are; turning it on). */
export const AllowBeforeTwoFactor = () => SetMetadata(ALLOW_KEY, true);

/**
 * US-AUTH-22 (D-291) — while an Owner requires two-factor for this person's
 * role and it isn't on, every signed-in request but the few marked
 * `@AllowBeforeTwoFactor()` is answered 403 `TWO_FACTOR_SETUP_REQUIRED`, for
 * the web app, the field app and connected agents alike. The apps send them to
 * set it up. A field app that can't is told to update (US-MOB-32).
 */
@Injectable()
export class TwoFactorSetupGuard implements CanActivate {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== "http") return true;
    if (this.reflector.getAllAndOverride<boolean>(ALLOW_KEY, [context.getHandler(), context.getClass()])) return true;
    const request = context.switchToHttp().getRequest();
    const session = request.session ?? (await auth.api.getSession({ headers: request.headers ? fromNodeHeaders(request.headers) : new Headers() }));
    const userId: string | undefined = session?.user?.id;
    const orgId: string | undefined = session?.session?.activeOrganizationId;
    if (!userId || !orgId || (await loadRequirement(this.db, orgId)) === "nobody") return true;
    const { enabled, required } = await twoFactorState(this.db, orgId, userId);
    if (enabled || !required) return true;
    const oldApp = request.headers?.[CLIENT_VERSION_HEADER.toLowerCase()] && !request.headers[TWO_FACTOR_CLIENT_HEADER.toLowerCase()];
    if (oldApp) throw new HttpException({ statusCode: 426, error: CLIENT_TOO_OLD_ERROR, message: TWO_FACTOR_APP_TOO_OLD_MESSAGE }, 426);
    throw new ForbiddenException({ statusCode: 403, error: TWO_FACTOR_SETUP_REQUIRED_ERROR, message: TWO_FACTOR_SETUP_REQUIRED_MESSAGE });
  }
}
