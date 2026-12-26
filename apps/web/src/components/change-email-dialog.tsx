"use client";

import { useEffect, useState } from "react";
import { Button, Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, FormField, Input, PasswordInput, Spinner } from "@spine/ui";
import { apiClient } from "../lib/api-client";
import { refusal } from "../lib/refusal";
import type { Account } from "../lib/account-context";
import { useT } from "../lib/i18n";
import { CodeField, useCodeField } from "./two-factor/code-field";

/**
 * US-AUTH-18 (D-236) — a new sign-in email needs the current password; the
 * old address is told. With two-factor on, it needs a code too (US-AUTH-23).
 * Errors land under the field they're about.
 */
export function ChangeEmailDialog({ open, onOpenChange, onChanged }: { open: boolean; onOpenChange: (open: boolean) => void; onChanged: (account: Account) => void }) {
  const t = useT();
  const [newEmail, setNewEmail] = useState("");
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<{ newEmail?: string; currentPassword?: string; other?: string }>({});
  const [saving, setSaving] = useState(false);
  const code = useCodeField();

  useEffect(() => {
    if (!open) return;
    setNewEmail("");
    setPassword("");
    setErrors({});
    code.reset();
  }, [open]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setErrors({});
    code.clearError();
    try {
      const account = await apiClient.put<Account>("/users/me/email", { newEmail: newEmail.trim(), currentPassword: password, ...code.body });
      onOpenChange(false);
      onChanged(account);
    } catch (err) {
      if (code.refused(err)) return;
      const field = refusal(err)?.field;
      const message = err instanceof Error ? err.message : t("common.changeEmail.failed");
      setErrors(field === "newEmail" || field === "currentPassword" ? { [field]: message } : { other: message });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={submit} className="flex min-h-0 flex-col">
          <DialogHeader>
            <DialogTitle>{t("common.changeEmail.title")}</DialogTitle>
            <DialogDescription>{t("common.changeEmail.description")}</DialogDescription>
          </DialogHeader>
          <DialogBody className="flex flex-col gap-4">
            <FormField label={t("common.changeEmail.newEmail")} errorText={errors.newEmail}>
              {(field) => <Input {...field} type="email" autoComplete="email" value={newEmail} onChange={(e) => setNewEmail(e.target.value)} required />}
            </FormField>
            <FormField label={t("common.changeEmail.currentPassword")} errorText={errors.currentPassword}>
              {(field) => <PasswordInput {...field} autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />}
            </FormField>
            <CodeField state={code} disabled={saving} />
            {errors.other && (
              <p className="text-[13px] text-overdue" role="alert">
                {errors.other}
              </p>
            )}
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
              {t("common.actions.cancel")}
            </Button>
            <Button type="submit" disabled={saving || !newEmail.trim() || !password || !code.ready}>
              {saving ? <Spinner size="sm" /> : null}
              {t("common.changeEmail.submit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
