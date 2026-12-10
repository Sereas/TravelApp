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
  ApiError: class extends Error {},
}));
const track = vi.fn();
vi.mock("@/lib/analytics", () => ({ track: (...a: unknown[]) => track(...a) }));
const startTripOpen = vi.fn();
vi.mock("@/lib/analytics/trip-open-timer", () => ({
  startTripOpen: (...a: unknown[]) => startTripOpen(...a),
}));

it("never starts the trip-open timer or emits trip_opened", async () => {
  mockGetShared.mockResolvedValue({
    trip: { name: "T", start_date: null, end_date: null },
    locations: [],
    itinerary: { days: [] },
  });
  render(<SharedTripPage />);
  await waitFor(() =>
    expect(track).toHaveBeenCalledWith(
      "shared_trip_viewed",
      expect.objectContaining({ result: "ok" })
    )
  );
  expect(startTripOpen).not.toHaveBeenCalled();
  expect(track).not.toHaveBeenCalledWith("trip_opened", expect.anything());
});
