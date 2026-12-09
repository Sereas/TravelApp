/// <reference types="vitest/globals" />

type HeaderRule = {
  source: string;
  headers: { key: string; value: string }[];
};

const SUPABASE = "https://abcdefgh.supabase.co";
const API = "https://api.shtabtravel.example";

async function loadConfig(opts: { prod: boolean }) {
  vi.resetModules();
  vi.stubEnv("NODE_ENV", opts.prod ? "production" : "development");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", `${SUPABASE}/`);
  vi.stubEnv("NEXT_PUBLIC_API_URL", `${API}/some/base`);
  const mod = await import("../../next.config.mjs");
  return mod.default;
}

/** Minimal matcher for the sources used in next.config.mjs (":path*" tails). */
function matches(source: string, pathname: string): boolean {
  const base = source.replace(/\/:path\*$/, "");
  if (source === "/:path*") return true;
  return pathname === base || pathname.startsWith(`${base}/`);
}

/**
 * Next.js merge semantics: every matching rule applies in array order and, for
 * the same key, the LAST rule wins (see docs: "Header Overriding Behavior").
 */
function headersFor(rules: HeaderRule[], pathname: string) {
  const out = new Map<string, string>();
  for (const rule of rules) {
    if (!matches(rule.source, pathname)) continue;
    for (const h of rule.headers) out.set(h.key.toLowerCase(), h.value);
  }
  return out;
}

function directive(csp: string, name: string): string[] {
  const part = csp
    .split(";")
    .map((s) => s.trim())
    .find((s) => s.startsWith(`${name} `));
  return part ? part.split(/\s+/).slice(1) : [];
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("next.config.mjs — production", () => {
  let rules: HeaderRule[];
  let config: Awaited<ReturnType<typeof loadConfig>>;

  beforeEach(async () => {
    config = await loadConfig({ prod: true });
    rules = await config.headers!();
  });

  it("skips the trailing-slash redirect so PostHog /ingest/e/ is not redirected", () => {
    expect(config.skipTrailingSlashRedirect).toBe(true);
  });

  it("does not allow any PostHog origin in the CSP (everything goes via /ingest)", () => {
    const csp = headersFor(rules, "/").get("content-security-policy")!;
    expect(csp).not.toMatch(/posthog/i);
  });

  it("hides the framework and disables production source maps", () => {
    expect(config.poweredByHeader).toBe(false);
    expect(config.productionBrowserSourceMaps).toBe(false);
    expect(config.reactStrictMode).toBe(true);
  });

  it.each(["/", "/trips", "/trips/abc", "/login", "/shared/x", "/invite/x"])(
    "sets the full baseline header set on %s",
    (path) => {
      const h = headersFor(rules, path);
      expect(h.get("content-security-policy")).toBeTruthy();
      expect(h.get("strict-transport-security")).toBe(
        "max-age=63072000; includeSubDomains"
      );
      expect(h.get("x-content-type-options")).toBe("nosniff");
      expect(h.get("x-frame-options")).toBe("DENY");
      expect(h.get("permissions-policy")).toBe(
        "camera=(), microphone=(), geolocation=(), payment=(), usb=()"
      );
      expect(h.get("referrer-policy")).toBeTruthy();
    }
  );

  it("uses strict-origin-when-cross-origin on normal pages", () => {
    expect(headersFor(rules, "/").get("referrer-policy")).toBe(
      "strict-origin-when-cross-origin"
    );
    expect(headersFor(rules, "/trips/abc").get("referrer-policy")).toBe(
      "strict-origin-when-cross-origin"
    );
  });

  it.each(["/shared/x", "/shared/x/y", "/invite/x"])(
    "overrides Referrer-Policy to no-referrer on %s (tokens live in the path)",
    (path) => {
      expect(headersFor(rules, path).get("referrer-policy")).toBe(
        "no-referrer"
      );
    }
  );

  it("does not apply no-referrer to look-alike paths", () => {
    expect(headersFor(rules, "/shared").get("referrer-policy")).toBe(
      "no-referrer"
    );
    expect(headersFor(rules, "/sharedx/y").get("referrer-policy")).toBe(
      "strict-origin-when-cross-origin"
    );
  });

  it("keeps the CSP identical on shared/invite pages (override only changes Referrer-Policy)", () => {
    const csp = headersFor(rules, "/").get("content-security-policy");
    expect(headersFor(rules, "/shared/x").get("content-security-policy")).toBe(
      csp
    );
    expect(headersFor(rules, "/invite/x").get("content-security-policy")).toBe(
      csp
    );
  });

  describe("Content-Security-Policy", () => {
    let csp: string;
    beforeEach(() => {
      csp = headersFor(rules, "/").get("content-security-policy")!;
    });

    it("locks down defaults, framing, plugins, base-uri and form targets", () => {
      expect(directive(csp, "default-src")).toEqual(["'self'"]);
      expect(directive(csp, "frame-ancestors")).toEqual(["'none'"]);
      expect(directive(csp, "object-src")).toEqual(["'none'"]);
      expect(directive(csp, "base-uri")).toEqual(["'self'"]);
      expect(directive(csp, "form-action")).toEqual(["'self'"]);
      expect(csp).toContain("upgrade-insecure-requests");
    });

    it("allows inline scripts but never eval or wildcard script hosts in production", () => {
      const script = directive(csp, "script-src");
      expect(script).toContain("'self'");
      expect(script).toContain("'unsafe-inline'");
      expect(script).not.toContain("'unsafe-eval'");
      expect(script).not.toContain("*");
      expect(script).not.toContain("https:");
    });

    it("allows the backend API (origin only, path stripped) in connect-src", () => {
      expect(directive(csp, "connect-src")).toContain(API);
      expect(csp).not.toContain("/some/base");
    });

    it("allows Supabase for auth requests and storage images", () => {
      expect(directive(csp, "connect-src")).toContain(SUPABASE);
      expect(directive(csp, "img-src")).toContain(SUPABASE);
    });

    it("allows the Carto basemap host family for style, tiles, sprites and glyphs", () => {
      const connect = directive(csp, "connect-src");
      expect(connect).toContain("https://basemaps.cartocdn.com");
      // style.json references tiles.basemaps.cartocdn.com (sprite, glyphs, mvt tiles)
      expect(connect).toContain("https://*.basemaps.cartocdn.com");
    });

    it("allows data: and blob: images for upload/crop previews and map markers", () => {
      const img = directive(csp, "img-src");
      expect(img).toContain("'self'");
      expect(img).toContain("data:");
      expect(img).toContain("blob:");
    });

    it("allows blob workers (MapLibre) without allowing arbitrary worker hosts", () => {
      expect(directive(csp, "worker-src")).toEqual(["'self'", "blob:"]);
      expect(directive(csp, "child-src")).toEqual(["blob:"]);
    });

    it("does not allow websockets or wildcard hosts in production", () => {
      expect(csp).not.toMatch(/\bwss?:(?!\/\/)/);
      for (const name of ["connect-src", "img-src", "script-src"]) {
        expect(directive(csp, name)).not.toContain("*");
        expect(directive(csp, name)).not.toContain("https:");
      }
    });
  });
});

describe("next.config.mjs — development", () => {
  it("adds unsafe-eval and ws: for HMR, and drops HSTS and upgrade-insecure-requests", async () => {
    const config = await loadConfig({ prod: false });
    const rules: HeaderRule[] = await config.headers!();
    const h = headersFor(rules, "/");
    const csp = h.get("content-security-policy")!;
    expect(directive(csp, "script-src")).toContain("'unsafe-eval'");
    expect(directive(csp, "connect-src")).toContain("ws:");
    expect(csp).not.toContain("upgrade-insecure-requests");
    expect(h.has("strict-transport-security")).toBe(false);
    expect(h.get("x-frame-options")).toBe("DENY");
  });
});

describe("next.config.mjs — env fallbacks", () => {
  it("falls back to the localhost API default and omits Supabase when unset or invalid", async () => {
    vi.resetModules();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXT_PUBLIC_API_URL", "not a url");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    const config = (await import("../../next.config.mjs")).default;
    const rules: HeaderRule[] = await config.headers!();
    const csp = headersFor(rules, "/").get("content-security-policy")!;
    expect(directive(csp, "connect-src")).toContain("http://localhost:8000");
    expect(csp).not.toContain("placeholder");
    expect(csp).not.toContain("undefined");
    expect(csp).not.toContain("null");
  });
});
