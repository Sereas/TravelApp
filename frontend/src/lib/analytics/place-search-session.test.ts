import { describe, expect, it, vi } from "vitest";
import { createPlaceSearchSession } from "./place-search-session";

function setup(tripId?: string) {
  const emit = vi.fn();
  const session = createPlaceSearchSession(emit, tripId);
  return { emit, session };
}

describe("createPlaceSearchSession", () => {
  it("emits nothing when no session was started", () => {
    const { emit, session } = setup();
    session.abandon();
    session.select(1);
    expect(emit).not.toHaveBeenCalled();
  });

  it("reports a selection with rank, result count and query count", () => {
    const { emit, session } = setup("trip-1");
    session.start();
    session.querySent();
    session.querySent();
    session.results(5);
    session.select(3);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith({
      outcome: "selected",
      result_count: 5,
      selected_rank: 3,
      query_count: 2,
      trip_id: "trip-1",
    });
  });

  it("allows a selection without a rank (an existing trip place)", () => {
    const { emit, session } = setup();
    session.start();
    session.querySent();
    session.results(2);
    session.select();
    expect(emit.mock.calls[0][0]).toEqual({
      outcome: "selected",
      result_count: 2,
      query_count: 1,
    });
    expect("selected_rank" in emit.mock.calls[0][0]).toBe(false);
  });

  it("reports abandoned when the last list had results", () => {
    const { emit, session } = setup();
    session.start();
    session.querySent();
    session.results(4);
    session.abandon();
    expect(emit).toHaveBeenCalledWith({
      outcome: "abandoned",
      result_count: 4,
      query_count: 1,
    });
  });

  it("reports no_results when abandoned over an empty last list", () => {
    const { emit, session } = setup();
    session.start();
    session.querySent();
    session.results(3);
    session.querySent();
    session.results(0);
    session.abandon();
    expect(emit.mock.calls[0][0]).toMatchObject({
      outcome: "no_results",
      result_count: 0,
      query_count: 2,
    });
  });

  it("reports abandoned (not no_results) when no list ever arrived", () => {
    const { emit, session } = setup();
    session.start();
    session.querySent();
    session.abandon();
    expect(emit.mock.calls[0][0]).toMatchObject({
      outcome: "abandoned",
      result_count: 0,
      query_count: 1,
    });
  });

  it("ends only once per session", () => {
    const { emit, session } = setup();
    session.start();
    session.select(1);
    session.abandon();
    session.select(2);
    expect(emit).toHaveBeenCalledTimes(1);
  });

  it("start is idempotent while active, and a new session starts fresh", () => {
    const { emit, session } = setup();
    session.start();
    session.querySent();
    session.start();
    session.querySent();
    session.results(2);
    session.abandon();
    expect(emit.mock.calls[0][0].query_count).toBe(2);

    session.start();
    session.querySent();
    session.results(7);
    session.select(1);
    expect(emit).toHaveBeenCalledTimes(2);
    expect(emit.mock.calls[1][0]).toMatchObject({
      query_count: 1,
      result_count: 7,
    });
  });

  it("ignores results and queries after the session ended", () => {
    const { emit, session } = setup();
    session.start();
    session.abandon();
    session.querySent();
    session.results(9);
    session.start();
    session.abandon();
    expect(emit.mock.calls[1][0]).toMatchObject({
      query_count: 0,
      result_count: 0,
    });
  });

  it("a selection after the session already ended is recorded as a fresh one", () => {
    const { emit, session } = setup("t");
    session.start();
    session.querySent();
    session.results(4);
    session.abandon(); // e.g. blur
    session.select(2, 4); // refocus, then pick from the reopened list
    expect(emit).toHaveBeenCalledTimes(2);
    expect(emit.mock.calls[1][0]).toEqual({
      outcome: "selected",
      result_count: 4,
      selected_rank: 2,
      query_count: 0,
      trip_id: "t",
    });
  });

  it("select without a session and without a fallback count stays silent", () => {
    const { emit, session } = setup();
    session.select(1);
    expect(emit).not.toHaveBeenCalled();
  });

  it("setTripId updates the trip id of an open session", () => {
    const { emit, session } = setup("a");
    session.start();
    session.setTripId("b");
    session.abandon();
    expect(emit.mock.calls[0][0].trip_id).toBe("b");
  });

  it("only ever carries the allowed keys (no query text, no place names)", () => {
    const { emit, session } = setup("t");
    session.start();
    session.querySent();
    session.results(1);
    session.select(1);
    expect(Object.keys(emit.mock.calls[0][0]).sort()).toEqual(
      [
        "outcome",
        "query_count",
        "result_count",
        "selected_rank",
        "trip_id",
      ].sort()
    );
  });

  it("never lets an emit failure escape", () => {
    const session = createPlaceSearchSession(() => {
      throw new Error("down");
    });
    session.start();
    expect(() => session.abandon()).not.toThrow();
  });
});
