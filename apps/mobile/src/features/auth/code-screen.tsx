import { useRef, useState } from "react";
import { Text, View } from "react-native";
import { Button } from "@spine/ui-native";
import { useSession, type WaitingSignIn } from "../../lib/session/session-provider";
import { useAndroidBack } from "../../lib/use-android-back";
import { useT } from "../../lib/i18n";
import { AuthField, AuthPage, AuthSubmit, sixDigits } from "./auth-page";

/**
 * US-MOB-32 (D-291) · `MobTwoFactor` — the code after the right password, in
 * Sign in's place. Six digits are checked as soon as they're in, whether
 * typed, pasted or filled by the phone's password manager; a recovery code
 * waits for Sign in. `onStartOver` goes back to the password, with why when
 * it wasn't their choice.
 */
export function CodeScreen({ waiting, onStartOver }: { waiting: WaitingSignIn; onStartOver: (message?: string) => void }) {
  const t = useT();
  const { enterCode } = useSession();
  const [recovery, setRecovery] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string>();
  const [checking, setChecking] = useState(false);
  const busy = useRef(false);
  useAndroidBack(() => onStartOver());

  async function check(typed: string) {
    if (busy.current) return;
    if (recovery ? !typed.trim() : typed.length < 6) {
      setError(t("mobileApp.twoFactor.codeEmpty"));
      return;
    }
    busy.current = true;
    setError(undefined);
    setChecking(true);
    const result = await enterCode(waiting, typed, recovery);
    busy.current = false;
    if (result.ok) return;
    if (result.startOver) return onStartOver(result.message);
    setChecking(false);
    setError(result.message);
    if (!recovery) setCode("");
  }

  function swap() {
    setRecovery((was) => !was);
    setCode("");
    setError(undefined);
  }

  return (
    <AuthPage title={recovery ? t("auth.codeStep.recoveryTitle") : t("auth.codeStep.title")} intro={recovery ? t("auth.codeStep.recoveryBody") : t("auth.codeStep.body")}>
      <View className="mt-6">
        <AuthField
          key={recovery ? "recovery" : "code"}
          kind={recovery ? "recovery" : "code"}
          label={recovery ? t("auth.codeStep.recoveryCode") : t("auth.codeStep.code")}
          value={code}
          onChangeText={(text) => {
            if (busy.current) return;
            const next = recovery ? text : sixDigits(text);
            setCode(next);
            if (!recovery && next.length === 6) void check(next);
          }}
          error={error}
          onSubmit={() => void check(code)}
          focused
          testID="code-field"
        />
      </View>
      <View className="mt-7 gap-3">
        <AuthSubmit label={t("mobileApp.signIn.title")} busy={checking} busyLabel={t("mobileApp.twoFactor.checking")} onPress={() => void check(code)} testID="code-submit" />
        {/* Two text buttons, one above the other: far enough apart to be 44pt targets. */}
        <View className="items-center gap-7 pt-1">
          <Button variant="ghost" label={recovery ? t("auth.codeStep.useApp") : t("auth.codeStep.useRecovery")} onPress={swap} testID="code-swap" />
          <Button variant="ghost" label={t("auth.codeStep.back")} onPress={() => onStartOver()} testID="code-start-over" />
        </View>
      </View>
      {recovery ? <Text className="mt-4 px-1 text-[13px] text-on-surface-muted dark:text-on-surface-muted-dark">{t("auth.codeStep.lostBoth")}</Text> : null}
    </AuthPage>
  );
}
