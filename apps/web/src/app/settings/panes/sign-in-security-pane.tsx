"use client";

import { useEffect, useState } from "react";
import { Alert, AlertDescription, Button, RadioGroup, RadioGroupItem, Spinner } from "@spine/ui";
import { TWO_FACTOR_REQUIREMENTS, twoFactorRequiredFor, type SignInSecurity, type TwoFactorRequirement, type TwoFactorStatus } from "@spine/shared";
import { apiClient } from "../../../lib/api-client";
import { refusal } from "../../../lib/refusal";
import { useT } from "../../../lib/i18n";
import type { MemberRow } from "../../../lib/members";
import { SavedToast } from "../saved-toast";

/**
 * US-AUTH-22 (D-291) — Settings › Business › Sign-in security: who has to have
 * two-factor on. Says how many of them don't yet, since they're stopped the
 * next time they open Spine. An Owner has it on themselves before asking others.
 */
export function SignInSecurityPane({ onOpenPane }: { onOpenPane: (key: string) => void }) {
  const t = useT();
  const [chosen, setChosen] = useState<TwoFactorRequirement | null>(null);
  const [kept, setKept] = useState<TwoFactorRequirement>("nobody");
  const [mine, setMine] = useState(false);
  const [people, setPeople] = useState<MemberRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    Promise.all([apiClient.get<SignInSecurity>("/org/sign-in-security"), apiClient.get<TwoFactorStatus>("/users/me/two-factor"), apiClient.get<MemberRow[]>("/org/members")])
      .then(([security, own, members]) => {
        setKept(security.requiredFor);
        setChosen(security.requiredFor);
        setMine(own.enabled);
        setPeople(members.filter((m) => m.isActive));
      })
      .catch(() => setError(t("settings.signInSecurity.loadError")));
  }, [t]);

  if (!chosen) {
    return error ? (
      <p role="alert" className="text-[13px] text-overdue">
        {error}
      </p>
    ) : (
      <div className="flex items-center justify-center py-16">
        <Spinner />
      </div>
    );
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!chosen || saving) return;
    setError(null);
    setSaving(true);
    try {
      setKept((await apiClient.put<SignInSecurity>("/org/sign-in-security", { requiredFor: chosen })).requiredFor);
      setSaved(true);
    } catch (err) {
      setError(refusal(err)?.message ?? t("settings.signInSecurity.saveError"));
    } finally {
      setSaving(false);
    }
  }

  const without = people.filter((m) => twoFactorRequiredFor(chosen, m.role) && !m.twoFactorEnabled).length;
  // Requiring less, or nothing, is always allowed.
  const locked = !mine && kept === "nobody";
  return (
    <div className="flex flex-col gap-4" data-testid="sign-in-security">
      <div className="flex flex-col gap-1 pr-8">
        <h2 className="text-[15px] font-semibold text-on-surface">{t("settings.signInSecurity.title")}</h2>
        <p className="text-[13px] text-on-surface-muted">{t("settings.signInSecurity.description")}</p>
      </div>
      {locked && (
        <Alert>
          <AlertDescription>{t("settings.signInSecurity.ownFirst")}</AlertDescription>
          <Button type="button" variant="secondary" size="sm" className="mt-2.5" onClick={() => onOpenPane("security")}>
            {t("settings.signInSecurity.goToSecurity")}
          </Button>
        </Alert>
      )}
      <form onSubmit={save} className="flex flex-col gap-4">
        <fieldset className="flex flex-col gap-3">
          <legend className="mb-3 text-[13px] font-semibold text-on-surface">{t("settings.signInSecurity.legend")}</legend>
          <RadioGroup value={chosen} onValueChange={(v) => setChosen(v as TwoFactorRequirement)} disabled={locked} aria-label={t("settings.signInSecurity.legend")} className="gap-0 divide-y divide-border rounded-md border border-border">
            {TWO_FACTOR_REQUIREMENTS.map((option) => (
              <label key={option} className="flex items-start gap-3 px-4 py-3">
                <RadioGroupItem value={option} aria-label={t(`settings.signInSecurity.options.${option}`)} aria-describedby={`require-${option}`} className="mt-0.5" />
                <span className="text-[13px]">
                  <span className="block font-medium text-on-surface">{t(`settings.signInSecurity.options.${option}`)}</span>
                  <span id={`require-${option}`} className="block text-on-surface-muted">
                    {t(`settings.signInSecurity.options.${option}Hint`)}
                  </span>
                </span>
              </label>
            ))}
          </RadioGroup>
        </fieldset>
        {chosen !== "nobody" && (
          <Alert variant={without > 0 ? "warning" : "info"} data-testid="who-is-asked">
            <AlertDescription>
              {t("settings.signInSecurity.without", { count: without })} {without > 0 && t("settings.signInSecurity.whatHappens")}
            </AlertDescription>
          </Alert>
        )}
        {error && (
          <Alert variant="critical">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <Button type="submit" className="self-start" disabled={saving || locked || chosen === kept}>
          {saving && <Spinner size="sm" />}
          {t("settings.signInSecurity.save")}
        </Button>
      </form>
      <SavedToast open={saved} onOpenChange={setSaved} />
    </div>
  );
}
