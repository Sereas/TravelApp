/// <reference types="vitest/globals" />
import { NextRequest } from "next/server";
import { GET, POST } from "./route";
import { forwardRequestHeaders } from "@/lib/analytics/ingest-headers";

const fetchMock = vi.fn();

function req(
  path: string,
  init: ConstructorParameters<typeof NextRequest>[1] = {}
) {
  return new NextRequest(`https://app.example${path}`, init);
}

function upstream(body = "{}", init: ResponseInit = {}) {
  return new Response(body, {
    status: 200,
    headers: { "content-type": "application/json" },
    ...init,
  });
}

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(upstream());
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const sensitive = {
  cookie: "sb-abc-auth-token=SECRET; other=1",
  authorization: "Bearer eyJSECRET",
  "x-api-key": "k",
  referer: "https://app.example/shared/TOKEN",
  origin: "https://app.example",
  "x-vercel-id": "iad1::abc",
  "x-forwarded-host": "app.example",
};

describe("/ingest proxy — routing", () => {
  it("sends /ingest/static/* to the EU assets host", async () => {
    await GET(req("/ingest/static/array.js?v=1"));
    expect(fetchMock.mock.calls[0][0]).toBe(
      "https://eu-assets.i.posthog.com/static/array.js?v=1"
    );
  });

  it("sends /ingest/array/* to the EU assets host", async () => {
    await GET(req("/ingest/array/phc_x/config.js"));
    expect(fetchMock.mock.calls[0][0]).toBe(
      "https://eu-assets.i.posthog.com/array/phc_x/config.js"
    );
  });

  it("sends everything else to the EU ingestion host, keeping the trailing slash and query", async () => {
    await POST(req("/ingest/e/?ip=0&ver=1.2", { method: "POST", body: "x" }));
    expect(fetchMock.mock.calls[0][0]).toBe(
      "https://eu.i.posthog.com/e/?ip=0&ver=1.2"
    );
  });

  it.each([
    "/ingest//evil.example/x",
    "/ingest/@evil.example/x",
    "/ingest/staticfoo/x",
    "/ingest/engage/",
    "/ingest/batch/",
    "/ingest/decide/",
    "/ingest/i/v1/logs",
    "/ingest/api/projects/1/",
    "/ingest/",
    "/ingest",
  ])("returns 404 and never fetches for non-allowlisted path %s", async (p) => {
    const res = await GET(req(p));
    expect(res.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["/ingest/e/", "https://eu.i.posthog.com/e/"],
    ["/ingest/e", "https://eu.i.posthog.com/e"],
    ["/ingest/i/v0/e/", "https://eu.i.posthog.com/i/v0/e/"],
    ["/ingest/s/?ver=1", "https://eu.i.posthog.com/s/?ver=1"],
    ["/ingest/flags/?v=2", "https://eu.i.posthog.com/flags/?v=2"],
    [
      "/ingest/array/phc_x/config",
      "https://eu-assets.i.posthog.com/array/phc_x/config",
    ],
    [
      "/ingest/static/recorder.js",
      "https://eu-assets.i.posthog.com/static/recorder.js",
    ],
  ])("allows %s", async (p, expected) => {
    await GET(req(p));
    expect(fetchMock.mock.calls[0][0]).toBe(expected);
  });
});

describe("/ingest proxy — body size cap", () => {
  it("returns 413 when content-length exceeds 2 MB", async () => {
    const res = await POST(
      req("/ingest/e/", {
        method: "POST",
        body: "x",
        headers: { "content-length": String(2 * 1024 * 1024 + 1) },
      })
    );
    expect(res.status).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns 413 when the actual body exceeds 2 MB without a declared length", async () => {
    const big = new Uint8Array(2 * 1024 * 1024 + 1);
    const res = await POST(req("/ingest/e/", { method: "POST", body: big }));
    expect(res.status).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("accepts a body at the cap", async () => {
    const ok = new Uint8Array(2 * 1024 * 1024);
    const res = await POST(req("/ingest/e/", { method: "POST", body: ok }));
    expect(res.status).toBe(200);
  });
});

describe("/ingest proxy — request forwarding", () => {
  it("forwards method and the raw body bytes", async () => {
    const body = new Uint8Array([31, 139, 8, 0, 1, 2, 3]);
    await POST(
      req("/ingest/e/", {
        method: "POST",
        body,
        headers: { "content-type": "application/octet-stream" },
      })
    );
    const init = fetchMock.mock.calls[0][1];
    expect(init.method).toBe("POST");
    expect(Array.from(new Uint8Array(init.body))).toEqual(Array.from(body));
  });

  it("sends no body for GET", async () => {
    await GET(req("/ingest/flags/?v=2"));
    expect(fetchMock.mock.calls[0][1].body).toBeUndefined();
  });

  it("drops cookies, authorization and every non-allowlisted header", async () => {
    await POST(
      req("/ingest/e/", {
        method: "POST",
        body: "x",
        headers: {
          ...sensitive,
          "content-type": "text/plain",
          "content-encoding": "gzip",
          "user-agent": "UA/1",
        },
      })
    );
    const sent = new Headers(fetchMock.mock.calls[0][1].headers);
    expect([...sent.keys()].sort()).toEqual(
      ["content-encoding", "content-type", "user-agent"].sort()
    );
    expect(sent.get("cookie")).toBeNull();
    expect(sent.get("authorization")).toBeNull();
    expect(sent.get("referer")).toBeNull();
    expect(sent.get("content-type")).toBe("text/plain");
    expect(sent.get("content-encoding")).toBe("gzip");
    expect(sent.get("user-agent")).toBe("UA/1");
  });

  it("never forwards credentials via fetch options", async () => {
    await GET(req("/ingest/static/a.js"));
    const init = fetchMock.mock.calls[0][1];
    expect(init.credentials).toBeUndefined();
    expect(init.redirect).toBe("manual");
  });
});

describe("forwardRequestHeaders — client IP for GeoIP", () => {
  const h = (o: Record<string, string>) => new Headers(o);

  it("sets x-forwarded-for from x-vercel-forwarded-for", () => {
    expect(
      forwardRequestHeaders(h({ "x-vercel-forwarded-for": "203.0.113.9" })).get(
        "x-forwarded-for"
      )
    ).toBe("203.0.113.9");
  });

  it("accepts IPv6", () => {
    expect(
      forwardRequestHeaders(h({ "x-vercel-forwarded-for": "2001:db8::1" })).get(
        "x-forwarded-for"
      )
    ).toBe("2001:db8::1");
  });

  it("ignores client-controllable x-forwarded-for and x-real-ip (spoofing)", () => {
    const out = forwardRequestHeaders(
      h({ "x-forwarded-for": "198.51.100.7", "x-real-ip": "198.51.100.8" })
    );
    expect(out.get("x-forwarded-for")).toBeNull();
  });

  it("omits an invalid or missing IP", () => {
    expect(
      forwardRequestHeaders(h({ "x-vercel-forwarded-for": "not-an-ip" })).get(
        "x-forwarded-for"
      )
    ).toBeNull();
    expect(forwardRequestHeaders(h({})).get("x-forwarded-for")).toBeNull();
  });
});

describe("/ingest proxy — responses", () => {
  it("passes status and body through, dropping hop/encoding headers", async () => {
    fetchMock.mockResolvedValue(
      upstream('{"status":1}', {
        status: 200,
        headers: {
          "content-type": "application/json",
          "content-encoding": "gzip",
          "content-length": "999",
          "set-cookie": "ph=1; Path=/",
          "cache-control": "public, max-age=300",
        },
      })
    );
    const res = await POST(req("/ingest/e/", { method: "POST", body: "x" }));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('{"status":1}');
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(res.headers.get("cache-control")).toBe("public, max-age=300");
    expect(res.headers.get("content-encoding")).toBeNull();
    expect(res.headers.get("content-length")).toBeNull();
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it.each([
    ["application/json", "application/json"],
    ["application/json; charset=utf-8", "application/json; charset=utf-8"],
    ["text/javascript", "text/javascript"],
    ["application/javascript", "application/javascript"],
    ["text/plain", "text/plain"],
    ["text/html", "application/json"],
    ["image/svg+xml", "application/json"],
    ["application/xhtml+xml", "application/json"],
    ["", "application/json"],
  ])("content-type %j is sent as %j", async (ct, expected) => {
    fetchMock.mockResolvedValue(
      new Response(
        ct ? "x" : null,
        ct ? { headers: { "content-type": ct } } : {}
      )
    );
    const res = await GET(req("/ingest/static/a.js"));
    expect(res.headers.get("content-type")).toBe(expected);
  });

  it("passes through upstream error statuses", async () => {
    fetchMock.mockResolvedValue(upstream("{}", { status: 400 }));
    const res = await POST(req("/ingest/e/", { method: "POST", body: "x" }));
    expect(res.status).toBe(400);
  });

  it("passes a 10s abort signal to the upstream fetch", async () => {
    const spy = vi.spyOn(AbortSignal, "timeout");
    await GET(req("/ingest/static/a.js"));
    expect(spy).toHaveBeenCalledWith(10_000);
    expect(fetchMock.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
    spy.mockRestore();
  });

  it("returns 504 when the upstream times out", async () => {
    fetchMock.mockRejectedValue(new DOMException("t", "TimeoutError"));
    const res = await GET(req("/ingest/static/a.js"));
    expect(res.status).toBe(504);
  });

  it("returns 502 when the upstream is unreachable", async () => {
    fetchMock.mockRejectedValue(new Error("down"));
    const res = await GET(req("/ingest/static/array.js"));
    expect(res.status).toBe(502);
  });
});

describe("web vitals script relay", () => {
  it.each([
    "/ingest/static/web-vitals.js",
    "/ingest/static/web-vitals-with-attribution.js",
  ])("relays %s as JavaScript", async (path) => {
    fetchMock.mockResolvedValue(
      new Response("/* js */", {
        status: 200,
        headers: { "content-type": "application/javascript; charset=utf-8" },
      })
    );
    const res = await GET(req(path));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe(
      "application/javascript; charset=utf-8"
    );
    expect(fetchMock.mock.calls[0][0]).toContain(
      "https://eu-assets.i.posthog.com/static/web-vitals"
    );
  });
});
