/// <reference types="vitest/globals" />

vi.mock("@/lib/supabase", () => ({
  createBrowserClient: () => ({
    auth: {
      getSession: () =>
        Promise.resolve({ data: { session: { access_token: "jwt" } } }),
    },
  }),
}));

import { changeDates } from "./trips";

describe("trips.changeDates", () => {
  beforeEach(() => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: () =>
        Promise.resolve({
          status: "applied",
          trip: { id: "t1", name: "x", start_date: null, end_date: null },
        }),
    });
  });

  it("POSTs the body to /trips/{id}/dates", async () => {
    const body = {
      expected_start_date: "2026-06-01",
      expected_end_date: "2026-06-15",
      start_date: "2026-06-10",
      end_date: "2026-06-20",
      reconcile: "auto" as const,
      generate_missing_days: false,
    };
    const res = await changeDates("t1", body);

    expect(res.status).toBe("applied");
    const [url, init] = (global.fetch as ReturnType<typeof vi.fn>).mock
      .calls[0];
    expect(url).toContain("/api/v1/trips/t1/dates");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual(body);
  });
});
