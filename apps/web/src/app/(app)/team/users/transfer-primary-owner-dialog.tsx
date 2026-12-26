"use client";

import { useEffect, useState } from "react";
import {
  Alert,
  AlertDescription,
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  FormField,
  PasswordInput,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
} from "@spine/ui";
import { CodeField, useCodeField } from "../../../../components/two-factor/code-field";
import { refusal } from "../../../../lib/refusal";
import { useT } from "../../../../lib/i18n";
import type { MemberRow as MemberRowData } from "../../../../lib/members";

/**
 * PRD §2.1/S-10.15-16 — only the current Primary Owner can move this flag,
 * to an existing Owner, via an explicit confirmed action (never a side
 * effect of demote/deactivate). `owners` is pre-filtered by the caller to
 * exclude the current Primary Owner themselves — the API also rejects
 * self-transfer, but the picker shouldn't offer it at all. With two-factor on
 * it asks for the password and a code (US-AUTH-23).
 */
export function TransferPrimaryOwnerDialog({
  open,
  onOpenChange,
  owners,
  onTransfer,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  owners: MemberRowData[];
  /** Throws when it's refused, so the reason shows here. */
  onTransfer: (newPrimaryOwnerMemberId: string, identity: { password?: string; code?: string }) => Promise<void>;
}) {
  const t = useT();
  const [selected, setSelected] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [passwordError, setPasswordError] = useState<string | undefined>();
  const code = useCodeField();
  useEffect(() => {
    if (!open) return;
    setError(null);
    setPassword("");
    setPasswordError(undefined);
    code.reset();
  }, [open]);

  async function handleTransfer() {
    if (!selected) return;
    setBusy(true);
    setError(null);
    setPasswordError(undefined);
    code.clearError();
    try {
      await onTransfer(selected, code.needed ? { password, ...code.body } : {});
      onOpenChange(false);
      setSelected("");
    } catch (err) {
      const why = refusal(err);
      if (why?.field === "password") setPasswordError(why.message);
      else if (!code.refused(err)) setError(why?.message ?? t("team.transferDialog.failed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("team.transferDialog.title")}</DialogTitle>
          <DialogDescription>{t("team.transferDialog.description")}</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-4">
          {error && (
            <Alert variant="critical">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          {owners.length === 0 ? (
            <p className="text-[13px] text-on-surface-muted">{t("team.transferDialog.noOwners")}</p>
          ) : (
            <Select value={selected} onValueChange={setSelected}>
              <SelectTrigger>
                <SelectValue placeholder={t("team.transferDialog.selectOwner")} />
              </SelectTrigger>
              <SelectContent>
                {owners.map((owner) => (
                  <SelectItem key={owner.id} value={owner.id}>
                    {owner.name} ({owner.email})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {owners.length > 0 && code.needed && (
            <>
              <FormField label={t("team.transferDialog.password")} errorText={passwordError}>
                {(field) => <PasswordInput {...field} autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />}
              </FormField>
              <CodeField state={code} disabled={busy} />
            </>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={busy}>
            {t("team.common.cancel")}
          </Button>
          <Button onClick={handleTransfer} disabled={busy || !selected || !code.ready || (code.needed && !password)}>
            {busy ? <Spinner size="sm" /> : t("team.transferDialog.submit")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
