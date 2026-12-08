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
});
