/// <reference types="vitest/globals" />
/**
 * `trip_progress` emit site in the trip detail page (editor view). TripView is
 * replaced by a probe that exposes a place deletion.
 */
import { act, render, screen, waitFor } from "@testing-library/react";
import TripDetailPage from "./page";

vi.mock("@/features/trip-view", () => ({
  TripView: function TripViewProbe(props: {
    onMapDelete: (id: string) => Promise<void>;
  }) {
    return (
      <button onClick={() => void props.onMapDelete("loc-1").catch(() => {})}>
        delete place
      </button>
    );
  },
}));
vi.mock("@/features/trip-view/usePinHighlight", () => ({
  usePinHighlight: () => ({
    highlightedLocationId: null,
    handlePinClick: vi.fn(),
  }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  useParams: () => ({ id: "trip-1" }),
}));

const track = vi.fn();
vi.mock("@/lib/analytics", () => ({
  track: (...a: unknown[]) => {
    if (a[0] === "trip_progress") track(...a);
  },
}));

const m = {
  getTrip: vi.fn(),
  list: vi.fn(),
  getItinerary: vi.fn(),
  listMembers: vi.fn(),
  del: vi.fn(),
};
vi.mock("@/lib/api", () => ({
  api: {
    members: { listMembers: (...a: unknown[]) => m.listMembers(...a) },
    trips: { get: (...a: unknown[]) => m.getTrip(...a) },
    locations: {
      list: (...a: unknown[]) => m.list(...a),
      delete: (...a: unknown[]) => m.del(...a),
    },
    itinerary: { get: (...a: unknown[]) => m.getItinerary(...a) },
  },
  ApiError: class extends Error {},
}));

const trip = {
  id: "trip-1",
  name: "Secret Paris Name",
  role: "owner",
  start_date: "2099-06-01",
  end_date: "2099-06-15",
};

beforeEach(() => {
  vi.clearAllMocks();
  m.getTrip.mockResolvedValue(trip);
  m.list.mockResolvedValue([
    { id: "loc-1", name: "Eiffel" },
    { id: "loc-2", name: "Louvre" },
  ]);
  m.listMembers.mockResolvedValue([{ id: "mem-1", role: "owner" }]);
  m.getItinerary.mockResolvedValue({ days: [] });
  m.del.mockResolvedValue(undefined);
});
afterEach(() => vi.useRealTimers());

async function renderLoaded() {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  render(<TripDetailPage />);
  await screen.findByRole("button", { name: "delete place" });
  // let locations / itinerary / members settle
  await waitFor(() => expect(m.getItinerary).toHaveBeenCalled());
  await act(async () => {
    await vi.advanceTimersByTimeAsync(100);
  });
}

describe("trip page trip_progress", () => {
  it("does not emit on the initial load", async () => {
    await renderLoaded();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(track).not.toHaveBeenCalled();
  });

  it("emits raw counts once, debounced, after a place is deleted", async () => {
    await renderLoaded();
    await act(async () => {
      screen.getByRole("button", { name: "delete place" }).click();
    });
    expect(m.del).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(track).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(track).toHaveBeenCalledTimes(1);
    expect(track).toHaveBeenCalledWith("trip_progress", {
      trip_id: "trip-1",
      has_dates: true,
      trip_phase: "before",
      place_count: 1,
      planned_day_count: 0,
      day_count: 0,
      route_count: 0,
      member_count: 1,
    });
    expect(JSON.stringify(track.mock.calls)).not.toContain("Secret");
    expect(JSON.stringify(track.mock.calls)).not.toContain("2099");
  });

  it("does not emit when a delete fails (counts unchanged)", async () => {
    m.del.mockRejectedValue(new Error("x"));
    await renderLoaded();
    await act(async () => {
      screen.getByRole("button", { name: "delete place" }).click();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(track).not.toHaveBeenCalled();
  });
});
