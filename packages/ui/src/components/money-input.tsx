"use client";

import { cleanTypedDecimal, fromDecimalString, minorUnitExponent, parseTypedDecimal, toDecimalString } from "@spine/shared/money";
import { forwardRef, useState } from "react";
import { cn } from "../lib/cn";
import { refuseTyped, transformTyped } from "../lib/typed-text";

export interface MoneyInputProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type"> {
  /** Minor units — never a float. */
  value: bigint;
  onValueChange: (amount: bigint) => void;
  currency: string;
  error?: boolean;
}

/** The amount the typed text stands for (an empty field is 0), or null when it isn't one. */
function amountOf(text: string, currency: string): bigint | null {
  const plain = parseTypedDecimal(text, minorUnitExponent(currency));
  if (plain === null) return null;
  return plain === "" ? 0n : fromDecimalString(plain, currency);
}

/**
 * Currency/minor-unit-aware amount field (§F0). Right-aligned, mono-data
 * typography so a column of amounts aligns on the decimal, and refuses any
 * keystroke that would produce more fractional digits than the currency
 * supports — the field can never hold more precision than the ledger does.
 *
 * What's typed stays as typed for as long as it means `value`; it's written
 * in full ("5" -> "5.00") on leaving the field, or when `value` is changed
 * from outside (a prefilled or capped amount). A zero amount empties when the
 * field is entered, so the first digit typed is the first digit of the amount.
 */
export const MoneyInput = forwardRef<HTMLInputElement, MoneyInputProps>(
  ({ className, value, onValueChange, currency, error = false, onBlur, onFocus, placeholder, "aria-invalid": ariaInvalid, ...props }, ref) => {
    const inFull = toDecimalString({ amount: value, currency });
    const [text, setText] = useState(inFull);
    const shown = amountOf(text, currency) === value ? text : inFull;

    return (
      <input
        ref={ref}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        aria-invalid={ariaInvalid ?? (error ? true : undefined)}
        placeholder={placeholder ?? toDecimalString({ amount: 0n, currency })}
        value={shown}
        onChange={(event) => {
          const input = event.currentTarget;
          const amount = amountOf(input.value, currency);
          if (amount === null) {
            refuseTyped(input, shown);
            return;
          }
          transformTyped(input, cleanTypedDecimal);
          setText(input.value);
          if (amount !== value) onValueChange(amount);
        }}
        onFocus={(event) => {
          setText(value === 0n && !props.readOnly ? "" : inFull);
          onFocus?.(event);
        }}
        onBlur={(event) => {
          setText(inFull);
          onBlur?.(event);
        }}
        className={cn(
          "h-10 w-full rounded-sm border bg-surface px-2.5 text-right text-[14px] tabular-nums text-on-surface placeholder:text-on-surface-muted transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:cursor-not-allowed disabled:opacity-50",
          error ? "border-overdue" : "border-border-strong",
          className,
        )}
        {...props}
      />
    );
  },
);

MoneyInput.displayName = "MoneyInput";
