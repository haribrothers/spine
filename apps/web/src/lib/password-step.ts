import { authClient } from "./auth-client";
import { TOO_MANY_ATTEMPTS_MESSAGE, WRONG_CREDENTIALS_MESSAGE } from "./auth-messages";

export type PasswordStep =
  /** Signed in; `url` is where an agent's sign-in goes on to (US-MCP-03). */
  | { status: "in"; url?: string }
  /** The password is right and two-factor is on: no session yet (US-AUTH-21). */
  | { status: "code" }
  | { status: "refused"; message: string };

/** Where an agent's sign-in goes on to, from the answer to the password or the code. */
export function agentUrl(data: unknown): string | undefined {
  const next = data as { redirect?: boolean; url?: string } | null;
  return next?.redirect && next.url ? next.url : undefined;
}

/** US-AUTH-21 — the password step of every sign-in form: login, the session-expired dialog and after a reset. */
export async function passwordStep(email: string, password: string): Promise<PasswordStep> {
  const { data, error } = await authClient.signIn.email({ email, password });
  if (error) {
    const wrong = error.status === 401 || error.status === 400;
    return { status: "refused", message: error.status === 429 ? TOO_MANY_ATTEMPTS_MESSAGE : wrong ? WRONG_CREDENTIALS_MESSAGE : (error.message ?? WRONG_CREDENTIALS_MESSAGE) };
  }
  if ((data as { twoFactorRedirect?: boolean } | null)?.twoFactorRedirect) return { status: "code" };
  return { status: "in", url: agentUrl(data) };
}
