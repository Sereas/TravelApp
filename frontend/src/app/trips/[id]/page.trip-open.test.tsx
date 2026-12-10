/// <reference types="vitest/globals" />
/**
 * trip_opened wiring on the authenticated trip page. TripView is a probe.
 */
import { render, screen, waitFor } from "@testing-library/react";
import TripDetailPage from "./page";
import { resetTripOpenForTests } from "@/lib/analytics/trip-open-timer";

vi.mock("@/features/trip-view", () => ({
  TripView: () => <div>trip view</div>,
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

const snapshotControl = vi.hoisted(() => ({ throwNow: false }));
vi.mock("@/lib/analytics/trip-snapshot", async (orig) => {
  const actual = await orig<typeof import("@/lib/analytics/trip-snapshot")>();
  return {
    ...actual,
    deriveTripSnapshot: (
      ...a: Parameters<typeof actual.deriveTripSnapshot>
    ) => {
      if (snapshotControl.throwNow) throw new Error("snapshot boom");
      return actual.deriveTripSnapshot(...a);
    },
  };
});

const track = vi.fn();
vi.mock("@/lib/analytics", () => ({ track: (...a: unknown[]) => track(...a) }));

const m = {
  getTrip: vi.fn(),
  list: vi.fn(),
  getItinerary: vi.fn(),
  listMembers: vi.fn(),
};
vi.mock("@/lib/api", () => ({
  api: {
    members: { listMembers: (...a: unknown[]) => m.listMembers(...a) },
    trips: { get: (...a: unknown[]) => m.getTrip(...a) },
    locations: { list: (...a: unknown[]) => m.list(...a) },
    itinerary: { get: (...a: unknown[]) => m.getItinerary(...a) },
  },
  ApiError: class extends Error {},
}));

const opened = () => track.mock.calls.filter((c) => c[0] === "trip_opened");

beforeEach(() => {
  vi.clearAllMocks();
  snapshotControl.throwNow = false;
  resetTripOpenForTests();
  // Mobile: the event is sent as soon as the required milestones are in.
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("767") }));
  m.getTrip.mockResolvedValue({ id: "trip-1", name: "Paris", role: "owner" });
  m.list.mockResolvedValue([
    { id: "a", name: "A" },
    { id: "b", name: "B" },
  ]);
  m.listMembers.mockResolvedValue([]);
  m.getItinerary.mockResolvedValue({
    days: [
      { id: "d1", sort_order: 0, options: [] },
      { id: "d2", sort_order: 1, options: [] },
    ],
  });
});

afterEach(() => vi.unstubAllGlobals());

describe("trip page trip_opened", () => {
  it("emits once with the three milestones and counts after data loads", async () => {
    render(<TripDetailPage />);
    await screen.findByText("trip view");
    await waitFor(() => expect(opened()).toHaveLength(1));
    const props = opened()[0][1];
    expect(props).toMatchObject({
      place_count: 2,
      place_bucket: "0-20",
      day_count: 2,
      timed_out: false,
    });
    expect(typeof props.title_visible_ms).toBe("number");
    expect(typeof props.places_usable_ms).toBe("number");
    expect(typeof props.itinerary_ready_ms).toBe("number");
    expect(JSON.stringify(props)).not.toContain("Paris");
  });

  it("carries the trip snapshot: id, role, phase and raw counts", async () => {
    m.getTrip.mockResolvedValue({
      id: "trip-1",
      name: "Paris",
      role: "owner",
      start_date: null,
      end_date: null,
    });
    m.listMembers.mockResolvedValue([{ id: "m1" }, { id: "m2" }]);
    m.getItinerary.mockResolvedValue({
      days: [
        {
          id: "d1",
          sort_order: 0,
          active_option_id: "o1",
          options: [
            {
              id: "o1",
              option_index: 1,
              locations: [{ id: "ol1" }, { id: "ol2" }],
              routes: [{ route_id: "r1", option_location_ids: ["ol1", "ol2"] }],
            },
          ],
        },
        { id: "d2", sort_order: 1, options: [] },
      ],
    });
    render(<TripDetailPage />);
    await waitFor(() => expect(opened()).toHaveLength(1));
    expect(opened()[0][1]).toMatchObject({
      trip_id: "trip-1",
      role: "owner",
      has_dates: false,
      trip_phase: "undated",
      place_count: 2,
      day_count: 2,
      planned_day_count: 1,
      route_count: 1,
      member_count: 2,
    });
    expect("days_to_start" in opened()[0][1]).toBe(false);
    expect(JSON.stringify(opened()[0][1])).not.toContain("Paris");
  });

  it("still renders and sends trip_opened with counts when the snapshot throws", async () => {
    snapshotControl.throwNow = true;
    render(<TripDetailPage />);
    expect(await screen.findByText("trip view")).toBeInTheDocument();
    await waitFor(() => expect(opened()).toHaveLength(1));
    const props = opened()[0][1];
    expect(props).toMatchObject({ place_count: 2, day_count: 2 });
    for (const k of ["trip_id", "trip_phase", "planned_day_count"]) {
      expect(k in props).toBe(false);
    }
  });

  it("does not tag another trip's state with this trip's open", async () => {
    m.getTrip.mockResolvedValue({
      id: "other-trip",
      name: "Rome",
      role: "owner",
    });
    render(<TripDetailPage />);
    await screen.findByText("trip view");
    await waitFor(() => expect(opened()).toHaveLength(1));
    const props = opened()[0][1];
    expect(props).toMatchObject({ place_count: 2, day_count: 2 });
    for (const k of ["trip_id", "trip_phase", "planned_day_count"]) {
      expect(k in props).toBe(false);
    }
  });

  it("buckets a future dated trip as before + days_to_start", async () => {
    const d = new Date();
    d.setDate(d.getDate() + 20);
    const p = (n: number) => String(n).padStart(2, "0");
    const start = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    m.getTrip.mockResolvedValue({
      id: "trip-1",
      name: "Paris",
      role: "owner",
      start_date: start,
      end_date: start,
    });
    render(<TripDetailPage />);
    await waitFor(() => expect(opened()).toHaveLength(1));
    expect(opened()[0][1]).toMatchObject({
      has_dates: true,
      trip_phase: "before",
      days_to_start: "8-30",
    });
    expect(JSON.stringify(opened()[0][1])).not.toContain(start);
  });

  it("emits trip_opened once under StrictMode double mount", async () => {
    const { StrictMode } = await import("react");
    render(
      <StrictMode>
        <TripDetailPage />
      </StrictMode>
    );
    await screen.findByText("trip view");
    await waitFor(() => expect(opened()).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(opened()).toHaveLength(1);
  });

  it("does not send the itinerary milestone when the itinerary fails", async () => {
    m.getItinerary.mockRejectedValue(new Error("boom"));
    render(<TripDetailPage />);
    await screen.findByText("trip view");
    await new Promise((r) => setTimeout(r, 50));
    expect(opened()).toHaveLength(0);
    window.dispatchEvent(new Event("pagehide"));
    expect(opened()).toHaveLength(1);
    const props = opened()[0][1];
    expect(props.abandoned).toBe(true);
    expect(props.timed_out).toBe(false);
    expect("itinerary_ready_ms" in props).toBe(false);
  });
});
