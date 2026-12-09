/// <reference types="vitest/globals" />
import { GET } from "./route";

const mockExchange = vi.fn();
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { exchangeCodeForSession: mockExchange },
  }),
}));

function call(qs: string) {
  return GET(new Request(`https://app.example/auth/callback?${qs}`));
}

describe("GET /auth/callback — next parameter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockExchange.mockResolvedValue({ error: null });
  });

  it("redirects to a safe internal next path on the same origin", async () => {
    const res = await call("code=abc&next=%2Finvite%2Ftok");
    expect(res.headers.get("location")).toBe("https://app.example/invite/tok");
  });

  it.each([
    "https://evil.example",
    "//evil.example",
    "/\\evil.example",
    "/%5Cevil.example",
    "javascript:alert(1)",
    "@evil.example",
  ])("falls back to /trips for next=%s", async (bad) => {
    const res = await call(`code=abc&next=${encodeURIComponent(bad)}`);
    expect(res.headers.get("location")).toBe("https://app.example/trips");
  });

  it("defaults to /trips when next is absent", async () => {
    const res = await call("code=abc");
    expect(res.headers.get("location")).toBe("https://app.example/trips");
  });

  it("redirects to /login?error=auth_failed when the code exchange fails", async () => {
    mockExchange.mockResolvedValue({ error: { message: "bad" } });
    const res = await call("code=abc&next=%2Ftrips");
    expect(res.headers.get("location")).toBe(
      "https://app.example/login?error=auth_failed"
    );
  });

  it("redirects to /login?error=auth_failed without a code", async () => {
    const res = await call("next=%2Ftrips");
    expect(res.headers.get("location")).toBe(
      "https://app.example/login?error=auth_failed"
    );
  });

  describe("ph_auth_evt cookie (signup vs login detection)", () => {
    const iso = (offsetMs: number) =>
      new Date(Date.parse("2026-06-01T12:00:00Z") + offsetMs).toISOString();

    function session(user: Record<string, unknown>) {
      mockExchange.mockResolvedValue({
        error: null,
        data: { session: { user } },
      });
    }
    const cookie = (res: Response) => res.headers.get("set-cookie") ?? "";

    it("flags a first Google sign-in as signup:google", async () => {
      session({
        app_metadata: { provider: "google" },
        created_at: iso(0),
        last_sign_in_at: iso(2000),
      });
      const c = cookie(await call("code=abc"));
      expect(c).toContain("ph_auth_evt=signup%3Agoogle");
      expect(c).toMatch(/Max-Age=120/i);
      expect(c).toMatch(/Path=\//i);
      expect(c).toMatch(/SameSite=lax/i);
      expect(c).not.toMatch(/HttpOnly/i);
    });

    it("flags an email confirmation as signup:email (uses confirmed_at)", async () => {
      session({
        app_metadata: { provider: "email" },
        created_at: iso(-3 * 86400_000),
        confirmed_at: iso(0),
        last_sign_in_at: iso(1000),
      });
      expect(cookie(await call("code=abc"))).toContain(
        "ph_auth_evt=signup%3Aemail"
      );
    });

    it("flags a returning Google user as login:google", async () => {
      session({
        app_metadata: { provider: "google" },
        created_at: iso(-30 * 86400_000),
        last_sign_in_at: iso(0),
      });
      expect(cookie(await call("code=abc"))).toContain(
        "ph_auth_evt=login%3Agoogle"
      );
    });

    it("treats exactly 60s as not a signup", async () => {
      session({
        app_metadata: { provider: "google" },
        created_at: iso(0),
        last_sign_in_at: iso(60_000),
      });
      expect(cookie(await call("code=abc"))).toContain("login%3Agoogle");
    });

    it("sets no cookie for unknown providers, missing timestamps or no user", async () => {
      session({
        app_metadata: { provider: "github" },
        created_at: iso(0),
        last_sign_in_at: iso(0),
      });
      expect(cookie(await call("code=abc"))).not.toContain("ph_auth_evt");
      session({ app_metadata: { provider: "google" } });
      expect(cookie(await call("code=abc"))).not.toContain("ph_auth_evt");
      mockExchange.mockResolvedValue({ error: null });
      expect(cookie(await call("code=abc"))).not.toContain("ph_auth_evt");
    });

    it.each([
      "code=abc&next=%2Fauth%2Fupdate-password",
      "code=abc&next=%2Fauth%2Fupdate-password%3Ffoo%3D1",
      "code=abc&type=recovery",
    ])("sets no cookie for password recovery (%s)", async (qs) => {
      session({
        app_metadata: { provider: "email" },
        created_at: iso(-30 * 86400_000),
        last_sign_in_at: iso(0),
      });
      const res = await call(qs);
      expect(cookie(res)).not.toContain("ph_auth_evt");
      expect(res.status).toBe(307);
    });

    it("does not treat lookalike next paths as recovery", async () => {
      session({
        app_metadata: { provider: "google" },
        created_at: iso(-30 * 86400_000),
        last_sign_in_at: iso(0),
      });
      expect(
        cookie(await call("code=abc&next=%2Fauth%2Fupdate-passwords"))
      ).toContain("ph_auth_evt");
    });

    it("marks the cookie Secure in production only", async () => {
      session({
        app_metadata: { provider: "google" },
        created_at: iso(0),
        last_sign_in_at: iso(0),
      });
      vi.stubEnv("NODE_ENV", "production");
      expect(cookie(await call("code=abc"))).toMatch(/;\s*Secure/i);
      vi.stubEnv("NODE_ENV", "development");
      expect(cookie(await call("code=abc"))).not.toMatch(/;\s*Secure/i);
      vi.unstubAllEnvs();
    });

    it("sets no cookie on failure", async () => {
      mockExchange.mockResolvedValue({ error: { message: "bad" } });
      expect(cookie(await call("code=abc"))).not.toContain("ph_auth_evt");
    });

    it("cookie carries no personal data", async () => {
      session({
        email: "secret@x.co",
        id: "uuid-1",
        app_metadata: { provider: "google" },
        created_at: iso(0),
        last_sign_in_at: iso(0),
      });
      const c = cookie(await call("code=abc"));
      expect(c).not.toContain("secret@x.co");
      expect(c).not.toContain("uuid-1");
    });
  });
});
