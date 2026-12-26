"use client";

import { useEffect, useRef, useState } from "react";
import { Copy, ExternalLink } from "lucide-react";
import { Alert, AlertDescription, Button, DialogBody, DialogFooter, FormField, Input, PasswordInput, Spinner, Stepper } from "@spine/ui";
import type { RecoveryCodes, TwoFactorSetup } from "@spine/shared";
import { apiClient } from "../../lib/api-client";
import { refusal } from "../../lib/refusal";
import { useT } from "../../lib/i18n";
import { useToast } from "../toast-host";
import { CodeField, useCodeField } from "./code-field";
import { sixDigits } from "./code-step";
import { RecoveryCodesPanel } from "./recovery-codes";

type Step = { at: "password" } | { at: "scan"; setup: TwoFactorSetup } | { at: "save"; codes: string[] };

/**
 * US-AUTH-20 (D-291) — `TwoFactorSetup`, one step at a time: the password,
 * the QR code (or its key) with the first code from the app, then the
 * recovery codes. Two-factor is on only once that first code is right. The
 * same steps fill a dialog in Settings and the page someone lands on when the
 * business requires it (US-AUTH-22), where there's nothing to cancel to.
 */
export function TwoFactorSetupSteps({ inDialog = false, email, onCancel, onTurnedOn, onDone }: { inDialog?: boolean; email?: string; onCancel?: () => void; /** It's on, and the codes are showing. */ onTurnedOn?: () => void; onDone: () => void }) {
  const t = useT();
  const toast = useToast();
  const oldCode = useCodeField();
  const [step, setStep] = useState<Step>({ at: "password" });
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<{ password?: string; code?: string; form?: string }>({});

  // Each step replaces the last, so the keyboard and screen readers go to it.
  const current = useRef<HTMLDivElement>(null);
  const shown = useRef(step.at);
  useEffect(() => {
    if (shown.current === step.at) return;
    shown.current = step.at;
    if (step.at !== "password") current.current?.focus();
  }, [step.at]);

  async function start() {
    const setup = await apiClient.post<TwoFactorSetup>("/users/me/two-factor/setup", { password, ...oldCode.body });
    setPassword("");
    oldCode.reset();
    setStep({ at: "scan", setup });
  }

  async function confirm() {
    const { recoveryCodes } = await apiClient.post<RecoveryCodes>("/users/me/two-factor/confirm", { code });
    setCode("");
    setStep({ at: "save", codes: recoveryCodes });
    onTurnedOn?.();
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (step.at === "save") {
      if (saved) onDone();
      return;
    }
    setErrors({});
    oldCode.clearError();
    setBusy(true);
    try {
      await (step.at === "password" ? start() : confirm());
    } catch (err) {
      const why = refusal(err);
      const message = why?.message ?? t("settings.twoFactor.failed");
      if (step.at === "scan" && why?.field === "code") {
        setCode("");
        setErrors({ code: message });
      } else if (why?.field === "password") setErrors({ password: message });
      else if (!oldCode.refused(err)) {
        // The key waited too long for its first code: a new one starts from the password.
        if (why?.error === "SETUP_ENDED") setStep({ at: "password" });
        setErrors({ form: message });
      }
    } finally {
      setBusy(false);
    }
  }

  async function copyKey(key: string) {
    try {
      await navigator.clipboard.writeText(key.replace(/ /g, ""));
      toast(t("settings.twoFactor.setup.keyCopied"), t("settings.twoFactor.setup.keyCopiedDescription"));
    } catch {
      toast(t("settings.twoFactor.codes.copyError"), t("settings.twoFactor.codes.copyErrorDescription"));
    }
  }

  const steps = [
    { key: "password", label: t("settings.twoFactor.stepPassword") },
    { key: "scan", label: t("settings.twoFactor.stepScan") },
    { key: "save", label: t("settings.twoFactor.stepSave") },
  ];
  const ready = step.at === "password" ? password !== "" && oldCode.ready : step.at === "scan" ? code.length === 6 : saved;

  const at = steps.findIndex((s) => s.key === step.at);
  const body = (
    <div ref={current} tabIndex={-1} role="group" aria-label={steps[at]!.label} className="flex flex-col gap-4 focus:outline-none">
      <Stepper steps={steps} currentIndex={at} />
      {errors.form && (
        <Alert variant="critical">
          <AlertDescription>{errors.form}</AlertDescription>
        </Alert>
      )}
      {step.at === "password" && (
        <>
          <p className="text-[13px] text-on-surface">{t("settings.twoFactor.setup.confirmYou")}</p>
          <FormField label={t("settings.twoFactor.password")} errorText={errors.password}>
            {(field) => <PasswordInput {...field} autoFocus autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />}
          </FormField>
          <CodeField state={oldCode} disabled={busy} />
        </>
      )}
      {step.at === "scan" && (
        <>
          <p className="text-[13px] text-on-surface">{t("settings.twoFactor.setup.scan")}</p>
          {/* Black on white in both themes: some phones can't read an inverted code. */}
          <img src={step.setup.qr} alt={t("settings.twoFactor.setup.qrAlt")} width={192} height={192} className="self-center rounded-md border border-border" />
          <div className="flex flex-col gap-1.5">
            <p className="text-[13px] text-on-surface-muted">{t("settings.twoFactor.setup.cantScan")}</p>
            <div className="flex items-center gap-2">
              <code className="min-w-0 flex-1 rounded-md border border-border bg-surface-sunken px-3 py-2 text-[13px] text-on-surface [overflow-wrap:anywhere]" data-testid="two-factor-key">
                {step.setup.key}
              </code>
              <Button type="button" variant="secondary" onClick={() => void copyKey(step.setup.key)}>
                <Copy size={15} aria-hidden />
                {t("settings.twoFactor.setup.copyKey")}
              </Button>
            </div>
            {/* A phone can't scan its own screen. */}
            <Button asChild variant="secondary" className="self-start md:hidden">
              <a href={step.setup.uri}>
                <ExternalLink size={15} aria-hidden />
                {t("settings.twoFactor.setup.openApp")}
              </a>
            </Button>
          </div>
          <FormField label={t("settings.twoFactor.setup.code")} helperText={t("settings.twoFactor.setup.codeHelper")} errorText={errors.code}>
            {(field) => (
              <Input {...field} inputMode="numeric" autoComplete="one-time-code" transform={sixDigits} value={code} onChange={(e) => setCode(e.target.value)} className="max-w-48 font-mono text-[16px] tracking-[0.2em]" required />
            )}
          </FormField>
        </>
      )}
      {step.at === "save" && <RecoveryCodesPanel codes={step.codes} email={email} saved={saved} onSavedChange={setSaved} />}
    </div>
  );

  const actions = (
    <>
      {step.at === "scan" ? (
        <Button
          type="button"
          variant="secondary"
          disabled={busy}
          onClick={() => {
            setErrors({});
            setCode("");
            setStep({ at: "password" });
          }}
        >
          {t("settings.twoFactor.back")}
        </Button>
      ) : step.at === "password" && onCancel ? (
        <Button type="button" variant="secondary" disabled={busy} onClick={onCancel}>
          {t("settings.twoFactor.cancel")}
        </Button>
      ) : (
        // Keeps the action on the right.
        <span />
      )}
      <Button type="submit" disabled={busy || !ready}>
        {busy && <Spinner size="sm" />}
        {step.at === "save" ? t("settings.twoFactor.done") : t("settings.twoFactor.continue")}
      </Button>
    </>
  );

  return inDialog ? (
    <form onSubmit={submit} className="flex min-h-0 flex-col max-md:contents" data-testid="two-factor-setup">
      <DialogBody>{body}</DialogBody>
      <DialogFooter>{actions}</DialogFooter>
    </form>
  ) : (
    <form onSubmit={submit} className="mt-6 flex flex-col gap-5" data-testid="two-factor-setup">
      {body}
      <div className="flex items-center justify-between gap-2">{actions}</div>
    </form>
  );
}
