/**
 * Puts `next` in the input while it handles a change, with the cursor where
 * the person left it. React writes a value that differs from the input's own
 * and the browser then moves the cursor to the end; an input that already
 * holds the final text isn't written to again.
 */
export function replaceTyped(input: HTMLInputElement, next: string, caret: number): void {
  if (input.value === next) return;
  input.value = next;
  const at = Math.max(0, Math.min(caret, next.length));
  input.setSelectionRange(at, at);
}

/** Undoes a keystroke or paste the field doesn't take: `shown` comes back and the cursor stays where it was. */
export function refuseTyped(input: HTMLInputElement, shown: string): void {
  const caret = input.selectionStart ?? input.value.length;
  replaceTyped(input, shown, caret - (input.value.length - shown.length));
}

/** Rewrites what was typed (upper case, digits only…), the cursor staying after the same characters. */
export function transformTyped(input: HTMLInputElement, transform: (text: string) => string): void {
  const caret = input.selectionStart ?? input.value.length;
  replaceTyped(input, transform(input.value), transform(input.value.slice(0, caret)).length);
}
