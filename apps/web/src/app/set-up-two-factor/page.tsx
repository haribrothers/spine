"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Spinner } from "@spine/ui";
import { AuthFrame, AuthHeading } from "../../components/auth-frame";
import { ToastHost } from "../../components/toast-host";
import { TwoFactorSetupSteps } from "../../components/two-factor/setup-steps";
import { ApiError, apiClient } from "../../lib/api-client";
import { authClient } from "../../lib/auth-client";
import { useT } from "../../lib/i18n";
import type { MemberRow } from "../../lib/members";
import { safeNextPath } from "../../lib/safe-next";

const PATH = "/set-up-two-factor";

export default function SetUpTwoFactorPage() {
  return (
    <Suspense>
      <ToastHost>
        <SetUpTwoFactor />
      </ToastHost>
    </Suspense>
  );
}

/**
 * US-AUTH-22 (D-291) — `TwoFactorRequired`: the business requires two-factor
 * and this person hasn't set it up, so it comes before anything else (the app
 * layout redirects, and the API answers TWO_FACTOR_SETUP_REQUIRED). The steps
 * are the ones in Settings; the only way round them is to sign out.
 */
function SetUpTwoFactor() {
  const t = useT();
  const router = useRouter();
  const asked = safeNextPath(useSearchParams().get("next"));
  const next = asked && !asked.startsWith(PATH) ? asked : "/dashboard";
  const [me, setMe] = useState<MemberRow | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    apiClient
      .get<MemberRow>("/org/members/me")
      .then((row) => {
        if (!row.mustSetUpTwoFactor) router.replace(next);
        else setMe(row);
      })
      .catch((err: unknown) => {
        if (err instanceof ApiError && err.status === 401) router.replace(`/login?next=${encodeURIComponent(next)}`);
        else setFailed(true);
      });
  }, [next, router]);

  async function signOut() {
    await authClient.signOut();
    router.replace("/login");
  }

  return (
    <AuthFrame scene="login" wide>
      {failed ? (
        <p role="alert" className="text-[14px] text-on-surface">
          {t("auth.twoFactorRequired.loadError")}
        </p>
      ) : !me ? (
        <Spinner />
      ) : (
        <>
          <AuthHeading title={t("auth.twoFactorRequired.title")}>{t("auth.twoFactorRequired.body", { business: me.organizationName ?? t("auth.twoFactorRequired.yourBusiness") })}</AuthHeading>
          <TwoFactorSetupSteps email={me.email} onDone={() => router.replace(next)} />
          <p className="mt-5 text-center text-[13px] text-on-surface-muted">
            {t("auth.choosePassword.notYou")}{" "}
            <button type="button" onClick={() => void signOut()} className="text-primary hover:underline">
              {t("auth.actions.signOut")}
            </button>
          </p>
        </>
      )}
    </AuthFrame>
  );
}
