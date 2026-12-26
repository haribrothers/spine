"use client";

import { useCallback, useEffect, useState } from "react";
import { KeyRound, ShieldCheck, Smartphone } from "lucide-react";
import { Alert, AlertDescription, Badge, Button, Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, FormField, PasswordInput, Spinner } from "@spine/ui";
import { RECOVERY_CODES_LOW, type RecoveryCodes, type TwoFactorStatus } from "@spine/shared";
import { AccountCard } from "../../app/settings/panes/account-card";
import { useAccount } from "../../lib/account-context";
import { apiClient } from "../../lib/api-client";
import { refusal } from "../../lib/refusal";
import { useT } from "../../lib/i18n";
import { orgLocaleTag } from "../../lib/money";
import { useToast } from "../toast-host";
import { CodeField, useCodeField } from "./code-field";
import { RecoveryCodesPanel } from "./recovery-codes";
import { TwoFactorSetupSteps } from "./setup-steps";

/**
 * US-AUTH-20 (D-291) — `SettingsTwoFactor`: whether two-factor is on, how many
 * recovery codes are left, and turning it on, moving it to another phone, new
 * codes and turning it off, each in a dialog. `onChanged` is for the list of
 * devices under it, since turning it on signs the others out.
 */
export function TwoFactorCard({ onChanged }: { onChanged: () => void }) {
  const t = useT();
  const toast = useToast();
  const { refresh } = useAccount();
  const [status, setStatus] = useState<TwoFactorStatus | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<"setup" | "codes" | "off" | null>(null);

  const load = useCallback(
    () =>
      apiClient
        .get<TwoFactorStatus>("/users/me/two-factor")
        .then((next) => {
          setStatus(next);
          setFailed(false);
        })
        .catch(() => setFailed(true)),
    [],
  );
  useEffect(() => void load(), [load]);

  /** The rest of Settings asks for a code from now on, or stops asking. */
  const changed = () => {
    void load();
    void refresh().catch(() => undefined);
    onChanged();
  };
  const done = (title: string, description: string) => {
    setOpen(null);
    toast(title, description);
  };

  const on = status?.enabled ?? false;
  const left = status?.recoveryCodesLeft ?? 0;
  return (
    <AccountCard
      title={t("settings.twoFactor.title")}
      badge={status && <Badge className={on ? "bg-paid-bg text-paid" : undefined}>{on ? t("settings.twoFactor.on") : t("settings.twoFactor.off")}</Badge>}
      description={t("settings.twoFactor.description")}
      action={
        status && !on ? (
          <Button onClick={() => setOpen("setup")}>
            <ShieldCheck size={15} aria-hidden />
            {t("settings.twoFactor.turnOn")}
          </Button>
        ) : undefined
      }
    >
      {!status ? (
        failed ? (
          <p className="text-[13px] text-on-surface-muted">{t("settings.twoFactor.loadError")}</p>
        ) : (
          <Spinner />
        )
      ) : on ? (
        <div className="flex flex-col gap-3" data-testid="two-factor-on">
          <p className="text-[13px] text-on-surface">
            {t("settings.twoFactor.since", { count: left, date: status.since ? new Date(status.since).toLocaleDateString(orgLocaleTag(), { day: "numeric", month: "short", year: "numeric" }) : "" })}{" "}
            {status.required && t("settings.twoFactor.required")}
          </p>
          {left <= RECOVERY_CODES_LOW && (
            <Alert variant="warning">
              <AlertDescription>{t("settings.twoFactor.low", { count: left })}</AlertDescription>
            </Alert>
          )}
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" size="sm" onClick={() => setOpen("codes")}>
              <KeyRound size={14} aria-hidden />
              {t("settings.twoFactor.newCodes")}
            </Button>
            <Button variant="secondary" size="sm" onClick={() => setOpen("setup")}>
              <Smartphone size={14} aria-hidden />
              {t("settings.twoFactor.move")}
            </Button>
            {!status.required && (
              <Button variant="secondary" size="sm" onClick={() => setOpen("off")}>
                {t("settings.twoFactor.turnOff")}
              </Button>
            )}
          </div>
        </div>
      ) : null}
      <SetupDialog
        open={open === "setup"}
        moving={on}
        onClose={() => setOpen(null)}
        onTurnedOn={changed}
        onDone={(moved) => (moved ? done(t("settings.twoFactor.movedToast.title"), t("settings.twoFactor.movedToast.description")) : done(t("settings.twoFactor.onToast.title"), t("settings.twoFactor.onToast.description")))}
      />
      <NewCodesDialog open={open === "codes"} onClose={() => setOpen(null)} onMade={changed} onDone={() => done(t("settings.twoFactor.newCodesToast.title"), t("settings.twoFactor.newCodesToast.description"))} />
      <TurnOffDialog
        open={open === "off"}
        onClose={() => setOpen(null)}
        onDone={() => {
          changed();
          done(t("settings.twoFactor.offToast.title"), t("settings.twoFactor.offToast.description"));
        }}
      />
    </AccountCard>
  );
}

/** The codes are shown once, so only Done, after the tick, closes the dialog they're in. */
const unless = (showing: boolean, close: () => void) => (open: boolean) => {
  if (!open && !showing) close();
};

function SetupDialog({ open, moving, onClose, onTurnedOn, onDone }: { open: boolean; moving: boolean; onClose: () => void; onTurnedOn: () => void; onDone: (moved: boolean) => void }) {
  const t = useT();
  const [showing, setShowing] = useState(false);
  // As it was when the dialog opened: turning it on half way through doesn't change the title.
  const [wasOn, setWasOn] = useState(false);
  useEffect(() => {
    if (!open) return;
    setShowing(false);
    setWasOn(moving);
  }, [open]);
  return (
    <Dialog open={open} onOpenChange={unless(showing, onClose)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{wasOn ? t("settings.twoFactor.setup.moveTitle") : t("settings.twoFactor.setup.title")}</DialogTitle>
          <DialogDescription>{wasOn ? t("settings.twoFactor.setup.moveDescription") : t("settings.twoFactor.setup.description")}</DialogDescription>
        </DialogHeader>
        <TwoFactorSetupSteps
          inDialog
          onCancel={onClose}
          onTurnedOn={() => {
            setShowing(true);
            onTurnedOn();
          }}
          onDone={() => onDone(wasOn)}
        />
      </DialogContent>
    </Dialog>
  );
}

/** The password and a code, asked by the two dialogs under it. */
function usePasswordAndCode() {
  const t = useT();
  const code = useCodeField();
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<{ password?: string; form?: string }>({});
  const [busy, setBusy] = useState(false);
  return {
    ready: password !== "" && code.ready && !busy,
    busy,
    reset: () => {
      setPassword("");
      setErrors({});
      code.reset();
    },
    run: async (action: (body: { password: string; code?: string }) => Promise<void>) => {
      setErrors({});
      code.clearError();
      setBusy(true);
      try {
        await action({ password, ...code.body });
      } catch (err) {
        const why = refusal(err);
        const message = why?.message ?? t("settings.twoFactor.failed");
        if (why?.field === "password") setErrors({ password: message });
        else if (!code.refused(err)) setErrors({ form: message });
      } finally {
        setBusy(false);
      }
    },
    fields: (
      <>
        {errors.form && (
          <Alert variant="critical">
            <AlertDescription>{errors.form}</AlertDescription>
          </Alert>
        )}
        <FormField label={t("settings.twoFactor.password")} errorText={errors.password}>
          {(field) => <PasswordInput {...field} autoFocus autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />}
        </FormField>
        <CodeField state={code} disabled={busy} />
      </>
    ),
  };
}

function NewCodesDialog({ open, onClose, onMade, onDone }: { open: boolean; onClose: () => void; onMade: () => void; onDone: () => void }) {
  const t = useT();
  const form = usePasswordAndCode();
  const [codes, setCodes] = useState<string[] | null>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (!open) return;
    setCodes(null);
    setSaved(false);
    form.reset();
  }, [open]);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (codes) {
      if (saved) onDone();
      return;
    }
    void form.run(async (body) => {
      setCodes((await apiClient.post<RecoveryCodes>("/users/me/two-factor/recovery-codes", body)).recoveryCodes);
      onMade();
    });
  }

  return (
    <Dialog open={open} onOpenChange={unless(codes !== null, onClose)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("settings.twoFactor.newCodesDialog.title")}</DialogTitle>
          <DialogDescription>{t("settings.twoFactor.newCodesDialog.description")}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="flex min-h-0 flex-col max-md:contents">
          <DialogBody className="flex flex-col gap-4">{codes ? <RecoveryCodesPanel codes={codes} saved={saved} onSavedChange={setSaved} /> : form.fields}</DialogBody>
          <DialogFooter>
            {codes ? (
              <span />
            ) : (
              <Button type="button" variant="secondary" onClick={onClose}>
                {t("settings.twoFactor.cancel")}
              </Button>
            )}
            <Button type="submit" disabled={codes ? !saved : !form.ready}>
              {form.busy && <Spinner size="sm" />}
              {codes ? t("settings.twoFactor.done") : t("settings.twoFactor.newCodesDialog.submit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Its own question, so it isn't confirmed again (D-218). */
function TurnOffDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const t = useT();
  const form = usePasswordAndCode();
  useEffect(() => {
    if (open) form.reset();
  }, [open]);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    void form.run(async (body) => {
      await apiClient.post("/users/me/two-factor/turn-off", body);
      onDone();
    });
  }

  return (
    <Dialog open={open} onOpenChange={unless(false, onClose)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("settings.twoFactor.turnOffDialog.title")}</DialogTitle>
          <DialogDescription>{t("settings.twoFactor.turnOffDialog.description")}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="flex min-h-0 flex-col max-md:contents">
          <DialogBody className="flex flex-col gap-4">{form.fields}</DialogBody>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>
              {t("settings.twoFactor.cancel")}
            </Button>
            <Button type="submit" variant="danger" disabled={!form.ready}>
              {form.busy && <Spinner size="sm" />}
              {t("settings.twoFactor.turnOffDialog.submit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
