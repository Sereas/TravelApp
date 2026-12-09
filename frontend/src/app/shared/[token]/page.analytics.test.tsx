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
      expect(track).toHaveBeenCalledWith("shared_trip_viewed", { result: "ok" })
    );
  });

  it("tracks result=not_found for 404", async () => {
    const { ApiError } = await import("@/lib/api");
    mockGetShared.mockRejectedValue(new ApiError("nf", 404));
    render(<SharedTripPage />);
    await waitFor(() =>
      expect(track).toHaveBeenCalledWith("shared_trip_viewed", {
        result: "not_found",
      })
    );
  });

  it("tracks result=error otherwise, never the token", async () => {
    mockGetShared.mockRejectedValue(new Error("boom"));
    render(<SharedTripPage />);
    await waitFor(() =>
      expect(track).toHaveBeenCalledWith("shared_trip_viewed", {
        result: "error",
      })
    );
    expect(JSON.stringify(track.mock.calls)).not.toContain("SECRETTOKEN");
  });
});
