"use client";

import { useState } from "react";
import { FormField, Input } from "@spine/ui";
import { useAccount } from "../../lib/account-context";
import { refusal } from "../../lib/refusal";
import { useT } from "../../lib/i18n";

/**
 * US-AUTH-23 — the code that goes with a password before the biggest actions.
 * Nothing for someone without two-factor. The API decides; if it asks for a
 * code this page didn't expect (turned on in another tab), the field appears.
 */
export function useCodeField() {
  const { account } = useAccount();
  const [asked, setAsked] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | undefined>();
  const needed = asked || account?.twoFactorEnabled === true;
  return {
    needed,
    code,
    setCode,
    error,
    /** False while a code is needed and empty. */
    ready: !needed || code.trim() !== "",
    /** What to add to the request. */
    body: needed ? { code: code.trim() } : {},
    clearError: () => setError(undefined),
    reset: () => {
      setCode("");
      setError(undefined);
    },
    /** Takes a refusal that's about the code; false when it's about something else. */
    refused: (err: unknown): boolean => {
      const why = refusal(err);
      if (why?.field !== "code") return false;
      setAsked(true);
      setCode("");
      setError(why.message);
      return true;
    },
  };
}

export type CodeFieldState = ReturnType<typeof useCodeField>;

export function CodeField({ state, disabled }: { state: CodeFieldState; disabled?: boolean }) {
  const t = useT();
  if (!state.needed) return null;
  return (
    <FormField label={t("common.codeField.label")} helperText={t("common.codeField.helper")} errorText={state.error}>
      {(field) => (
        <Input {...field} value={state.code} onChange={(e) => state.setCode(e.target.value)} autoComplete="one-time-code" autoCapitalize="none" spellCheck={false} disabled={disabled} className="font-mono" required />
      )}
    </FormField>
  );
}
