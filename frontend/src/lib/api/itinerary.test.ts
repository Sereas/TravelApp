/// <reference types="vitest/globals" />

vi.mock("@/lib/supabase", () => ({
  createBrowserClient: () => ({
    auth: {
      getSession: () =>
        Promise.resolve({ data: { session: { access_token: "jwt" } } }),
    },
  }),
}));

import { reorderOptionLocations } from "./itinerary";

describe("itinerary.reorderOptionLocations", () => {
  beforeEach(() => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.resolve([]),
    });
  });

  function lastCall() {
    const [url, init] = (global.fetch as ReturnType<typeof vi.fn>).mock
      .calls[0];
    return { url: url as string, init: init as RequestInit };
  }

  it("PATCHes ol_ids only when no time_periods are given", async () => {
    await reorderOptionLocations("t1", "d1", "o1", { ol_ids: ["a", "b"] });
    const { url, init } = lastCall();
    expect(url).toContain(
      "/api/v1/trips/t1/days/d1/options/o1/locations/reorder"
    );
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(init.body as string)).toEqual({ ol_ids: ["a", "b"] });
  });

  it("sends time_periods alongside ol_ids in the same body (C4)", async () => {
    await reorderOptionLocations("t1", "d1", "o1", {
      ol_ids: ["b", "a"],
      time_periods: { a: "evening" },
    });
    expect(JSON.parse(lastCall().init.body as string)).toEqual({
      ol_ids: ["b", "a"],
      time_periods: { a: "evening" },
    });
  });
});
