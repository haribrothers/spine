import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { apiRequest, type Method, type RequestOptions } from "../api/request";
import { AccessRemovedError, PasswordChangeRequiredError, SessionExpiredError, TwoFactorSetupRequiredError, UpdateRequiredError } from "../api/errors";
import { codeSignIn, CodeRefusedError, discoverServer, fetchMember, passwordSignIn, revokeSession, SignInError, SIGN_IN_FAILED_MESSAGE, type ServerInfo, type SignInField } from "./sign-in";
import { clearSession, loadLastSignIn, loadSession, saveSession, type StoredSession } from "./storage";
import { cache } from "../cache/cache-store";
import { outbox } from "../outbox/outbox";
import { setFormatLocale } from "../i18n";

export type SessionState =
  | { status: "loading" }
  | { status: "signedOut"; notice?: string; lastServer?: string; lastEmail?: string }
  | { status: "signedIn"; session: StoredSession };

/** US-MOB-32 — the password was right and the code comes next. Kept in memory only, by the screen asking for it. */
export type WaitingSignIn = ServerInfo & { step: string };

export type SignInResult = { ok: true } | { ok: false; waiting: WaitingSignIn } | { ok: false; waiting?: undefined; field: SignInField; message: string };

export type CodeResult = { ok: true } | { ok: false; message: string; startOver: boolean };

interface SessionContextValue {
  state: SessionState;
  /** True after any request answered 426 CLIENT_TOO_OLD (US-MOB-10). */
  updateRequired: boolean;
  signIn: (server: string, email: string, password: string) => Promise<SignInResult>;
  /** US-MOB-32 — the code that finishes a waiting sign-in. */
  enterCode: (waiting: WaitingSignIn, code: string, recovery: boolean) => Promise<CodeResult>;
  signOut: (notice?: string) => Promise<void>;
  /** The most recent signed-in session, kept after sign-out so screens that are unmounting can still render. */
  lastSession: StoredSession | null;
  /** Calls the API as the signed-in person; a removed or expired session signs out, 426 shows the update screen. */
  request: <T>(method: Method, path: string, options?: Omit<RequestOptions, "token">) => Promise<T>;
  /** US-TEAM-24 — saves the password they chose after an Owner set one; the app opens once it's saved. */
  choosePassword: (newPassword: string) => Promise<void>;
  /** US-MOB-32 — two-factor is on and the recovery codes are saved: the app opens. */
  twoFactorSetUp: () => Promise<void>;
}

/** Exported for tests, which render screens with a fixed session. */
export const SessionContext = createContext<SessionContextValue | null>(null);
export type { SessionContextValue };

export function useSession(): SessionContextValue {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error("useSession must be used within a SessionProvider");
  return ctx;
}

/**
 * The signed-in session, for screens under a signed-in route. While signing
 * out, those screens can render once more before they unmount, so this falls
 * back to the last session rather than throwing.
 */
export function useSignedInSession(): StoredSession {
  const { state, lastSession } = useSession();
  const session = state.status === "signedIn" ? state.session : lastSession;
  if (!session) throw new Error("useSignedInSession needs a signed-in session");
  return session;
}

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<SessionState>({ status: "loading" });
  // US-OPS-16: dates and numbers in the app and the component library follow the business's locale.
  const memberLocale = state.status === "signedIn" ? state.session.member.locale : undefined;
  useEffect(() => setFormatLocale(memberLocale), [memberLocale]);
  const [updateRequired, setUpdateRequired] = useState(false);
  const [lastSession, setLastSession] = useState<StoredSession | null>(null);
  const sessionRef = useRef<StoredSession | null>(null);

  /**
   * `discardOutbox`: signing out or losing access deletes what's waiting
   * (the warning said so, US-MOB-02); an expired session keeps it, to send
   * once the same person signs in again.
   */
  const endSession = useCallback(async (notice?: string, options: { discardOutbox?: boolean } = {}) => {
    const session = sessionRef.current;
    sessionRef.current = null;
    await clearSession();
    // The cached jobs, expenses and notifications are this person's: gone with the session.
    await cache.clear();
    if (options.discardOutbox) await outbox.clear();
    const last = await loadLastSignIn();
    setState({ status: "signedOut", notice, lastServer: last?.server ?? session?.server, lastEmail: last?.email ?? session?.member.email });
  }, []);

  /** Updates the signed-in person's profile (kept on the phone with the session). */
  const setMember = useCallback(async (patch: Partial<StoredSession["member"]>) => {
    const session = sessionRef.current;
    if (!session) return;
    const next = { ...session, member: { ...session.member, ...patch } };
    sessionRef.current = next;
    await saveSession(next);
    setState({ status: "signedIn", session: next });
  }, []);

  const handleError = useCallback(
    (error: unknown) => {
      if (error instanceof PasswordChangeRequiredError) void setMember({ mustChangePassword: true });
      else if (error instanceof TwoFactorSetupRequiredError) void setMember({ mustSetUpTwoFactor: true });
      else if (error instanceof AccessRemovedError) void endSession(error.message, { discardOutbox: true });
      else if (error instanceof SessionExpiredError) void endSession(error.message);
      else if (error instanceof UpdateRequiredError) setUpdateRequired(true);
    },
    [endSession, setMember],
  );

  const request = useCallback(
    async <T,>(method: Method, path: string, options: Omit<RequestOptions, "token"> = {}): Promise<T> => {
      const session = sessionRef.current;
      if (!session) throw new SessionExpiredError();
      try {
        const result = await apiRequest<T>(session.apiBase, method, path, { ...options, token: session.token });
        setUpdateRequired(false);
        return result;
      } catch (error) {
        handleError(error);
        throw error;
      }
    },
    [handleError],
  );

  // Reopening the app: straight to Today with the saved session, then refresh
  // the profile quietly — a removed membership signs out with its notice.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const saved = await loadSession();
      if (cancelled) return;
      if (!saved) {
        const last = await loadLastSignIn();
        setState({ status: "signedOut", lastServer: last?.server, lastEmail: last?.email });
        return;
      }
      sessionRef.current = saved;
      setState({ status: "signedIn", session: saved });
      try {
        const member = await fetchMember(saved.apiBase, saved.token);
        if (cancelled || sessionRef.current?.token !== saved.token) return;
        const refreshed = { ...saved, member };
        sessionRef.current = refreshed;
        await saveSession(refreshed);
        setState({ status: "signedIn", session: refreshed });
      } catch (error) {
        handleError(error);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [handleError]);

  /** Opens the app with a new session token. */
  const enter = useCallback(async ({ server, apiBase, appUrl }: ServerInfo, token: string) => {
    const member = await fetchMember(apiBase, token);
    const session: StoredSession = { server, apiBase, appUrl, token, member };
    sessionRef.current = session;
    await saveSession(session);
    setUpdateRequired(false);
    setState({ status: "signedIn", session });
  }, []);

  const signIn = useCallback(async (server: string, email: string, password: string): Promise<SignInResult> => {
    try {
      const info = await discoverServer(server);
      const answer = await passwordSignIn(info.apiBase, email, password);
      if ("step" in answer) return { ok: false, waiting: { ...info, step: answer.step } };
      await enter(info, answer.token);
      return { ok: true };
    } catch (error) {
      if (error instanceof SignInError) return { ok: false, field: error.field, message: error.message };
      if (error instanceof AccessRemovedError) return { ok: false, field: "form", message: error.message };
      if (error instanceof UpdateRequiredError) {
        setUpdateRequired(true);
        return { ok: false, field: "form", message: error.message };
      }
      return { ok: false, field: "form", message: SIGN_IN_FAILED_MESSAGE };
    }
  }, [enter]);

  const enterCode = useCallback(async (waiting: WaitingSignIn, code: string, recovery: boolean): Promise<CodeResult> => {
    try {
      await enter(waiting, await codeSignIn(waiting.apiBase, waiting.step, code, recovery));
      return { ok: true };
    } catch (error) {
      if (error instanceof CodeRefusedError) return { ok: false, message: error.message, startOver: error.startOver };
      if (error instanceof UpdateRequiredError) setUpdateRequired(true);
      // The code was right and is used up, so there's nothing left to type here.
      const message = error instanceof AccessRemovedError || error instanceof UpdateRequiredError ? error.message : SIGN_IN_FAILED_MESSAGE;
      return { ok: false, message, startOver: true };
    }
  }, [enter]);

  const signOut = useCallback(
    async (notice?: string) => {
      const session = sessionRef.current;
      if (session) await revokeSession(session.apiBase, session.token);
      await endSession(notice, { discardOutbox: true });
    },
    [endSession],
  );

  const choosePassword = useCallback(
    async (newPassword: string) => {
      await request("PUT", "/org/members/me/password", { body: { newPassword }, idempotencyKey: `choose-password-${Date.now()}-${Math.random().toString(36).slice(2)}` });
      await setMember({ mustChangePassword: false, passwordSetBy: null });
    },
    [request, setMember],
  );

  const twoFactorSetUp = useCallback(() => setMember({ mustSetUpTwoFactor: false }), [setMember]);

  useEffect(() => {
    if (state.status === "signedIn") setLastSession(state.session);
  }, [state]);

  const value = useMemo(() => ({ state, updateRequired, lastSession, signIn, enterCode, signOut, request, choosePassword, twoFactorSetUp }), [state, updateRequired, lastSession, signIn, enterCode, signOut, request, choosePassword, twoFactorSetUp]);
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}
