import { useEffect, useRef } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, Text, View, type TextInput } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { FloatingLabelField, FormRow, FormSection, FullWidthButton, OutlinedTextField, Spinner } from "@spine/ui-native";
import { SignInCompactLogo } from "./sign-in-hero";

/** A page before the app opens: the compact logo, a title and a line under it, then the step. */
export function AuthPage({ title, intro, children, overlay }: { title: string; intro: string; children: React.ReactNode; overlay?: React.ReactNode }) {
  return (
    <SafeAreaView className="flex-1 bg-background dark:bg-background-dark">
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} className="flex-1">
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerClassName="flex-grow px-5 pb-8">
          <SignInCompactLogo />
          <View className="mt-4 gap-2 px-1">
            <Text accessibilityRole="header" className={`text-[28px] text-on-surface dark:text-on-surface-dark ${Platform.OS === "android" ? "" : "font-bold"}`}>
              {title}
            </Text>
            <Text className="text-[15px] text-on-surface-muted dark:text-on-surface-muted-dark">{intro}</Text>
          </View>
          {children}
        </ScrollView>
        {overlay}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

/** What the keyboard is for. A code from the app is offered by the phone's own password manager. */
const KINDS = {
  password: { secureTextEntry: true, autoComplete: "current-password" },
  code: { keyboardType: "numeric", autoComplete: "one-time-code" },
  recovery: { autoCapitalize: "none", autoComplete: "off" },
} as const;

/** One field on its own, outlined on Android and in a form section on iOS, with its error or a hint under it. */
export function AuthField({
  kind,
  label,
  value,
  onChangeText,
  error,
  hint,
  onSubmit,
  focused = false,
  testID,
}: {
  kind: keyof typeof KINDS;
  label: string;
  value: string;
  onChangeText: (text: string) => void;
  error?: string;
  hint?: string;
  onSubmit: () => void;
  /** Opens with the keyboard up. */
  focused?: boolean;
  testID: string;
}) {
  const input = useRef<TextInput>(null);
  useEffect(() => {
    if (focused) input.current?.focus();
  }, [focused]);
  const field = { label, value, onChangeText, error: Boolean(error), inputRef: input, returnKeyType: "go" as const, onSubmitEditing: onSubmit, testID, ...KINDS[kind] };

  if (Platform.OS === "android") return <OutlinedTextField {...field} helperText={error ?? hint} />;
  return (
    <View className="gap-2">
      <FormSection>
        <FormRow error={error} last>
          <FloatingLabelField {...field} forceTextField />
        </FormRow>
      </FormSection>
      {hint && !error ? <Text className="px-1 text-[12px] text-on-surface-muted dark:text-on-surface-muted-dark">{hint}</Text> : null}
    </View>
  );
}

/** The step's main button, or a spinner while it's being checked. */
export function AuthSubmit({ label, busy, busyLabel, onPress, disabled, testID }: { label: string; busy: boolean; busyLabel: string; onPress: () => void; disabled?: boolean; testID: string }) {
  return busy ? (
    <View className="h-12 items-center justify-center">
      <Spinner label={busyLabel} />
    </View>
  ) : (
    <FullWidthButton label={label} onPress={onPress} disabled={disabled} testID={testID} />
  );
}

export function AuthError({ message }: { message?: string }) {
  return message ? (
    <Text accessibilityRole="alert" className="mt-4 px-1 text-[13px] text-overdue dark:text-overdue-dark">
      {message}
    </Text>
  ) : null;
}

export const sixDigits = (text: string) => text.replace(/\D/g, "").slice(0, 6);
