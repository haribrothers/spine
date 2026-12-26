"use client";

import { useId } from "react";
import { Copy, Download } from "lucide-react";
import { Button, Checkbox } from "@spine/ui";
import { useAccount } from "../../lib/account-context";
import { useT } from "../../lib/i18n";
import { useToast } from "../toast-host";

/** US-AUTH-20 — the 10 codes, shown once: Copy, Download, and a tick that they're saved, which finishing waits for. */
export function RecoveryCodesPanel({ codes, email, saved, onSavedChange }: { /** Whose they are, for the file; the signed-in person's when left out. */ email?: string; codes: string[]; saved: boolean; onSavedChange: (saved: boolean) => void }) {
  const t = useT();
  const toast = useToast();
  const { account } = useAccount();
  const savedId = useId();

  async function copy() {
    try {
      await navigator.clipboard.writeText(codes.join("\n"));
      toast(t("settings.twoFactor.codes.copied"), t("settings.twoFactor.codes.copiedDescription"));
    } catch {
      toast(t("settings.twoFactor.codes.copyError"), t("settings.twoFactor.codes.copyErrorDescription"));
    }
  }

  function download() {
    const title = t("settings.twoFactor.codes.fileTitle", { email: email ?? account?.email ?? window.location.host });
    const url = URL.createObjectURL(new Blob([[title, t("settings.twoFactor.codes.fileNote"), "", ...codes, ""].join("\n")], { type: "text/plain" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = t("settings.twoFactor.codes.fileName");
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <>
      <p className="text-[13px] text-on-surface">{t("settings.twoFactor.codes.intro")}</p>
      <ul aria-label={t("settings.twoFactor.codes.label")} data-testid="recovery-codes" className="grid grid-cols-2 gap-x-4 gap-y-1.5 rounded-md border border-border bg-surface-sunken px-4 py-3 font-mono text-[14px] text-on-surface">
        {codes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="secondary" onClick={() => void copy()}>
          <Copy size={15} aria-hidden />
          {t("settings.twoFactor.codes.copy")}
        </Button>
        <Button type="button" variant="secondary" onClick={download}>
          <Download size={15} aria-hidden />
          {t("settings.twoFactor.codes.download")}
        </Button>
      </div>
      <div className="flex items-start gap-2.5">
        <Checkbox id={savedId} checked={saved} onCheckedChange={(on) => onSavedChange(on === true)} className="mt-0.5" />
        <label htmlFor={savedId} className="text-[13px] font-medium text-on-surface">
          {t("settings.twoFactor.codes.saved")}
        </label>
      </div>
    </>
  );
}
