"use client";

import { useRef, useState } from "react";
import { Button, FormField, Input, Spinner } from "@spine/ui";
import { codeStepProblem } from "@spine/shared";
import { authClient } from "../../lib/auth-client";
import { useT } from "../../lib/i18n";
import { agentUrl } from "../../lib/password-step";

export const sixDigits = (text: string) => text.replace(/\D/g, "").slice(0, 6);

/**
 * US-AUTH-21 (D-291) — `AuthTwoFactor`: the code that finishes signing in, in
 * place of the password form. Six digits are checked as soon as they're typed
 * or pasted; a recovery code waits for Log in. `heading` draws the title and
 * the line under it, since a page and a dialog show theirs differently.
 */
export function CodeStep({
  heading,
  onSignedIn,
  onStartOver,
  startOverLabel,
  size = "touch",
}: {
  heading: (title: string, body: string) => React.ReactNode;
  /** `url` is where an agent's sign-in goes on to. */
  onSignedIn: (url?: string) => void;
  /** Back to the password; `message` says why when it wasn't their choice. */
  onStartOver: (message?: string) => void;
  startOverLabel: string;
  size?: "touch" | "default";
}) {
  const t = useT();
  const [recovery, setRecovery] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | undefined>();
  const [checking, setChecking] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const busy = useRef(false);

  async function check(typed: string) {
    if (busy.current || !typed) return;
    busy.current = true;
    setError(undefined);
    setChecking(true);
    const { data, error: refused } = recovery
      ? await authClient.twoFactor.verifyBackupCode({ code: typed.trim() }).catch(() => ({ data: null, error: { status: 0, code: undefined } }))
      : await authClient.twoFactor.verifyTotp({ code: typed }).catch(() => ({ data: null, error: { status: 0, code: undefined } }));
    busy.current = false;
    if (!refused) return onSignedIn(agentUrl(data));
    const problem = codeStepProblem(refused, recovery);
    if (problem.startOver) return onStartOver(problem.message);
    setChecking(false);
    setError(problem.message);
    if (!recovery) setCode("");
    field.current?.focus();
  }

  function swap() {
    setRecovery((was) => !was);
    setCode("");
    setError(undefined);
  }

  return (
    <div data-testid="code-step">
      {heading(recovery ? t("auth.codeStep.recoveryTitle") : t("auth.codeStep.title"), recovery ? t("auth.codeStep.recoveryBody") : t("auth.codeStep.body"))}
      <form
        className="mt-6 flex flex-col gap-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void check(code);
        }}
      >
        {recovery ? (
          <FormField key="recovery" label={t("auth.codeStep.recoveryCode")} errorText={error} required>
            {(props) => (
              <Input {...props} ref={field} autoFocus autoComplete="off" autoCapitalize="none" spellCheck={false} value={code} onChange={(e) => setCode(e.target.value)} readOnly={checking} className="font-mono" />
            )}
          </FormField>
        ) : (
          <FormField key="app" label={t("auth.codeStep.code")} errorText={error} required>
            {(props) => (
              <Input
                {...props}
                ref={field}
                autoFocus
                inputMode="numeric"
                autoComplete="one-time-code"
                transform={sixDigits}
                value={code}
                onChange={(e) => {
                  setCode(e.target.value);
                  if (e.target.value.length === 6) void check(e.target.value);
                }}
                readOnly={checking}
                className="font-mono text-[18px] tracking-[0.3em]"
              />
            )}
          </FormField>
        )}
        <Button type="submit" size={size} disabled={checking || (recovery ? !code.trim() : code.length < 6)}>
          {checking && <Spinner size="sm" />}
          {checking ? t("auth.login.loggingIn") : t("auth.actions.logIn")}
        </Button>
      </form>
      <div className="mt-5 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[13px]">
        <button type="button" onClick={swap} className="rounded-sm text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
          {recovery ? t("auth.codeStep.useApp") : t("auth.codeStep.useRecovery")}
        </button>
        <button type="button" onClick={() => onStartOver()} className="rounded-sm text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
          {startOverLabel}
        </button>
      </div>
      {recovery && <p className="mt-4 text-[13px] text-on-surface-muted">{t("auth.codeStep.lostBoth")}</p>}
    </div>
  );
}
