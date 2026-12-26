/** Only there to resolve a path against; nothing is sent to it. */
const HERE = "https://spine.invalid";

/**
 * A `?next=` value is followed only when it's a path on this site:
 * "/quotes/new" yes; "//evil.example", "/\\evil.example" and full URLs no.
 * It's read the way a browser reads it, which drops tabs and new lines
 * ("/<tab>/evil.example" is "//evil.example" to a browser).
 */
export function safeNextPath(next: string | null | undefined): string | null {
  if (!next?.startsWith("/") || !URL.canParse(next, HERE)) return null;
  const { origin, pathname, search, hash } = new URL(next, HERE);
  // "/.//evil.example" is a path here, but "//evil.example" once it's followed.
  return origin === HERE && !pathname.startsWith("//") ? pathname + search + hash : null;
}

export function loginUrlFor(path: string): string {
  return `/login?next=${encodeURIComponent(path)}`;
}
