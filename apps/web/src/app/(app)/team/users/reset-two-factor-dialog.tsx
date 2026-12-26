"use client";

import { useEffect, useState } from "react";
import { KeyRound, LogOut, Mail } from "lucide-react";
import { Alert, AlertDescription, Button, Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, FormField, PasswordInput, Spinner } from "@spine/ui";
import { CodeField, useCodeField } from "../../../../components/two-factor/code-field";
import { apiClient } from "../../../../lib/api-client";
import { refusal } from "../../../../lib/refusal";
import { useT } from "../../../../lib/i18n";
import type { MemberRow } from "../../../../lib/members";

/**
 * US-AUTH-22 (D-291) — `ResetTwoFactorDialog`: an Owner lets a Staff or Field
 * member back in who has lost their phone and codes, with the Owner's own
 * password (and code, when theirs is on). It says what happens first.
 */
export function ResetTwoFactorDialog({ member, onOpenChange, onReset }: { member: MemberRow | null; onOpenChange: (open: boolean) => void; onReset: (member: MemberRow) => void }) {
  const t = useT();
  const code = useCodeField();
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<{ password?: string; form?: string }>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!member) return;
    setPassword("");
    setErrors({});
    code.reset();
  }, [member]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!member || busy) return;
    setBusy(true);
    setErrors({});
    code.clearError();
    try {
      await apiClient.post(`/org/members/${member.id}/reset-two-factor`, { password, ...code.body });
      onReset(member);
    } catch (err) {
      const why = refusal(err);
      const message = why?.message ?? t("team.resetTwoFactorDialog.failed");
      if (why?.field === "password") setErrors({ password: message });
      else if (!code.refused(err)) setErrors({ form: message });
    } finally {
      setBusy(false);
    }
  }

  const first = member?.name.split(" ")[0] ?? "";
  return (
    <Dialog open={member !== null} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("team.resetTwoFactorDialog.title", { name: member?.name ?? "" })}</DialogTitle>
          <DialogDescription>{t("team.resetTwoFactorDialog.description", { first })}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="flex min-h-0 flex-col max-md:contents">
          <DialogBody className="flex flex-col gap-4">
            {errors.form && (
              <Alert variant="critical">
                <AlertDescription>{errors.form}</AlertDescription>
              </Alert>
            )}
            <div className="rounded-lg border border-due-soon-bg bg-due-soon-bg/50 px-3 py-2.5 text-[13px] text-on-surface" data-testid="reset-what-happens">
              <p className="mb-1.5 font-semibold">{t("team.resetTwoFactorDialog.whatHappens")}</p>
              <ul className="flex flex-col gap-1.5">
                {(
                  [
                    [KeyRound, t("team.resetTwoFactorDialog.off", { first })],
                    [LogOut, t("team.resetTwoFactorDialog.signedOut", { first })],
                    [Mail, t("team.resetTwoFactorDialog.weEmail", { first })],
                  ] as const
                ).map(([Icon, line]) => (
                  <li key={line} className="flex items-start gap-2">
                    <Icon size={15} aria-hidden className="mt-0.5 shrink-0 text-on-surface-muted" />
                    {line}
                  </li>
                ))}
              </ul>
            </div>
            <FormField label={t("team.resetTwoFactorDialog.password")} errorText={errors.password}>
              {(field) => <PasswordInput {...field} autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />}
            </FormField>
            <CodeField state={code} disabled={busy} />
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => onOpenChange(false)} disabled={busy}>
              {t("team.common.cancel")}
            </Button>
            <Button type="submit" variant="danger" disabled={busy || !password || !code.ready}>
              {busy && <Spinner size="sm" />}
              {t("team.resetTwoFactorDialog.submit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
