/// <reference types="vitest/globals" />
/**
 * place_search_ended emission from useAutocomplete. Telemetry is opt-in
 * (`searchTelemetry`) so other consumers of the hook stay silent.
 */
import { act, renderHook } from "@testing-library/react";

const { mockAutocomplete, readOnlyRef, track } = vi.hoisted(() => ({
  mockAutocomplete: vi.fn(),
  readOnlyRef: { current: false },
  track: vi.fn(),
}));

vi.mock("@/lib/api", () => ({
  api: { google: { autocomplete: mockAutocomplete } },
}));
vi.mock("@/lib/read-only-context", () => ({
  useReadOnly: () => readOnlyRef.current,
}));
vi.mock("@/lib/analytics", () => ({
  track: (...a: unknown[]) => track(...a),
}));

import { useAutocomplete } from "./useAutocomplete";

const DEBOUNCE = 250;
const suggestion = (n: number) => ({
  place_id: `p${n}`,
  main_text: `Secret Place ${n}`,
  secondary_text: null,
  types: [],
});
const respond = (n: number) =>
  mockAutocomplete.mockResolvedValue({
    suggestions: Array.from({ length: n }, (_, i) => suggestion(i)),
  });

async function type(
  result: { current: ReturnType<typeof useAutocomplete> },
  q: string
) {
  act(() => result.current.setQuery(q));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(DEBOUNCE + 10);
  });
}

const ended = () =>
  track.mock.calls.filter((c) => c[0] === "place_search_ended");

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  readOnlyRef.current = false;
  respond(3);
});
afterEach(() => vi.useRealTimers());

describe("useAutocomplete place_search_ended", () => {
  it("is silent unless telemetry is enabled", async () => {
    const { result, unmount } = renderHook(() => useAutocomplete());
    await type(result, "par");
    unmount();
    expect(ended()).toEqual([]);
  });

  it("does not start a session below the minimum length", async () => {
    const { result, unmount } = renderHook(() =>
      useAutocomplete({ searchTelemetry: { tripId: "t1" } })
    );
    await type(result, "p");
    await type(result, "");
    unmount();
    expect(ended()).toEqual([]);
  });

  it("reports a selection once with rank, result and query counts", async () => {
    const { result } = renderHook(() =>
      useAutocomplete({ searchTelemetry: { tripId: "t1" } })
    );
    await type(result, "pa");
    await type(result, "par");
    act(() => result.current.endSearch("selected", 2));
    // Clearing afterwards (as the input does) must not double-report.
    await type(result, "");
    expect(ended()).toEqual([
      [
        "place_search_ended",
        {
          outcome: "selected",
          result_count: 3,
          selected_rank: 2,
          query_count: 2,
          trip_id: "t1",
        },
      ],
    ]);
    expect(JSON.stringify(track.mock.calls)).not.toContain("Secret");
  });

  it("reports abandoned when the query is cleared without a pick", async () => {
    const { result } = renderHook(() =>
      useAutocomplete({ searchTelemetry: { tripId: "t1" } })
    );
    await type(result, "par");
    await type(result, "");
    expect(ended()).toHaveLength(1);
    expect(ended()[0][1]).toMatchObject({
      outcome: "abandoned",
      result_count: 3,
      query_count: 1,
    });
  });

  it("reports no_results when abandoned over an empty list", async () => {
    respond(0);
    const { result } = renderHook(() =>
      useAutocomplete({ searchTelemetry: {} })
    );
    await type(result, "zzzz");
    act(() => result.current.endSearch("abandoned"));
    expect(ended()[0][1]).toEqual({
      outcome: "no_results",
      result_count: 0,
      query_count: 1,
    });
  });

  it("counts only network queries (cache hits are not sent)", async () => {
    const { result } = renderHook(() =>
      useAutocomplete({ searchTelemetry: {} })
    );
    await type(result, "par");
    await type(result, "pari");
    await type(result, "par"); // cached
    act(() => result.current.endSearch("abandoned"));
    expect(ended()[0][1]).toMatchObject({ query_count: 2, result_count: 3 });
  });

  it("reports abandoned on unmount mid-session", async () => {
    const { result, unmount } = renderHook(() =>
      useAutocomplete({ searchTelemetry: { tripId: "t1" } })
    );
    await type(result, "par");
    unmount();
    expect(ended()).toHaveLength(1);
    expect(ended()[0][1]).toMatchObject({ outcome: "abandoned" });
  });

  it("starts a fresh session for the next query after one ended", async () => {
    const { result } = renderHook(() =>
      useAutocomplete({ searchTelemetry: {} })
    );
    await type(result, "par");
    act(() => result.current.endSearch("selected", 1));
    await type(result, "lon");
    act(() => result.current.endSearch("abandoned"));
    expect(ended()).toHaveLength(2);
    expect(ended()[1][1]).toMatchObject({
      outcome: "abandoned",
      query_count: 1,
    });
  });

  it("resetSession ends an open session as abandoned", async () => {
    const { result } = renderHook(() =>
      useAutocomplete({ searchTelemetry: {} })
    );
    await type(result, "par");
    act(() => result.current.resetSession());
    expect(ended()).toHaveLength(1);
    expect(ended()[0][1]).toMatchObject({ outcome: "abandoned" });
  });

  it("records a pick after the session ended (blur, refocus, pick)", async () => {
    const { result } = renderHook(() =>
      useAutocomplete({ searchTelemetry: { tripId: "t1" } })
    );
    await type(result, "par");
    act(() => result.current.endSearch("abandoned")); // blur
    act(() => result.current.endSearch("selected", 2)); // pick after refocus
    expect(ended()).toHaveLength(2);
    expect(ended()[1][1]).toEqual({
      outcome: "selected",
      result_count: 3,
      selected_rank: 2,
      query_count: 0,
      trip_id: "t1",
    });
  });

  it("a tripId change neither refetches nor splits the session", async () => {
    const { result, rerender } = renderHook(
      ({ tripId }) => useAutocomplete({ searchTelemetry: { tripId } }),
      { initialProps: { tripId: "t1" } }
    );
    await type(result, "par");
    expect(mockAutocomplete).toHaveBeenCalledTimes(1);
    rerender({ tripId: "t2" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEBOUNCE * 4);
    });
    expect(mockAutocomplete).toHaveBeenCalledTimes(1);
    expect(ended()).toEqual([]); // no abandon from re-creating the session
    act(() => result.current.endSearch("selected", 1));
    expect(ended()).toHaveLength(1);
    expect(ended()[0][1]).toMatchObject({
      trip_id: "t2",
      query_count: 1,
      result_count: 3,
    });
  });

  it("never reports in read-only mode", async () => {
    readOnlyRef.current = true;
    const { result, unmount } = renderHook(() =>
      useAutocomplete({ searchTelemetry: { tripId: "t1" } })
    );
    await type(result, "par");
    act(() => result.current.endSearch("abandoned"));
    unmount();
    expect(ended()).toEqual([]);
    expect(mockAutocomplete).not.toHaveBeenCalled();
  });

  it("a failed request still counts as a sent query", async () => {
    mockAutocomplete.mockRejectedValue(new Error("boom"));
    const { result } = renderHook(() =>
      useAutocomplete({ searchTelemetry: {} })
    );
    await type(result, "par");
    act(() => result.current.endSearch("abandoned"));
    expect(ended()[0][1]).toMatchObject({
      outcome: "abandoned",
      query_count: 1,
      result_count: 0,
    });
    expect(JSON.stringify(ended())).not.toContain("boom");
  });
});
