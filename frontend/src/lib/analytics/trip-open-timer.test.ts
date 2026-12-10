/// <reference types="vitest/globals" />
import {
  afterPaint,
  markTripNavigation,
  noteRouteRendered,
  startTripOpen,
  resetTripOpenForTests,
} from "./trip-open-timer";

const track = vi.fn();
vi.mock("./index", () => ({ track: (...a: unknown[]) => track(...a) }));

let now = 0;
const mobileMq = (q: string) =>
  ({ matches: q === "(max-width: 767px)" }) as MediaQueryList;
const desktopMq = () => ({ matches: false }) as MediaQueryList;
const ALLOWED_KEYS = [
  "title_visible_ms",
  "places_usable_ms",
  "itinerary_ready_ms",
  "map_ready_ms",
  "nav",
  "reopen",
  "place_count",
  "place_bucket",
  "day_count",
  "device",
  "timed_out",
  "abandoned",
].sort();

function props(call = 0): Record<string, unknown> {
  return track.mock.calls[call][1] as Record<string, unknown>;
}

function markAll(timer: ReturnType<typeof startTripOpen>) {
  timer.mark("title_visible");
  timer.mark("places_usable");
  timer.mark("itinerary_ready");
}

beforeEach(() => {
  vi.useFakeTimers();
  track.mockReset();
  now = 1000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  resetTripOpenForTests();
  vi.stubGlobal("matchMedia", mobileMq);
  delete (window as { __tripOpenTimings?: unknown }).__tripOpenTimings;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("nav detection", () => {
  it("soft: a fresh matching click mark is the start", () => {
    now = 500;
    markTripNavigation("t1");
    now = 900;
    const timer = startTripOpen("t1");
    now = 1200;
    timer.mark("title_visible");
    markAllExceptTitle(timer);
    expect(props().nav).toBe("soft");
    expect(props().title_visible_ms).toBe(700);
  });

  it("consumes the click mark (second start for the same trip is not measured from it)", () => {
    markTripNavigation("t1");
    const first = startTripOpen("t1");
    markAll(first);
    track.mockClear();
    now = 5000;
    const second = startTripOpen("t1");
    now = 5100;
    second.mark("title_visible");
    markAllExceptTitle(second);
    expect(props().title_visible_ms).toBe(100);
    expect(props().nav).toBe("soft");
  });

  it("ignores a stale (>= 10 s) click mark and falls back to mount time", () => {
    now = 0;
    noteRouteRendered();
    markTripNavigation("t1");
    now = 10_000;
    const timer = startTripOpen("t1");
    now = 10_050;
    timer.mark("title_visible");
    markAllExceptTitle(timer);
    expect(props().nav).toBe("soft");
    expect(props().title_visible_ms).toBe(50);
  });

  it("ignores a click mark for another trip", () => {
    noteRouteRendered();
    markTripNavigation("other");
    const timer = startTripOpen("t1");
    now = 1040;
    timer.mark("title_visible");
    markAllExceptTitle(timer);
    expect(props().nav).toBe("soft");
    expect(props().title_visible_ms).toBe(40);
  });

  it("hard: first route in the document is measured from time origin", () => {
    const timer = startTripOpen("t1");
    now = 1800;
    timer.mark("title_visible");
    markAllExceptTitle(timer);
    expect(props().nav).toBe("hard");
    expect(props().title_visible_ms).toBe(1800);
  });

  it("soft once another route (the trips list) was rendered first", () => {
    noteRouteRendered();
    const timer = startTripOpen("t1");
    markAll(timer);
    expect(props().nav).toBe("soft");
  });

  it("soft for a later trip in the same document", () => {
    markAll(startTripOpen("t1"));
    track.mockClear();
    markAll(startTripOpen("t2"));
    expect(props().nav).toBe("soft");
  });
});

function markAllExceptTitle(timer: ReturnType<typeof startTripOpen>) {
  timer.mark("places_usable");
  timer.mark("itinerary_ready");
}

describe("milestones and finish", () => {
  it("records first call only per milestone", () => {
    const timer = startTripOpen("t1");
    now = 1100;
    timer.mark("title_visible");
    now = 1500;
    timer.mark("title_visible");
    markAllExceptTitle(timer);
    expect(props().title_visible_ms).toBe(1100);
  });

  it("sends exactly one event once the three milestones are marked", () => {
    const timer = startTripOpen("t1");
    timer.mark("title_visible");
    timer.mark("places_usable");
    expect(track).not.toHaveBeenCalled();
    timer.mark("itinerary_ready");
    expect(track).toHaveBeenCalledTimes(1);
    expect(track.mock.calls[0][0]).toBe("trip_opened");
    timer.mark("map_ready");
    timer.finish({ place_count: 3, day_count: 1 });
    vi.advanceTimersByTime(30_000);
    window.dispatchEvent(new Event("pagehide"));
    expect(track).toHaveBeenCalledTimes(1);
    expect(props().timed_out).toBe(false);
  });

  it("includes map_ready_ms when marked before completion", () => {
    const timer = startTripOpen("t1");
    now = 1300;
    timer.mark("map_ready");
    markAll(timer);
    expect(props().map_ready_ms).toBe(1300);
  });

  it("omits unmarked milestones on timeout and flags timed_out", () => {
    const timer = startTripOpen("t1");
    timer.mark("title_visible");
    timer.mark("places_usable");
    vi.advanceTimersByTime(20_000);
    expect(track).toHaveBeenCalledTimes(1);
    const p = props();
    expect(p.timed_out).toBe(true);
    expect(p.abandoned).toBe(false);
    expect("itinerary_ready_ms" in p).toBe(false);
    expect("map_ready_ms" in p).toBe(false);
    timer.mark("itinerary_ready");
    expect(track).toHaveBeenCalledTimes(1);
  });

  it("sends on pagehide", () => {
    const timer = startTripOpen("t1");
    timer.mark("title_visible");
    window.dispatchEvent(new Event("pagehide"));
    window.dispatchEvent(new Event("pagehide"));
    expect(track).toHaveBeenCalledTimes(1);
    expect(props().abandoned).toBe(true);
    expect(props().timed_out).toBe(false);
    expect(props().title_visible_ms).toBeDefined();
  });

  it("sends on visibilitychange to hidden", () => {
    startTripOpen("t1");
    const spy = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(track).toHaveBeenCalledTimes(1);
    expect(props().abandoned).toBe(true);
    expect(props().timed_out).toBe(false);
    spy.mockRestore();
  });

  it("does not send on visibilitychange while visible", () => {
    startTripOpen("t1");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(track).not.toHaveBeenCalled();
  });

  it("is inert after sending: no listeners or timers left", () => {
    const timer = startTripOpen("t1");
    markAll(timer);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("is safe under StrictMode re-entry (same trip returns the same timer)", () => {
    const a = startTripOpen("t1");
    a.release();
    const b = startTripOpen("t1");
    expect(b).toBe(a);
    return Promise.resolve().then(() => {
      markAll(b);
      expect(track).toHaveBeenCalledTimes(1);
    });
  });

  it("release without re-acquire disposes silently", async () => {
    const timer = startTripOpen("t1");
    timer.release();
    await Promise.resolve();
    expect(vi.getTimerCount()).toBe(0);
    window.dispatchEvent(new Event("pagehide"));
    vi.advanceTimersByTime(30_000);
    expect(track).not.toHaveBeenCalled();
  });
});

describe("properties", () => {
  it("uses exactly the allowlisted keys", () => {
    const timer = startTripOpen("t1");
    timer.finish({ place_count: 5, day_count: 2 });
    markAll(timer);
    expect(Object.keys(props()).sort()).toEqual(
      ALLOWED_KEYS.filter((k) => k !== "map_ready_ms")
    );
    expect(JSON.stringify(props())).not.toContain("t1");
  });

  it.each([
    [0, "0-20"],
    [20, "0-20"],
    [21, "21-60"],
    [60, "21-60"],
    [61, "61+"],
    [500, "61+"],
  ])("buckets %i places as %s", (count, bucket) => {
    const timer = startTripOpen("t1");
    timer.finish({ place_count: count, day_count: 0 });
    markAll(timer);
    expect(props().place_count).toBe(count);
    expect(props().place_bucket).toBe(bucket);
  });

  it("passes the trip snapshot fields through, and nothing else", () => {
    const timer = startTripOpen("t1");
    timer.finish({
      place_count: 6,
      day_count: 3,
      trip_id: "11111111-1111-4111-8111-111111111111",
      role: "owner",
      has_dates: true,
      trip_phase: "before",
      days_to_start: "8-30",
      planned_day_count: 2,
      route_count: 1,
      member_count: 2,
      // Not part of the contract: must be dropped, never forwarded.
      name: "Secret",
    } as never);
    markAll(timer);
    expect(props()).toMatchObject({
      trip_id: "11111111-1111-4111-8111-111111111111",
      role: "owner",
      has_dates: true,
      trip_phase: "before",
      days_to_start: "8-30",
      place_count: 6,
      day_count: 3,
      planned_day_count: 2,
      route_count: 1,
      member_count: 2,
    });
    expect("name" in props()).toBe(false);
    expect(JSON.stringify(props())).not.toContain("Secret");
  });

  it("omits optional snapshot fields that are not provided", () => {
    const timer = startTripOpen("t1");
    timer.finish({
      place_count: 0,
      day_count: 0,
      trip_id: "x",
      has_dates: false,
      trip_phase: "undated",
      planned_day_count: 0,
      route_count: 0,
    });
    markAll(timer);
    for (const k of ["role", "days_to_start", "member_count"]) {
      expect(k in props()).toBe(false);
    }
  });

  it("evaluates a lazy extra only at send time, with the latest state", () => {
    let members = 1;
    const getter = vi.fn(() => ({
      place_count: 2,
      day_count: 1,
      member_count: members,
    }));
    const timer = startTripOpen("t1");
    timer.finish(getter);
    expect(getter).not.toHaveBeenCalled();
    members = 3; // a late-arriving members response
    markAll(timer);
    expect(getter).toHaveBeenCalledTimes(1);
    expect(props().member_count).toBe(3);
  });

  it("does not evaluate a lazy extra once the event was sent", () => {
    const timer = startTripOpen("t1");
    timer.finish({ place_count: 1, day_count: 1 });
    markAll(timer);
    expect(track).toHaveBeenCalledTimes(1);
    const getter = vi.fn(() => ({ place_count: 9, day_count: 9 }));
    timer.finish(getter);
    expect(getter).not.toHaveBeenCalled();
  });

  it("reports day_count", () => {
    const timer = startTripOpen("t1");
    timer.finish({ place_count: 1, day_count: 7 });
    markAll(timer);
    expect(props().day_count).toBe(7);
  });

  it("reopen is false first time and true for the same trip later", () => {
    markAll(startTripOpen("t1"));
    expect(props(0).reopen).toBe(false);
    markAll(startTripOpen("t1"));
    expect(props(1).reopen).toBe(true);
  });

  it("device is mobile when the narrow media query matches", () => {
    vi.stubGlobal(
      "matchMedia",
      (q: string) => ({ matches: q === "(max-width: 767px)" }) as MediaQueryList
    );
    markAll(startTripOpen("t1"));
    expect(props().device).toBe("mobile");
    vi.unstubAllGlobals();
  });

  it("device falls back to desktop when matchMedia is missing or throws", () => {
    vi.stubGlobal("matchMedia", undefined);
    markAll(startTripOpen("t1"));
    vi.advanceTimersByTime(5000);
    expect(props().device).toBe("desktop");
    vi.unstubAllGlobals();
  });
});

describe("map_ready ordering", () => {
  it("desktop: waits for map_ready after the required milestones, then sends", () => {
    vi.stubGlobal("matchMedia", desktopMq);
    const timer = startTripOpen("t1");
    markAll(timer);
    expect(track).not.toHaveBeenCalled();
    now = 2500;
    timer.mark("map_ready");
    expect(track).toHaveBeenCalledTimes(1);
    expect(props().map_ready_ms).toBe(2500);
    expect(props().abandoned).toBe(false);
    expect(props().timed_out).toBe(false);
  });

  it("desktop: sends without map_ready after 5 s", () => {
    vi.stubGlobal("matchMedia", desktopMq);
    markAll(startTripOpen("t1"));
    vi.advanceTimersByTime(4999);
    expect(track).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(track).toHaveBeenCalledTimes(1);
    expect("map_ready_ms" in props()).toBe(false);
    expect(props().timed_out).toBe(false);
  });

  it("desktop: a hide during the map wait sends a complete event, not abandoned", () => {
    vi.stubGlobal("matchMedia", desktopMq);
    markAll(startTripOpen("t1"));
    window.dispatchEvent(new Event("pagehide"));
    expect(track).toHaveBeenCalledTimes(1);
    expect(props().abandoned).toBe(false);
    expect(props().timed_out).toBe(false);
  });

  it("desktop: map_ready first, then required: sends on the last required mark", () => {
    vi.stubGlobal("matchMedia", desktopMq);
    const timer = startTripOpen("t1");
    timer.mark("map_ready");
    markAll(timer);
    expect(track).toHaveBeenCalledTimes(1);
  });

  it("mobile: sends immediately without waiting for the map", () => {
    markAll(startTripOpen("t1"));
    expect(track).toHaveBeenCalledTimes(1);
  });

  it("keeps recording late map_ready into lab hooks after the event was sent", () => {
    const mark = vi
      .spyOn(performance, "mark")
      .mockImplementation(() => ({}) as PerformanceMark);
    const timer = startTripOpen("t1");
    markAll(timer);
    track.mockClear();
    mark.mockClear();
    now = 4000;
    timer.mark("map_ready");
    expect(mark).toHaveBeenCalledWith("trip_open:map_ready");
    expect(
      (window as unknown as { __tripOpenTimings: Record<string, unknown> })
        .__tripOpenTimings.map_ready_ms
    ).toBe(4000);
    expect(track).not.toHaveBeenCalled();
  });

  it("desktop: a late map_ready after the 5 s send is still recorded for lab", () => {
    vi.stubGlobal("matchMedia", desktopMq);
    const timer = startTripOpen("t1");
    markAll(timer);
    vi.advanceTimersByTime(5000);
    now = 9000;
    timer.mark("map_ready");
    expect(track).toHaveBeenCalledTimes(1);
    expect(
      (window as unknown as { __tripOpenTimings: Record<string, unknown> })
        .__tripOpenTimings.map_ready_ms
    ).toBe(9000);
  });
});

describe("release during the map wait", () => {
  it("sends the complete event (without map_ready) before disposing", async () => {
    vi.stubGlobal("matchMedia", desktopMq);
    const timer = startTripOpen("t1");
    markAll(timer);
    expect(track).not.toHaveBeenCalled();
    timer.release();
    await Promise.resolve();
    expect(track).toHaveBeenCalledTimes(1);
    expect("map_ready_ms" in props()).toBe(false);
    expect(props().abandoned).toBe(false);
    expect(props().timed_out).toBe(false);
    vi.advanceTimersByTime(30_000);
    expect(track).toHaveBeenCalledTimes(1);
  });

  it("does not send on release when the required milestones are missing", async () => {
    vi.stubGlobal("matchMedia", desktopMq);
    const timer = startTripOpen("t1");
    timer.mark("title_visible");
    timer.release();
    await Promise.resolve();
    expect(track).not.toHaveBeenCalled();
  });

  it("StrictMode re-acquire during the wait does not send early", async () => {
    vi.stubGlobal("matchMedia", desktopMq);
    const timer = startTripOpen("t1");
    markAll(timer);
    timer.release();
    startTripOpen("t1");
    await Promise.resolve();
    expect(track).not.toHaveBeenCalled();
  });
});

describe("lab hooks", () => {
  it("populates window.__tripOpenTimings with numbers, nav and reopen only", () => {
    const timer = startTripOpen("t1");
    now = 1250;
    timer.mark("title_visible");
    const t = (
      window as unknown as { __tripOpenTimings: Record<string, unknown> }
    ).__tripOpenTimings;
    expect(t).toEqual({
      nav: "hard",
      reopen: false,
      title_visible_ms: 1250,
    });
  });

  it("calls performance.mark with trip_open:<name>, once per name", () => {
    const mark = vi
      .spyOn(performance, "mark")
      .mockImplementation(() => ({}) as PerformanceMark);
    const timer = startTripOpen("t1");
    timer.mark("map_ready");
    timer.mark("map_ready");
    expect(mark).toHaveBeenCalledTimes(1);
    expect(mark).toHaveBeenCalledWith("trip_open:map_ready");
  });

  it("survives performance.mark throwing", () => {
    vi.spyOn(performance, "mark").mockImplementation(() => {
      throw new Error("nope");
    });
    const timer = startTripOpen("t1");
    expect(() => markAll(timer)).not.toThrow();
    expect(track).toHaveBeenCalledTimes(1);
  });
});

describe("afterPaint", () => {
  it("runs after two animation frames", () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      frames.push(cb);
      return frames.length;
    });
    const cb = vi.fn();
    afterPaint(cb);
    expect(cb).not.toHaveBeenCalled();
    frames.shift()!(0);
    expect(cb).not.toHaveBeenCalled();
    frames.shift()!(0);
    expect(cb).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it("falls back to setTimeout(0) without requestAnimationFrame", () => {
    vi.stubGlobal("requestAnimationFrame", undefined);
    const cb = vi.fn();
    afterPaint(cb);
    expect(cb).not.toHaveBeenCalled();
    vi.advanceTimersByTime(0);
    expect(cb).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });
});
