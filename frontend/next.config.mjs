import { withPostHogConfig } from "@posthog/nextjs-config";
import { posthogSourcemapOptions } from "./posthog-sourcemaps.mjs";

const isProd = process.env.NODE_ENV === "production";

/** Returns the origin ("scheme://host[:port]") of a URL string, or null. */
function originOf(value) {
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

// Same default as src/lib/api/transport.ts.
const API_ORIGIN =
  originOf(process.env.NEXT_PUBLIC_API_URL) ?? "http://localhost:8000";
// Auth (supabase-js) calls and public storage images. Omitted when unset.
const SUPABASE_ORIGIN = originOf(process.env.NEXT_PUBLIC_SUPABASE_URL);
// MapLibre basemap: style.json lives on basemaps.cartocdn.com; its sprite,
// glyphs and vector tiles live on tiles.basemaps.cartocdn.com.
const CARTO = [
  "https://basemaps.cartocdn.com",
  "https://*.basemaps.cartocdn.com",
];

const list = (...parts) => parts.flat().filter(Boolean).join(" ");

// 'unsafe-inline' for scripts: the App Router emits inline bootstrap/RSC
// payload scripts. Nonce-based CSP would force every page to render
// dynamically (no static optimisation), so it is intentionally not used.
// Dev additionally needs 'unsafe-eval' (React dev tooling / HMR) and ws:.
const csp = [
  "default-src 'self'",
  `script-src ${list("'self'", "'unsafe-inline'", !isProd && "'unsafe-eval'")}`,
  "style-src 'self' 'unsafe-inline'",
  `img-src ${list("'self'", "data:", "blob:", SUPABASE_ORIGIN, CARTO)}`,
  "font-src 'self' data:",
  `connect-src ${list("'self'", API_ORIGIN, SUPABASE_ORIGIN, CARTO, !isProd && "ws:")}`,
  "worker-src 'self' blob:",
  "child-src blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  ...(isProd ? ["upgrade-insecure-requests"] : []),
].join("; ");

const baseHeaders = [
  { key: "Content-Security-Policy", value: csp },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  },
  // HSTS only in production: never pin localhost.
  ...(isProd
    ? [
        {
          key: "Strict-Transport-Security",
          value: "max-age=63072000; includeSubDomains",
        },
      ]
    : []),
  // Deployed commit (set by Vercel at build time); the post-deploy check waits
  // for it. The repository is public, so the commit id discloses nothing new.
  ...(process.env.VERCEL_GIT_COMMIT_SHA
    ? [{ key: "X-Release", value: process.env.VERCEL_GIT_COMMIT_SHA }]
    : []),
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Stays false; the PostHog plugin below turns it on (and deletes the maps
  // after upload) only for Vercel production builds with credentials.
  productionBrowserSourceMaps: false,
  // PostHog endpoints end in a slash (/ingest/e/); do not redirect them.
  skipTrailingSlashRedirect: true,
  async headers() {
    return [
      { source: "/:path*", headers: baseHeaders },
      // Later rules override earlier ones for the same key. Share/invite tokens
      // live in these paths, so never leak them through the Referer header.
      {
        source: "/shared/:path*",
        headers: [{ key: "Referrer-Policy", value: "no-referrer" }],
      },
      {
        source: "/invite/:path*",
        headers: [{ key: "Referrer-Policy", value: "no-referrer" }],
      },
    ];
  },
};

// Source maps go to PostHog error tracking, never to the public. null (local,
// CI, preview) leaves the config exactly as defined above.
const sourcemapOptions = posthogSourcemapOptions(process.env);

export default sourcemapOptions
  ? withPostHogConfig(nextConfig, sourcemapOptions)
  : nextConfig;
