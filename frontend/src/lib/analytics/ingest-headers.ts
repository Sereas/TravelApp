import { isIP } from "node:net";

// Header allowlists for the /ingest proxy (kept out of route.ts: Next only
// permits HTTP-method and config exports there).
const ALLOWED_REQUEST_HEADERS = [
  "content-type",
  "content-encoding",
  "user-agent",
] as const;

export const ALLOWED_RESPONSE_HEADERS = ["cache-control"] as const;

/** Max request body the proxy will relay (replay chunks stay well below). */
export const MAX_BODY_BYTES = 2 * 1024 * 1024;

/**
 * Upstream paths posthog-js 1.458 actually uses: events (/e/, /i/v0/e/),
 * replay (/s/), flags, remote config (/array/<token>/config*) and lazily
 * loaded scripts (/static/*). Anything else is not proxied.
 */
const ALLOWED_PATHS: RegExp[] = [
  /^\/(e|s|flags)\/?$/,
  /^\/i\/v0\/e\/?$/,
  /^\/(static|array)\/[A-Za-z0-9._\-/]+$/,
];

export function isAllowedIngestPath(rest: string): boolean {
  return ALLOWED_PATHS.some((re) => re.test(rest)) && !rest.includes("..");
}

const SAFE_CONTENT_TYPE =
  /^(application\/json|text\/javascript|application\/javascript|text\/plain)\s*(;|$)/i;

/** Never relay an upstream content-type that a browser would render (HTML/SVG). */
export function safeContentType(upstream: string | null): string {
  return upstream && SAFE_CONTENT_TYPE.test(upstream)
    ? upstream
    : "application/json";
}

function clientIp(incoming: Headers): string | null {
  // Only the platform-set header: x-forwarded-for / x-real-ip can be supplied
  // by the client when not running behind Vercel.
  const ip = incoming.get("x-vercel-forwarded-for")?.split(",")[0]?.trim();
  return ip && isIP(ip) ? ip : null;
}

/** Build the outbound header set: allowlist + client IP for GeoIP. */
export function forwardRequestHeaders(incoming: Headers): Headers {
  const out = new Headers();
  for (const name of ALLOWED_REQUEST_HEADERS) {
    const value = incoming.get(name);
    if (value) out.set(name, value);
  }
  const ip = clientIp(incoming);
  if (ip) out.set("x-forwarded-for", ip);
  return out;
}
