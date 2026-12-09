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
    expect(JSON.stringify(props)).not.toContain("trip-1");
    expect(JSON.stringify(props)).not.toContain("Paris");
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
