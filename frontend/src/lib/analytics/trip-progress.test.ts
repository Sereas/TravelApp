import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ItineraryDay,
  ItineraryResponse,
  Trip,
  TripMember,
} from "@/lib/api/types";
import {
  createTripProgressTracker,
  deriveTripProgress,
  type TripProgressProps,
} from "./trip-progress";

const base: TripProgressProps = {
  trip_id: "11111111-1111-4111-8111-111111111111",
  has_dates: true,
  trip_phase: "before",
  place_count: 2,
  planned_day_count: 1,
  day_count: 3,
  route_count: 0,
  member_count: 1,
};

describe("createTripProgressTracker", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function setup() {
    const emit = vi.fn();
    const tracker = createTripProgressTracker(emit, 2000);
    return { emit, tracker };
  }

  it("does not emit for the first observation (initial load)", () => {
    const { emit, tracker } = setup();
    tracker.observe(base);
    vi.advanceTimersByTime(10_000);
    expect(emit).not.toHaveBeenCalled();
  });

  it("ignores a null (not ready) observation", () => {
    const { emit, tracker } = setup();
    tracker.observe(null);
    tracker.observe(base);
    tracker.observe(null);
    vi.advanceTimersByTime(10_000);
    expect(emit).not.toHaveBeenCalled();
  });

  it("emits once, after the debounce, when a count changes", () => {
    const { emit, tracker } = setup();
    tracker.observe(base);
    const next = { ...base, place_count: 3 };
    tracker.observe(next);
    vi.advanceTimersByTime(1999);
    expect(emit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith(next);
  });

  it.each([
    ["place_count", 9],
    ["planned_day_count", 2],
    ["day_count", 4],
    ["route_count", 1],
    ["member_count", 2],
  ] as const)("emits when %s changes", (field, value) => {
    const { emit, tracker } = setup();
    tracker.observe(base);
    tracker.observe({ ...base, [field]: value });
    vi.advanceTimersByTime(2000);
    expect(emit).toHaveBeenCalledTimes(1);
  });

  it("collapses a burst into one event carrying the latest counts", () => {
    const { emit, tracker } = setup();
    tracker.observe(base);
    for (let n = 3; n <= 12; n++) {
      tracker.observe({ ...base, place_count: n });
      vi.advanceTimersByTime(300);
    }
    expect(emit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2000);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit.mock.calls[0][0].place_count).toBe(12);
  });

  it("emits nothing when a burst returns to the baseline", () => {
    const { emit, tracker } = setup();
    tracker.observe(base);
    tracker.observe({ ...base, place_count: 3 });
    tracker.observe(base);
    vi.advanceTimersByTime(10_000);
    expect(emit).not.toHaveBeenCalled();
  });

  it("does not emit again for an unchanged observation after an emit", () => {
    const { emit, tracker } = setup();
    tracker.observe(base);
    const next = { ...base, place_count: 3 };
    tracker.observe(next);
    vi.advanceTimersByTime(2000);
    tracker.observe({ ...next });
    vi.advanceTimersByTime(10_000);
    expect(emit).toHaveBeenCalledTimes(1);
  });

  it("emits a second event for a later, separate change", () => {
    const { emit, tracker } = setup();
    tracker.observe(base);
    tracker.observe({ ...base, place_count: 3 });
    vi.advanceTimersByTime(2000);
    tracker.observe({ ...base, place_count: 4 });
    vi.advanceTimersByTime(2000);
    expect(emit).toHaveBeenCalledTimes(2);
    expect(emit.mock.calls[1][0].place_count).toBe(4);
  });

  it("ignores changes in phase/has_dates alone", () => {
    const { emit, tracker } = setup();
    tracker.observe(base);
    tracker.observe({ ...base, trip_phase: "during", has_dates: false });
    vi.advanceTimersByTime(10_000);
    expect(emit).not.toHaveBeenCalled();
  });

  it("adopts a late-arriving member count silently (members load last)", () => {
    const { emit, tracker } = setup();
    const noMembers = { ...base, member_count: undefined };
    tracker.observe(noMembers);
    tracker.observe({ ...base, member_count: 1 });
    vi.advanceTimersByTime(10_000);
    expect(emit).not.toHaveBeenCalled();
    tracker.observe({ ...base, member_count: 2 });
    vi.advanceTimersByTime(2000);
    expect(emit).toHaveBeenCalledTimes(1);
  });

  it("flushes A's pending change with A's data on a trip switch, then baselines B", () => {
    const { emit, tracker } = setup();
    tracker.observe(base);
    const changedA = { ...base, place_count: 3 };
    tracker.observe(changedA); // pending for trip A
    const other = {
      ...base,
      trip_id: "22222222-2222-4222-8222-222222222222",
      place_count: 20,
    };
    tracker.observe(other);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith(changedA);
    vi.advanceTimersByTime(10_000);
    expect(emit).toHaveBeenCalledTimes(1); // B's first observation is a baseline
    tracker.observe({ ...other, place_count: 21 });
    vi.advanceTimersByTime(2000);
    expect(emit).toHaveBeenCalledTimes(2);
    expect(emit.mock.calls[1][0].trip_id).toBe(other.trip_id);
  });

  it("a trip switch with nothing pending emits nothing", () => {
    const { emit, tracker } = setup();
    tracker.observe(base);
    tracker.observe({ ...base, trip_id: "other" });
    vi.advanceTimersByTime(10_000);
    expect(emit).not.toHaveBeenCalled();
  });

  it("flush() emits the pending change immediately, once", () => {
    const { emit, tracker } = setup();
    tracker.observe(base);
    tracker.observe({ ...base, place_count: 3 });
    tracker.flush();
    tracker.flush();
    vi.advanceTimersByTime(10_000);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit.mock.calls[0][0].place_count).toBe(3);
  });

  it("flush() with nothing pending emits nothing", () => {
    const { emit, tracker } = setup();
    tracker.observe(base);
    tracker.flush();
    expect(emit).not.toHaveBeenCalled();
  });

  it("dispose flushes a pending change instead of dropping it", () => {
    const { emit, tracker } = setup();
    tracker.observe(base);
    tracker.observe({ ...base, place_count: 3 });
    tracker.dispose();
    expect(emit).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(10_000);
    expect(emit).toHaveBeenCalledTimes(1);
  });

  it("never lets an emit failure escape", () => {
    const emit = vi.fn(() => {
      throw new Error("analytics down");
    });
    const tracker = createTripProgressTracker(emit, 2000);
    tracker.observe(base);
    tracker.observe({ ...base, place_count: 3 });
    expect(() => vi.advanceTimersByTime(2000)).not.toThrow();
  });
});

describe("deriveTripProgress", () => {
  const trip: Pick<Trip, "id" | "start_date" | "end_date"> = {
    id: "t-1",
    start_date: "2030-01-01",
    end_date: "2030-01-05",
  };
  const member = (id: string) => ({ id }) as TripMember;
  const day = (id: string, locs: number): ItineraryDay =>
    ({
      id,
      active_option_id: `${id}-o`,
      options: [
        {
          id: `${id}-o`,
          option_index: 1,
          locations: Array.from({ length: locs }, (_, i) => ({ id: `l${i}` })),
          routes: [],
        },
      ],
    }) as unknown as ItineraryDay;

  it("combines snapshot counts with the total day count", () => {
    const itinerary = {
      days: [day("a", 2), day("b", 0), day("c", 1)],
    } as unknown as ItineraryResponse;
    const p = deriveTripProgress({
      trip,
      locations: [{}, {}, {}],
      itinerary,
      members: [member("m1"), member("m2")],
      role: "owner",
      today: new Date(2026, 0, 1),
    });
    expect(p).toEqual({
      trip_id: "t-1",
      has_dates: true,
      trip_phase: "before",
      place_count: 3,
      planned_day_count: 2,
      day_count: 3,
      route_count: 0,
      member_count: 2,
    });
  });

  it("carries no names, dates, role or other free text", () => {
    const p = deriveTripProgress({
      trip,
      locations: [],
      itinerary: null,
      members: [],
      role: "owner",
    });
    expect(Object.keys(p).sort()).toEqual(
      [
        "day_count",
        "has_dates",
        "place_count",
        "planned_day_count",
        "route_count",
        "trip_id",
        "trip_phase",
      ].sort()
    );
    expect(JSON.stringify(p)).not.toContain("2030");
  });
});
