import type { INestApplication } from "@nestjs/common";

/**
 * US-OPS-18 (security review) — Spine runs behind a reverse proxy (Caddy in
 * docker-compose, Traefik on Coolify) on the same host or private network.
 * Trusting it makes `req.ip` the visitor's address from X-Forwarded-For, so
 * the public routes' rate limits apply per visitor, not once for everyone
 * behind the proxy. Only loopback and private-network proxies are trusted,
 * so a visitor on the internet can't set their own address. `TRUST_PROXY`
 * overrides it with any Express `trust proxy` value (e.g. `false` when the
 * API is reached directly).
 */
export const DEFAULT_TRUST_PROXY = "loopback, linklocal, uniquelocal";

/** `req.ip`, handed on to Better Auth, which reads headers and not the Express request. */
export const CLIENT_IP_HEADER = "x-spine-client-ip";

export function trustProxy(app: INestApplication, value = process.env.TRUST_PROXY?.trim() || DEFAULT_TRUST_PROXY): void {
  const parsed = value === "false" ? false : value === "true" ? true : /^\d+$/.test(value) ? Number(value) : value;
  const http = app.getHttpAdapter().getInstance() as { set(key: string, value: unknown): void; use(handler: (req: { ip?: string; headers: Record<string, unknown> }, res: unknown, next: () => void) => void): void };
  http.set("trust proxy", parsed);
  // Written over whatever the visitor sent under this name.
  http.use((req, _res, next) => {
    if (req.ip) req.headers[CLIENT_IP_HEADER] = req.ip === "::1" ? "127.0.0.1" : req.ip;
    else delete req.headers[CLIENT_IP_HEADER];
    next();
  });
}
