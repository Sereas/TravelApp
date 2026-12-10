/// <reference types="vitest/globals" />
import { render, waitFor } from "@testing-library/react";
import SharedTripPage from "./page";

vi.mock("next/navigation", () => ({
  useParams: () => ({ token: "SECRETTOKEN" }),
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("@/features/trip-view", () => ({ TripView: () => null }));

const mockGetShared = vi.fn();
vi.mock("@/lib/api", () => ({
  api: { sharing: { getSharedTrip: (...a: unknown[]) => mockGetShared(...a) } },
  ApiError: class ApiError extends Error {
    constructor(
      m: string,
      public status: number
    ) {
      super(m);
    }
  },
}));
const track = vi.fn();
vi.mock("@/lib/analytics", () => ({ track: (...a: unknown[]) => track(...a) }));

beforeEach(() => vi.clearAllMocks());

describe("SharedTripPage analytics", () => {
  it("tracks result=ok", async () => {
    mockGetShared.mockResolvedValue({
      trip: { name: "T", start_date: null, end_date: null },
      locations: [],
      itinerary: { days: [] },
    });
    render(<SharedTripPage />);
    await waitFor(() =>
      expect(track).toHaveBeenCalledWith("shared_trip_viewed", {
        result: "ok",
        trip_phase: "undated",
        device: "desktop",
      })
    );
  });

  it("adds a coarse phase and device, never ids, names or dates", async () => {
    vi.stubGlobal(
      "matchMedia",
      (q: string) => ({ matches: q.includes("767") }) as MediaQueryList
    );
    mockGetShared.mockResolvedValue({
      trip: {
        name: "Secret Trip",
        start_date: "2000-01-01",
        end_date: "2000-01-05",
      },
      locations: [],
      itinerary: { days: [] },
    });
    render(<SharedTripPage />);
    await waitFor(() =>
      expect(track).toHaveBeenCalledWith("shared_trip_viewed", {
        result: "ok",
        trip_phase: "after",
        device: "mobile",
      })
    );
    const json = JSON.stringify(track.mock.calls);
    expect(json).not.toContain("Secret Trip");
    expect(json).not.toContain("2000");
    expect(json).not.toContain("trip_id");
    vi.unstubAllGlobals();
  });

  it("tracks result=not_found for 404", async () => {
    const { ApiError } = await import("@/lib/api");
    mockGetShared.mockRejectedValue(new ApiError("nf", 404));
    render(<SharedTripPage />);
    await waitFor(() =>
      expect(track).toHaveBeenCalledWith("shared_trip_viewed", {
        result: "not_found",
        device: "desktop",
      })
    );
  });

  it("tracks result=error otherwise, never the token", async () => {
    mockGetShared.mockRejectedValue(new Error("boom"));
    render(<SharedTripPage />);
    await waitFor(() =>
      expect(track).toHaveBeenCalledWith("shared_trip_viewed", {
        result: "error",
        device: "desktop",
      })
    );
    expect(JSON.stringify(track.mock.calls)).not.toContain("SECRETTOKEN");
  });
});
