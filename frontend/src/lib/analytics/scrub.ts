import type { CaptureResult } from "posthog-js";

/**
 * Pure scrubbers applied to every PostHog event (`before_send`).
 *
 * Share/invite tokens, OAuth codes and recovery fragments must never leave the
 * browser: PostHog records `location.href` (including the fragment) in
 * `$current_url`, `$referrer`, `$elements_chain` and replay meta events.
 */

const TOKEN_PATH =
  /((?:\/|%2F)(?:shared|invite|invitations)(?:\/|%2F))[^/?#\s"'&%]+/gi;
const SENSITIVE_PARAM =
  /([?&](?:redirect|next|code|token|token_hash|access_token|refresh_token)=)[^&#\s"']*/gi;
const ABSOLUTE_URL_FRAGMENT = /(https?:\/\/[^\s"'<>#]*)#[^\s"'<>]*/g;
const HREF_FRAGMENT = /(href=")([^"#]*)#[^"]*/g;
const PATH_FRAGMENT = /^(\/[^#\s]*)#[\s\S]*$/;

const CREDENTIAL_PARAM =
  /\b(access_token|refresh_token|token_hash|code|token)=[^&\s"']+/g;
const CREDENTIAL_FRAGMENT =
  /#(?:access_token|refresh_token|token_hash|code)=[^\s"'<>]*/g;
const EMAIL =
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
// Autocapture records aria-label/title (trip, member and location names,
// emails); `ph-mask` does not apply to autocapture, so drop them entirely.
const CHAIN_LABEL_ATTR = /(attr__(?:aria-label|title)=")(?:[^"\\]|\\.)*(")/g;
// Clicked element text (button/trip/location names) is blanked as well.
const CHAIN_TEXT = /(\btext=")(?:[^"\\]|\\.)*(")/g;
const LABEL_KEYS = new Set(["attr__aria-label", "attr__title"]);
const PERSON_KEYS = new Set(["$set", "$set_once"]);

export function redactEmails(input: string): string {
  return input.replace(EMAIL, "[email]");
}

/** Scrub tokens, sensitive query values and fragments from any string. */
export function scrubString(input: string): string {
  if (!input) return input;
  let s = input
    .replace(CHAIN_LABEL_ATTR, "$1[redacted]$2")
    .replace(CHAIN_TEXT, "$1$2");
  if (s.includes("#")) {
    s = s.replace(CREDENTIAL_FRAGMENT, "");
    s = s
      .replace(ABSOLUTE_URL_FRAGMENT, "$1")
      .replace(HREF_FRAGMENT, "$1$2")
      .replace(PATH_FRAGMENT, "$1");
  }
  return s
    .replace(SENSITIVE_PARAM, "$1")
    .replace(CREDENTIAL_PARAM, "$1=[redacted]")
    .replace(TOKEN_PATH, "$1:token");
}

/** Scrub a value known to be a URL: the fragment is always dropped. */
export function scrubUrl(input: string): string {
  const hash = input.indexOf("#");
  return scrubString(hash === -1 ? input : input.slice(0, hash));
}

const MAX_DEPTH = 8;
const SNAPSHOT_KEY = "$snapshot_data";
const RRWEB_META_TYPE = 4;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== "object") return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function walk(
  value: unknown,
  seen: WeakMap<object, unknown>,
  depth: number,
  skipKey?: string,
  emails = true
): unknown {
  if (typeof value === "string") {
    const out = scrubString(value);
    return emails ? redactEmails(out) : out;
  }
  if (value === null || typeof value !== "object") return value;
  if (depth > MAX_DEPTH) return value;
  if (seen.has(value)) return seen.get(value);

  if (Array.isArray(value)) {
    const out: unknown[] = [];
    seen.set(value, out);
    for (const item of value)
      out.push(walk(item, seen, depth + 1, undefined, emails));
    return out;
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    seen.set(value, out);
    for (const [k, v] of Object.entries(value)) {
      const isElement = typeof value.tag_name === "string";
      out[k] =
        k === "$el_text" || (isElement && k === "text")
          ? typeof v === "string"
            ? ""
            : v
          : k === skipKey
            ? v
            : LABEL_KEYS.has(k) && typeof v === "string"
              ? "[redacted]"
              : walk(
                  v,
                  seen,
                  depth + 1,
                  undefined,
                  emails && !PERSON_KEYS.has(k)
                );
    }
    return out;
  }
  return value;
}

function scrubSnapshotItem(item: unknown): unknown {
  if (
    isPlainObject(item) &&
    item.type === RRWEB_META_TYPE &&
    isPlainObject(item.data) &&
    typeof item.data.href === "string"
  ) {
    return {
      ...item,
      data: { ...item.data, href: scrubUrl(item.data.href) },
    };
  }
  return item;
}

function scrubSnapshotData(data: unknown): unknown {
  if (Array.isArray(data)) return data.map(scrubSnapshotItem);
  return scrubSnapshotItem(data);
}

/**
 * `before_send` hook. Returns a scrubbed copy of the event. If scrubbing
 * itself fails the event is dropped: leaking is worse than losing one event.
 */
export function scrubEvent(cr: CaptureResult | null): CaptureResult | null {
  if (!cr) return cr;
  try {
    const seen = new WeakMap<object, unknown>();
    const out = { ...cr } as CaptureResult;

    if (cr.properties) {
      const props = walk(
        cr.properties,
        seen,
        0,
        SNAPSHOT_KEY
      ) as CaptureResult["properties"];
      if (SNAPSHOT_KEY in props) {
        props[SNAPSHOT_KEY] = scrubSnapshotData(props[SNAPSHOT_KEY]);
      }
      out.properties = props;
    }
    if (cr.$set) {
      out.$set = walk(cr.$set, seen, 0, undefined, false) as typeof cr.$set;
    }
    if (cr.$set_once) {
      out.$set_once = walk(
        cr.$set_once,
        seen,
        0,
        undefined,
        false
      ) as typeof cr.$set_once;
    }
    return out;
  } catch {
    return null;
  }
}
