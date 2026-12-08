/**
 * Tests for the pure "move a stop" helpers:
 *   itinerary-derived: getVisualOrder, normalizeTimePeriod
 *   itinerary-mutations: moveOptionLocation, resolveRowMove
 */
import { describe, expect, it } from "vitest";

import { getVisualOrder, normalizeTimePeriod } from "./itinerary-derived";
import { moveOptionLocation, resolveRowMove } from "./itinerary-mutations";
import type { ItineraryOption, ItineraryOptionLocation } from "@/lib/api";

function ol(
  id: string,
  sort_order: number,
  time_period: string
): ItineraryOptionLocation {
  return {
    id,
    location_id: `loc-${id}`,
    sort_order,
    time_period,
    location: {
      id: `loc-${id}`,
      name: `Place ${id}`,
      city: null,
      address: null,
      google_link: null,
      category: null,
      note: null,
      working_hours: null,
      useful_link: null,
      requires_booking: null,
      latitude: null,
      longitude: null,
      image_url: null,
      user_image_url: null,
      user_image_crop: null,
      attribution_name: null,
      attribution_uri: null,
    },
  };
}

function option(locations: ItineraryOptionLocation[]): ItineraryOption {
  return {
    id: "opt-1",
    option_index: 1,
    starting_city: null,
    ending_city: null,
    created_by: null,
    locations,
    routes: [],
  };
}

// a1,a2 morning; b1 afternoon; c1,c2 evening
const sample = option([
  ol("a1", 0, "morning"),
  ol("a2", 1, "morning"),
  ol("b1", 2, "afternoon"),
  ol("c1", 3, "evening"),
  ol("c2", 4, "evening"),
]);

describe("normalizeTimePeriod", () => {
  it("passes valid periods through and defaults unknown/empty to morning", () => {
    expect(normalizeTimePeriod("night")).toBe("night");
    expect(normalizeTimePeriod("")).toBe("morning");
    expect(normalizeTimePeriod(null)).toBe("morning");
    expect(normalizeTimePeriod("brunch")).toBe("morning");
  });
});

describe("getVisualOrder", () => {
  it("orders by period first, then sort_order", () => {
    const o = option([
      ol("n", 0, "night"),
      ol("m2", 5, "morning"),
      ol("e", 1, "evening"),
      ol("m1", 3, "morning"),
      ol("x", 2, ""),
    ]);
    expect(getVisualOrder(o).map((l) => l.id)).toEqual([
      "x",
      "m1",
      "m2",
      "e",
      "n",
    ]);
  });

  it("does not mutate the option", () => {
    const o = option([ol("b", 1, "evening"), ol("a", 0, "morning")]);
    getVisualOrder(o);
    expect(o.locations.map((l) => l.id)).toEqual(["b", "a"]);
  });
});

describe("moveOptionLocation", () => {
  it("moves within a period (before a sibling)", () => {
    const r = moveOptionLocation(sample, "a2", {
      toPeriod: "morning",
      beforeOlId: "a1",
    });
    expect(r?.olIds).toEqual(["a2", "a1", "b1", "c1", "c2"]);
    expect(r?.timePeriods).toEqual({});
    expect(r?.position).toBe(1);
    expect(r?.periodCount).toBe(2);
  });

  it("moves across periods before a target row and reports the period change", () => {
    const r = moveOptionLocation(sample, "a1", {
      toPeriod: "evening",
      beforeOlId: "c2",
    });
    expect(r?.olIds).toEqual(["a2", "b1", "c1", "a1", "c2"]);
    expect(r?.timePeriods).toEqual({ a1: "evening" });
    expect(r?.toPeriod).toBe("evening");
    expect(r?.position).toBe(2);
    expect(r?.periodCount).toBe(3);
  });

  it("moves to the end of a period", () => {
    const r = moveOptionLocation(sample, "a1", {
      toPeriod: "afternoon",
      beforeOlId: "end",
    });
    expect(r?.olIds).toEqual(["a2", "b1", "a1", "c1", "c2"]);
    expect(r?.timePeriods).toEqual({ a1: "afternoon" });
    expect(r?.position).toBe(2);
  });

  it("moves into an empty period", () => {
    const r = moveOptionLocation(sample, "b1", {
      toPeriod: "night",
      beforeOlId: "end",
    });
    expect(r?.olIds).toEqual(["a1", "a2", "c1", "c2", "b1"]);
    expect(r?.timePeriods).toEqual({ b1: "night" });
    expect(r?.position).toBe(1);
    expect(r?.periodCount).toBe(1);
  });

  it("returns null for no-ops: first row before itself, last row to end of own period, drop on next sibling", () => {
    expect(
      moveOptionLocation(sample, "a1", {
        toPeriod: "morning",
        beforeOlId: "a1",
      })
    ).toBeNull();
    expect(
      moveOptionLocation(sample, "a2", {
        toPeriod: "morning",
        beforeOlId: "end",
      })
    ).toBeNull();
    // a1 before a2 is where a1 already is
    expect(
      moveOptionLocation(sample, "a1", {
        toPeriod: "morning",
        beforeOlId: "a2",
      })
    ).toBeNull();
  });

  it("returns null when ids are unknown or the anchor is not in the target period", () => {
    expect(
      moveOptionLocation(sample, "nope", {
        toPeriod: "morning",
        beforeOlId: "end",
      })
    ).toBeNull();
    expect(
      moveOptionLocation(sample, "a1", {
        toPeriod: "morning",
        beforeOlId: "c1",
      })
    ).toBeNull();
  });

  it("treats rows with a missing period as morning", () => {
    const o = option([ol("x", 0, ""), ol("y", 1, "afternoon")]);
    const r = moveOptionLocation(o, "y", {
      toPeriod: "morning",
      beforeOlId: "x",
    });
    expect(r?.olIds).toEqual(["y", "x"]);
    expect(r?.timePeriods).toEqual({ y: "morning" });
  });

  it("does not mutate the input option", () => {
    const before = JSON.stringify(sample);
    moveOptionLocation(sample, "a1", {
      toPeriod: "evening",
      beforeOlId: "end",
    });
    expect(JSON.stringify(sample)).toBe(before);
  });
});

describe("resolveRowMove", () => {
  it("earlier targets the previous sibling in the same period", () => {
    expect(resolveRowMove(sample, "a2", "earlier")).toEqual({
      toPeriod: "morning",
      beforeOlId: "a1",
    });
    expect(resolveRowMove(sample, "c2", "earlier")).toEqual({
      toPeriod: "evening",
      beforeOlId: "c1",
    });
  });

  it("later targets after the next sibling (before the one after it, or end)", () => {
    expect(resolveRowMove(sample, "c1", "later")).toEqual({
      toPeriod: "evening",
      beforeOlId: "end",
    });
    const three = option([
      ol("a", 0, "morning"),
      ol("b", 1, "morning"),
      ol("c", 2, "morning"),
    ]);
    expect(resolveRowMove(three, "a", "later")).toEqual({
      toPeriod: "morning",
      beforeOlId: "c",
    });
  });

  it("returns null at the period boundaries", () => {
    expect(resolveRowMove(sample, "a1", "earlier")).toBeNull();
    expect(resolveRowMove(sample, "a2", "later")).toBeNull();
    expect(resolveRowMove(sample, "b1", "earlier")).toBeNull();
    expect(resolveRowMove(sample, "b1", "later")).toBeNull();
  });

  it("period moves go to the end of that period", () => {
    expect(resolveRowMove(sample, "a1", { toPeriod: "night" })).toEqual({
      toPeriod: "night",
      beforeOlId: "end",
    });
  });

  it("returns null for unknown rows or moving to the current period", () => {
    expect(resolveRowMove(sample, "zz", "earlier")).toBeNull();
    expect(resolveRowMove(sample, "a1", { toPeriod: "morning" })).toBeNull();
  });
});
