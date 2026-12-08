/**
 * URL safety helpers for values that come from the URL bar (redirect targets)
 * or from stored/third-party data (link hrefs).
 */

const BASE = "https://x.invalid";
// C0 controls (incl. tab/CR/LF) and DEL.
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

function isSafePathShape(value: string): boolean {
  return (
    value.startsWith("/") &&
    !value.startsWith("//") &&
    !value.includes("\\") &&
    !CONTROL_CHARS.test(value)
  );
}

/**
 * Returns `value` only if it is a same-origin absolute path ("/trips/1?x=2"),
 * otherwise null. Rejects scheme-relative ("//host"), backslash tricks
 * ("/\host", "/%5Chost"), control characters, and anything that resolves to
 * another origin. Both the raw and the percent-decoded form are checked.
 */
export function safeInternalPath(
  value: string | null | undefined
): string | null {
  if (typeof value !== "string" || value === "") return null;
  if (!isSafePathShape(value)) return null;

  let decoded: string;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    return null;
  }
  if (!isSafePathShape(decoded)) return null;

  try {
    if (new URL(value, BASE).origin !== BASE) return null;
  } catch {
    return null;
  }
  return value;
}

/**
 * Returns the (trimmed) URL only if it is an absolute http(s) URL, otherwise
 * null. Use at every sink that renders a stored or third-party URL as a link.
 */
export function safeHttpUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed === "") return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.hostname === "") return null;
  } catch {
    return null;
  }
  return trimmed;
}
