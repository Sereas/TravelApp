import { describe, expect, it } from "vitest";
import type {
  ItineraryDay,
  ItineraryOption,
  ItineraryOptionRoute,
  Trip,
} from "@/lib/api/types";
import {
  daysToStartBucket,
  deriveTripSnapshot,
  durationBucket,
  tripPhase,
} from "./trip-snapshot";

// Local-time constructor: the helpers must read the viewer's calendar date.
const today = new Date(2026, 5, 10, 23, 59, 59); // 10 Jun 2026, local

describe("tripPhase", () => {
  it("is undated without a start date", () => {
    expect(tripPhase(null, null, today)).toBe("undated");
    expect(tripPhase(undefined, "2026-06-12", today)).toBe("undated");
    expect(tripPhase("", null, today)).toBe("undated");
  });

  it("is undated for an unparseable start date", () => {
    expect(tripPhase("not-a-date", null, today)).toBe("undated");
  });

  it("is before the day before the start", () => {
    expect(tripPhase("2026-06-11", "2026-06-15", today)).toBe("before");
  });

  it("is during on the start day and on the end day (inclusive)", () => {
    expect(tripPhase("2026-06-10", "2026-06-15", today)).toBe("during");
    expect(tripPhase("2026-06-05", "2026-06-10", today)).toBe("during");
  });

  it("is after the day after the end", () => {
    expect(tripPhase("2026-06-05", "2026-06-09", today)).toBe("after");
  });

  it("treats a start with no end as a one-day trip", () => {
    expect(tripPhase("2026-06-10", null, today)).toBe("during");
    expect(tripPhase("2026-06-09", null, today)).toBe("after");
    expect(tripPhase("2026-06-11", null, today)).toBe("before");
  });

  it("treats an end before the start as a one-day trip", () => {
    expect(tripPhase("2026-06-10", "2026-06-01", today)).toBe("during");
  });

  it("uses the local date, not UTC, at both ends of the day", () => {
    expect(
      tripPhase("2026-06-10", "2026-06-10", new Date(2026, 5, 10, 0, 0, 0))
    ).toBe("during");
    expect(
      tripPhase("2026-06-10", "2026-06-10", new Date(2026, 5, 10, 23, 59, 59))
    ).toBe("during");
    expect(
      tripPhase("2026-06-11", null, new Date(2026, 5, 10, 23, 59, 59))
    ).toBe("before");
  });

  it("accepts a timestamp-shaped date by its date part", () => {
    expect(tripPhase("2026-06-10T00:00:00Z", null, today)).toBe("during");
  });
});

describe("daysToStartBucket", () => {
  const start = (days: number) => {
    const d = new Date(2026, 5, 10 + days);
    const p = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  };

  it.each([
    [1, "0-7"],
    [7, "0-7"],
    [8, "8-30"],
    [30, "8-30"],
    [31, "31-90"],
    [90, "31-90"],
    [91, "90+"],
    [400, "90+"],
  ])("%i days ahead -> %s", (days, expected) => {
    expect(daysToStartBucket(start(days), today)).toBe(expected);
  });

  it("is undefined unless the trip is in the future", () => {
    expect(daysToStartBucket(start(0), today)).toBeUndefined();
    expect(daysToStartBucket(start(-3), today)).toBeUndefined();
    expect(daysToStartBucket(null, today)).toBeUndefined();
    expect(daysToStartBucket("garbage", today)).toBeUndefined();
  });
});

describe("durationBucket", () => {
  it.each([
    [1, "1"],
    [2, "2-3"],
    [3, "2-3"],
    [4, "4-7"],
    [7, "4-7"],
    [8, "8-14"],
    [14, "8-14"],
    [15, "15+"],
    [200, "15+"],
  ])("%i days -> %s", (days, expected) => {
    expect(durationBucket(days)).toBe(expected);
  });
});

const trip: Trip = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Secret Name",
  start_date: "2026-07-01",
  end_date: "2026-07-05",
  role: "owner",
};

function opt(
  id: string,
  option_index: number,
  locCount: number,
  routes: ItineraryOptionRoute[] = []
): ItineraryOption {
  return {
    id,
    option_index,
    starting_city: null,
    ending_city: null,
    created_by: null,
    locations: Array.from({ length: locCount }, (_, i) => ({
      id: `${id}-ol${i}`,
      location_id: `${id}-l${i}`,
      sort_order: i,
      time_period: "morning",
      location: {} as never,
    })),
    routes,
  };
}

function route(stops: number): ItineraryOptionRoute {
  return {
    route_id: `r${stops}`,
    label: null,
    transport_mode: "walk",
    duration_seconds: null,
    distance_meters: null,
    sort_order: 0,
    option_location_ids: Array.from({ length: stops }, (_, i) => `s${i}`),
  };
}

function day(
  id: string,
  options: ItineraryOption[],
  active_option_id?: string | null
): ItineraryDay {
  return { id, date: null, sort_order: 0, options, active_option_id };
}

const locations = [{}, {}, {}] as never[];

describe("deriveTripSnapshot", () => {
  it("builds the full snapshot", () => {
    const snap = deriveTripSnapshot({
      trip,
      locations,
      itinerary: {
        days: [day("d1", [opt("a", 1, 2, [route(3), route(1), route(0)])])],
      },
      members: [{}, {}] as never[],
      role: "owner",
      today,
    });
    expect(snap).toEqual({
      trip_id: trip.id,
      role: "owner",
      has_dates: true,
      trip_phase: "before",
      days_to_start: "8-30",
      place_count: 3,
      planned_day_count: 1,
      route_count: 1,
      member_count: 2,
    });
  });

  it("never includes names, dates or other free text", () => {
    const snap = deriveTripSnapshot({
      trip,
      locations,
      itinerary: null,
      members: undefined,
      role: "owner",
      today,
    });
    const json = JSON.stringify(snap);
    expect(json).not.toContain("Secret Name");
    expect(json).not.toContain("2026-07");
  });

  it("omits days_to_start unless before, and member_count when unknown or 0", () => {
    const snap = deriveTripSnapshot({
      trip: { ...trip, start_date: null, end_date: null },
      locations: [],
      itinerary: { days: [] },
      members: [],
      role: null,
      today,
    });
    expect(snap).toEqual({
      trip_id: trip.id,
      has_dates: false,
      trip_phase: "undated",
      place_count: 0,
      planned_day_count: 0,
      route_count: 0,
    });
    expect("days_to_start" in snap).toBe(false);
    expect("member_count" in snap).toBe(false);
    expect("role" in snap).toBe(false);
  });

  it("counts a day by its active option, not the main one", () => {
    const d = day("d1", [opt("main", 1, 0), opt("alt", 2, 2)], "alt");
    const snap = deriveTripSnapshot({
      trip,
      locations,
      itinerary: { days: [d] },
      members: undefined,
      role: "editor",
      today,
    });
    expect(snap.planned_day_count).toBe(1);
    expect(snap.role).toBe("editor");
  });

  it("ignores locations in inactive options", () => {
    const d = day("d1", [opt("main", 1, 0), opt("alt", 2, 5)], "main");
    expect(
      deriveTripSnapshot({
        trip,
        locations,
        itinerary: { days: [d] },
        members: undefined,
        role: "owner",
        today,
      }).planned_day_count
    ).toBe(0);
  });

  it.each([[undefined], [null], ["dangling-id"]])(
    "falls back to option_index 1 when active_option_id is %s",
    (active) => {
      const d = day("d1", [opt("alt", 2, 4), opt("main", 1, 1)], active);
      expect(
        deriveTripSnapshot({
          trip,
          locations,
          itinerary: { days: [d] },
          members: undefined,
          role: "owner",
          today,
        }).planned_day_count
      ).toBe(1);
    }
  );

  it("counts routes only in active options and only with 2+ stops", () => {
    const d1 = day(
      "d1",
      [opt("m1", 1, 1, [route(2), route(1)]), opt("a1", 2, 1, [route(5)])],
      "m1"
    );
    const d2 = day("d2", [opt("m2", 1, 1, [route(4)])]);
    const d3 = day("d3", [opt("m3", 1, 0, [route(0)])]);
    expect(
      deriveTripSnapshot({
        trip,
        locations,
        itinerary: { days: [d1, d2, d3] },
        members: undefined,
        role: "owner",
        today,
      }).route_count
    ).toBe(2);
  });

  it("handles a day with no options", () => {
    expect(
      deriveTripSnapshot({
        trip,
        locations,
        itinerary: { days: [day("d1", [])] },
        members: undefined,
        role: "owner",
        today,
      }).planned_day_count
    ).toBe(0);
  });

  it("ignores an unknown role value", () => {
    const snap = deriveTripSnapshot({
      trip,
      locations,
      itinerary: null,
      members: undefined,
      role: "superuser",
      today,
    });
    expect("role" in snap).toBe(false);
  });
});
