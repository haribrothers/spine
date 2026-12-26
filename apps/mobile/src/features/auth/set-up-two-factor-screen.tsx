import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Linking, Platform, Pressable, Share, Text, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import Square from "lucide-react-native/icons/square";
import SquareCheck from "lucide-react-native/icons/square-check";
import { Button, FullWidthButton, Toast, useNativeColors, useToast } from "@spine/ui-native";
import type { RecoveryCodes, TwoFactorSetup } from "@spine/shared/schemas";
import { ApiError } from "../../lib/api/errors";
import { newIdempotencyKey } from "../../lib/api/idempotency";
import { pendingTotal, usePendingSummary } from "../../lib/outbox/pending";
import { useSession, useSignedInSession } from "../../lib/session/session-provider";
import { useT } from "../../lib/i18n";
import { confirmSignOut } from "../profile/sign-out";
import { AuthError, AuthField, AuthPage, AuthSubmit, sixDigits } from "./auth-page";

type Step = { at: "password" } | { at: "key"; setup: TwoFactorSetup } | { at: "save"; codes: string[] };

/**
 * US-MOB-32 (D-291) · `MobTwoFactorSetup` — an Owner requires two-factor and
 * this person hasn't turned it on, so it comes before anything else: the
 * password, then the key in the phone's authenticator app (opened from here,
 * since a phone can't scan its own screen) with the first code from it, then
 * the recovery codes. Photos and expenses waiting to be sent stay on the
 * phone, and signing out instead warns about them.
 */
export function SetUpTwoFactorScreen() {
  const t = useT();
  const colors = useNativeColors();
  const toast = useToast(4000);
  const { request, signOut, twoFactorSetUp } = useSession();
  const { member } = useSignedInSession();
  const pending = usePendingSummary();
  const waiting = pendingTotal(pending);
  const [step, setStep] = useState<Step>({ at: "password" });
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const [errors, setErrors] = useState<{ field?: string; form?: string }>({});

  const title = step.at === "password" ? t("auth.twoFactorRequired.title") : step.at === "key" ? t("mobileApp.twoFactor.keyTitle") : t("mobileApp.twoFactor.codesTitle");
  // Each step replaces the last, so a screen reader is told where it is.
  const shown = useRef(title);
  useEffect(() => {
    if (shown.current !== title) AccessibilityInfo.announceForAccessibility(title);
    shown.current = title;
  }, [title]);

  const post = <T,>(path: string, body: unknown) => request<T>("POST", `/users/me/two-factor/${path}`, { body, idempotencyKey: newIdempotencyKey() });

  async function start() {
    if (!password) return setErrors({ field: t("mobileApp.signIn.errors.passwordEmpty") });
    const setup = await post<TwoFactorSetup>("setup", { password });
    setPassword("");
    setStep({ at: "key", setup });
  }

  async function confirm(typed: string) {
    if (typed.length < 6) return setErrors({ field: t("mobileApp.twoFactor.codeEmpty") });
    const { recoveryCodes } = await post<RecoveryCodes>("confirm", { code: typed });
    setCode("");
    setStep({ at: "save", codes: recoveryCodes });
  }

  async function next(typed = code) {
    if (working.current) return;
    working.current = true;
    setErrors({});
    setBusy(true);
    try {
      await (step.at === "password" ? start() : confirm(typed));
    } catch (error) {
      const refused = error instanceof ApiError ? (error.body as { field?: string } | undefined)?.field : undefined;
      // It's on already: the answer to the first code never reached the phone.
      if (step.at === "password" && refused === "code") return void (await twoFactorSetUp());
      const message = error instanceof Error ? error.message : t("settings.twoFactor.failed");
      if (step.at === "key") setCode("");
      if (refused) setErrors({ field: message });
      else {
        // The key waited too long for its first code: a new one starts from the password.
        if (error instanceof ApiError && error.code === "SETUP_ENDED") setStep({ at: "password" });
        setErrors({ form: message });
      }
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  async function openApp(uri: string) {
    setErrors({});
    try {
      await Linking.openURL(uri);
    } catch {
      setErrors({ form: t("mobileApp.twoFactor.noApp") });
    }
  }

  async function copy(text: string, done: string, description: string) {
    try {
      await Clipboard.setStringAsync(text);
      toast.show(done, description);
    } catch {
      toast.show(t("settings.twoFactor.codes.copyError"), t("mobileApp.twoFactor.copyErrorDescription"));
    }
  }

  async function share(codes: string[]) {
    const heading = t("settings.twoFactor.codes.fileTitle", { email: member.email });
    // Closing the share sheet isn't an error.
    await Share.share({ message: [heading, t("settings.twoFactor.codes.fileNote"), "", ...codes].join("\n") }).catch(() => undefined);
  }

  const intro =
    step.at === "password"
      ? t("mobileApp.twoFactor.intro", { business: member.organizationName })
      : step.at === "key"
        ? t("mobileApp.twoFactor.keyIntro")
        : t("settings.twoFactor.codes.intro");
  const box = Platform.OS === "android" ? "bg-surface-sunken dark:bg-surface-sunken-dark" : "bg-surface dark:bg-surface-dark";
  const mono = { fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace" };

  return (
    <AuthPage
      title={title}
      intro={intro}
      overlay={
        toast.message ? (
          <View className="absolute bottom-6 left-4 right-4 items-center">
            <Toast {...toast.message} onDismiss={toast.dismiss} />
          </View>
        ) : null
      }
    >
      {step.at === "password" ? (
        <View className="mt-6 gap-4">
          {waiting ? <Text className="px-1 text-[14px] text-on-surface dark:text-on-surface-dark">{t("mobileApp.twoFactor.waiting", { count: waiting })}</Text> : null}
          <AuthField kind="password" label={t("settings.twoFactor.password")} value={password} onChangeText={setPassword} error={errors.field} hint={t("mobileApp.twoFactor.passwordHint")} onSubmit={() => void next()} testID="two-factor-password" />
        </View>
      ) : null}

      {step.at === "key" ? (
        <View className="mt-6 gap-4">
          <FullWidthButton label={t("settings.twoFactor.setup.openApp")} onPress={() => void openApp(step.setup.uri)} testID="two-factor-open-app" />
          <View className={`gap-1 rounded-lg p-4 ${box}`}>
            <Text className="text-[13px] text-on-surface-muted dark:text-on-surface-muted-dark">{t("mobileApp.twoFactor.key")}</Text>
            <Text selectable style={mono} className="text-[15px] text-on-surface dark:text-on-surface-dark" testID="two-factor-key">
              {step.setup.key}
            </Text>
          </View>
          <FullWidthButton
            variant="secondary"
            label={t("settings.twoFactor.setup.copyKey")}
            onPress={() => void copy(step.setup.key.replace(/ /g, ""), t("settings.twoFactor.setup.keyCopied"), t("settings.twoFactor.setup.keyCopiedDescription"))}
            testID="two-factor-copy-key"
          />
          <AuthField
            kind="code"
            label={t("settings.twoFactor.setup.code")}
            value={code}
            onChangeText={(text) => {
              if (working.current) return;
              const typed = sixDigits(text);
              setCode(typed);
              if (typed.length === 6) void next(typed);
            }}
            error={errors.field}
            hint={t("settings.twoFactor.setup.codeHelper")}
            onSubmit={() => void next()}
            testID="two-factor-code"
          />
        </View>
      ) : null}

      {step.at === "save" ? (
        <View className="mt-6 gap-4">
          <View className={`rounded-lg p-4 ${box}`} testID="recovery-codes" accessibilityLabel={t("settings.twoFactor.codes.label")}>
            <View className="flex-row flex-wrap gap-y-2">
              {step.codes.map((one) => (
                <Text key={one} selectable style={mono} className="w-1/2 text-[15px] text-on-surface dark:text-on-surface-dark">
                  {one}
                </Text>
              ))}
            </View>
          </View>
          <FullWidthButton variant="secondary" label={t("mobileApp.twoFactor.copyCodes")} onPress={() => void copy(step.codes.join("\n"), t("settings.twoFactor.codes.copied"), t("settings.twoFactor.codes.copiedDescription"))} testID="two-factor-copy-codes" />
          <FullWidthButton variant="secondary" label={t("mobileApp.twoFactor.shareCodes")} onPress={() => void share(step.codes)} testID="two-factor-share-codes" />
          <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: saved }} onPress={() => setSaved((was) => !was)} className="min-h-[44px] flex-row items-center gap-3 px-1" testID="two-factor-saved">
            {saved ? <SquareCheck size={24} color={colors.primary} /> : <Square size={24} color={colors.onSurfaceMuted} />}
            <Text className="flex-1 text-[15px] text-on-surface dark:text-on-surface-dark">{t("settings.twoFactor.codes.saved")}</Text>
          </Pressable>
        </View>
      ) : null}

      <AuthError message={errors.form} />

      <View className="mt-7 gap-3">
        {step.at === "save" ? (
          <FullWidthButton label={t("settings.twoFactor.done")} disabled={!saved} onPress={() => void twoFactorSetUp()} testID="two-factor-done" />
        ) : (
          <>
            <AuthSubmit label={t("settings.twoFactor.continue")} busy={busy} busyLabel={t("mobileApp.twoFactor.checking")} onPress={() => void next()} testID="two-factor-continue" />
            <View className="items-center">
              <Button variant="ghost" label={t("mobileApp.signOut.signOut")} onPress={() => confirmSignOut(pending, { signOut: () => void signOut() })} testID="two-factor-sign-out" />
            </View>
          </>
        )}
      </View>
    </AuthPage>
  );
}
