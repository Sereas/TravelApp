import { type NextRequest, NextResponse } from "next/server";
import {
  ALLOWED_RESPONSE_HEADERS,
  MAX_BODY_BYTES,
  forwardRequestHeaders,
  isAllowedIngestPath,
  safeContentType,
} from "@/lib/analytics/ingest-headers";

/**
 * Same-origin reverse proxy to PostHog Cloud EU.
 *
 * A plain `next.config` rewrite would forward the browser's `Cookie` header
 * (Supabase access/refresh tokens) to PostHog. This handler forwards an
 * explicit header ALLOWLIST instead; cookies and authorization never leave.
 */

export const dynamic = "force-dynamic";

const INGEST_HOST = "https://eu.i.posthog.com";
const ASSETS_HOST = "https://eu-assets.i.posthog.com";
const PREFIX = "/ingest";
const UPSTREAM_TIMEOUT_MS = 10_000;

function restPath(request: NextRequest): string {
  return request.nextUrl.pathname.slice(PREFIX.length) || "/";
}

function upstreamUrl(request: NextRequest): string {
  const rest = restPath(request);
  const isAsset = /^\/(static|array)(\/|$)/.test(rest);
  return `${isAsset ? ASSETS_HOST : INGEST_HOST}${rest}${request.nextUrl.search}`;
}

async function proxy(request: NextRequest): Promise<Response> {
  if (!isAllowedIngestPath(restPath(request))) {
    return new NextResponse(null, { status: 404 });
  }
  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > MAX_BODY_BYTES) {
    return new NextResponse(null, { status: 413 });
  }
  try {
    const body = hasBody ? await request.arrayBuffer() : undefined;
    if (body && body.byteLength > MAX_BODY_BYTES) {
      return new NextResponse(null, { status: 413 });
    }
    const upstream = await fetch(upstreamUrl(request), {
      method: request.method,
      headers: forwardRequestHeaders(request.headers),
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
    const headers = new Headers({
      "content-type": safeContentType(upstream.headers.get("content-type")),
    });
    for (const name of ALLOWED_RESPONSE_HEADERS) {
      const value = upstream.headers.get(name);
      if (value) headers.set(name, value);
    }
    return new NextResponse(upstream.body, {
      status: upstream.status,
      headers,
    });
  } catch (err) {
    const timedOut = err instanceof DOMException && err.name === "TimeoutError";
    return new NextResponse(null, { status: timedOut ? 504 : 502 });
  }
}

export const GET = proxy;
export const POST = proxy;
