"use client";

import { cleanTypedDecimal, parseTypedDecimal } from "@spine/shared/money";
import { forwardRef, useState } from "react";
import { refuseTyped, transformTyped } from "../lib/typed-text";
import { Input, type InputProps } from "./input";

export interface NumberInputProps extends Omit<InputProps, "value" | "onChange" | "type" | "transform" | "min" | "max" | "step"> {
  value: number;
  onValueChange: (value: number) => void;
  /** The most decimals the field takes; 0 for whole numbers. Quantities and percentages are stored with 4. */
  decimals?: number;
  /** What an empty field stands for. */
  emptyValue?: number;
  /** The range the arrow keys stay in. A number typed outside it isn't changed: the form says what's wrong. */
  min?: number;
  max?: number;
}

function numberOf(text: string, decimals: number, emptyValue: number): number | null {
  const plain = parseTypedDecimal(text, decimals);
  if (plain === null) return null;
  return plain === "" ? emptyValue : Number(plain);
}

/**
 * A quantity, percentage or count. Use it wherever the form keeps a number:
 * a native `type="number"` field bound to a number loses what's half typed
 * ("1.0" on the way to 1.05), can't be emptied, and changes when the page is
 * scrolled over it. What's typed stays as typed for as long as it means
 * `value`; it's tidied on leaving the field. Up and Down add and take 1.
 */
export const NumberInput = forwardRef<HTMLInputElement, NumberInputProps>(
  ({ value, onValueChange, decimals = 4, emptyValue = 0, min = 0, max, onBlur, onKeyDown, ...props }, ref) => {
    const inFull = String(value);
    const [text, setText] = useState(inFull);
    const shown = numberOf(text, decimals, emptyValue) === value ? text : inFull;

    return (
      <Input
        ref={ref}
        type="text"
        role="spinbutton"
        inputMode={decimals === 0 ? "numeric" : "decimal"}
        autoComplete="off"
        aria-valuenow={value}
        aria-valuemin={min}
        aria-valuemax={max}
        value={shown}
        onChange={(event) => {
          const input = event.currentTarget;
          const next = numberOf(input.value, decimals, emptyValue);
          if (next === null) {
            refuseTyped(input, shown);
            return;
          }
          transformTyped(input, cleanTypedDecimal);
          setText(input.value);
          if (next !== value) onValueChange(next);
        }}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          const by = event.key === "ArrowUp" ? 1 : event.key === "ArrowDown" ? -1 : 0;
          if (!by || event.defaultPrevented || props.readOnly) return;
          event.preventDefault();
          const next = Math.min(Math.max(Number((value + by).toFixed(decimals)), min), max ?? Number.POSITIVE_INFINITY);
          setText(String(next));
          if (next !== value) onValueChange(next);
        }}
        onBlur={(event) => {
          setText(inFull);
          onBlur?.(event);
        }}
        {...props}
      />
    );
  },
);

NumberInput.displayName = "NumberInput";
