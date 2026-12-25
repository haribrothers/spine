import { forwardRef } from "react";
import { cn } from "../lib/cn";
import { transformTyped } from "../lib/typed-text";

export interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  error?: boolean;
  /**
   * Rewrites the text as it's typed, e.g. upper case or digits only.
   * `onChange` gets the rewritten value and the cursor stays where it was —
   * changing the text inside `onChange` instead sends the cursor to the end.
   */
  transform?: (text: string) => string;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(
  ({ className, error = false, transform, onChange, onWheel, "aria-invalid": ariaInvalid, ...props }, ref) => (
    <input
      ref={ref}
      aria-invalid={ariaInvalid ?? (error ? true : undefined)}
      className={cn(
        "h-10 w-full rounded-sm border bg-surface px-2.5 text-[14px] text-on-surface placeholder:text-on-surface-muted transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:cursor-not-allowed disabled:opacity-50",
        error ? "border-overdue" : "border-border-strong",
        className,
      )}
      onChange={
        transform
          ? (event) => {
              transformTyped(event.currentTarget, transform);
              onChange?.(event);
            }
          : onChange
      }
      // Scrolling the page over a focused number field changes its number; leaving the field first lets the page scroll instead.
      onWheel={
        props.type === "number"
          ? (event) => {
              event.currentTarget.blur();
              onWheel?.(event);
            }
          : onWheel
      }
      {...props}
    />
  ),
);

Input.displayName = "Input";
