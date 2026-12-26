import type { UserSession } from "@thallesp/nestjs-better-auth";
import type { Request } from "express";
import type { RequestFrom } from "./notice";

/** Who's asking, in which business, and where from (named in the emails about it). */
export interface Who {
  userId: string;
  orgId: string | null;
  from: RequestFrom;
}

export const requestFrom = (request: Request): RequestFrom => ({ userAgent: request.headers["user-agent"] ?? null, ip: request.ip ?? null });

export const whoIs = (session: UserSession, request: Request): Who => ({
  userId: session.user.id,
  orgId: (session.session as { activeOrganizationId?: string | null }).activeOrganizationId ?? null,
  from: requestFrom(request),
});
