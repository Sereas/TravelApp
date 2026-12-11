/// <reference types="vitest/globals" />
import { act, renderHook } from "@testing-library/react";
import type { TripProgressProps } from "./trip-progress";

const track = vi.fn();
vi.mock("./index", () => ({ track: (...a: unknown[]) => track(...a) }));

import { useTripProgress } from "./useTripProgress";

const base: TripProgressProps = {
  trip_id: "t1",
  has_dates: false,
  trip_phase: "undated",
  place_count: 1,
  planned_day_count: 0,
  day_count: 0,
  route_count: 0,
  member_count: 1,
};

beforeEach(() => {
  vi.useFakeTimers();
  track.mockClear();
});
afterEach(() => vi.useRealTimers());

function setup() {
  return renderHook(
    ({ p }: { p: TripProgressProps | null }) => useTripProgress(p),
    { initialProps: { p: base as TripProgressProps | null } }
  );
}

function setVisibility(state: "hidden" | "visible") {
  Object.defineProperty(document, "visibilityState", {
    value: state,
    configurable: true,
  });
}

describe("useTripProgress", () => {
  it("emits after the debounce and ignores the initial props", () => {
    const { rerender } = setup();
    act(() => vi.advanceTimersByTime(5000));
    expect(track).not.toHaveBeenCalled();
    rerender({ p: { ...base, place_count: 2 } });
    act(() => vi.advanceTimersByTime(2000));
    expect(track).toHaveBeenCalledWith("trip_progress", {
      ...base,
      place_count: 2,
    });
  });

  it("flushes a pending change on unmount", () => {
    const { rerender, unmount } = setup();
    rerender({ p: { ...base, place_count: 2 } });
    unmount();
    expect(track).toHaveBeenCalledTimes(1);
    expect(track.mock.calls[0][1].place_count).toBe(2);
  });

  it("flushes on pagehide", () => {
    const { rerender } = setup();
    rerender({ p: { ...base, place_count: 2 } });
    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });
    expect(track).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(5000));
    expect(track).toHaveBeenCalledTimes(1);
  });

  it("flushes when the page becomes hidden, not when visible", () => {
    const { rerender } = setup();
    rerender({ p: { ...base, place_count: 2 } });
    setVisibility("visible");
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(track).not.toHaveBeenCalled();
    setVisibility("hidden");
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(track).toHaveBeenCalledTimes(1);
    setVisibility("visible");
  });

  it("removes its listeners on unmount", () => {
    const remove = vi.spyOn(window, "removeEventListener");
    const removeDoc = vi.spyOn(document, "removeEventListener");
    const { unmount } = setup();
    unmount();
    expect(remove).toHaveBeenCalledWith("pagehide", expect.any(Function));
    expect(removeDoc).toHaveBeenCalledWith(
      "visibilitychange",
      expect.any(Function)
    );
    remove.mockRestore();
    removeDoc.mockRestore();
  });
});
