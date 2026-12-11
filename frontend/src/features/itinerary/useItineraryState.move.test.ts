/**
 * useItineraryState — moving stops (U1) and honest action errors (U2).
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useItineraryState } from "./useItineraryState";
import type {
  ItineraryOptionLocation,
  ItineraryResponse,
  Location,
} from "@/lib/api";

const mockNotifyError = vi.fn();
vi.mock("@/lib/feedback", () => ({
  notify: {
    error: (...a: unknown[]) => mockNotifyError(...a),
    success: vi.fn(),
  },
}));

const mockGet = vi.fn();
const mockReorder = vi.fn();
const mockUpdateDay = vi.fn();
const mockUpdateOl = vi.fn();
const mockGenerate = vi.fn();
const mockAddOl = vi.fn();

vi.mock("@/lib/api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
  return {
    ...actual,
    api: {
      ...actual.api,
      itinerary: {
        ...actual.api.itinerary,
        get: (...a: unknown[]) => mockGet(...a),
        reorderOptionLocations: (...a: unknown[]) => mockReorder(...a),
        updateDay: (...a: unknown[]) => mockUpdateDay(...a),
        updateOptionLocation: (...a: unknown[]) => mockUpdateOl(...a),
        generateDays: (...a: unknown[]) => mockGenerate(...a),
        addLocationToOption: (...a: unknown[]) => mockAddOl(...a),
      },
    },
  };
});

/** The `retry` passed to the most recent `notify.error(msg, { retry })`. */
function retryOfLastError(): () => void {
  const calls = mockNotifyError.mock.calls;
  const retry = calls[calls.length - 1]?.[1]?.retry;
  expect(retry).toEqual(expect.any(Function));
  return retry as () => void;
}

function ol(id: string, sort: number, period: string): ItineraryOptionLocation {
  return {
    id,
    location_id: `loc-${id}`,
    sort_order: sort,
    time_period: period,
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

function build(): ItineraryResponse {
  return {
    days: [
      {
        id: "day-1",
        date: "2026-09-01",
        sort_order: 0,
        active_option_id: null,
        options: [
          {
            id: "opt-1",
            option_index: 1,
            starting_city: null,
            ending_city: null,
            created_by: null,
            locations: [
              ol("a", 0, "morning"),
              ol("b", 1, "morning"),
              ol("c", 2, "afternoon"),
            ],
            routes: [],
          },
          {
            id: "opt-2",
            option_index: 2,
            starting_city: null,
            ending_city: null,
            created_by: null,
            locations: [],
            routes: [],
          },
        ],
      },
    ],
  };
}

async function setup(locations: Location[] = []) {
  mockGet.mockResolvedValue(build());
  const hook = renderHook(() =>
    useItineraryState({ tripId: "trip-1", enabled: true, locations })
  );
  await waitFor(() => expect(hook.result.current.itinerary).not.toBeNull());
  return hook;
}

function stops(result: { current: ReturnType<typeof useItineraryState> }) {
  return result.current.itinerary!.days[0].options[0].locations.map((l) => ({
    id: l.id,
    sort: l.sort_order,
    period: l.time_period,
  }));
}

describe("handleMoveOptionLocation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockReorder.mockResolvedValue([]);
  });

  it("makes exactly one reorder call carrying order and time_periods, and patches optimistically", async () => {
    const { result } = await setup();

    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.handleMoveOptionLocation(
        "day-1",
        "opt-1",
        "a",
        { toPeriod: "afternoon", beforeOlId: "end" }
      );
    });

    expect(ok).toBe(true);
    expect(mockReorder).toHaveBeenCalledTimes(1);
    expect(mockReorder).toHaveBeenCalledWith("trip-1", "day-1", "opt-1", {
      ol_ids: ["b", "c", "a"],
      time_periods: { a: "afternoon" },
    });
    expect(stops(result)).toEqual([
      { id: "b", sort: 0, period: "morning" },
      { id: "c", sort: 1, period: "afternoon" },
      { id: "a", sort: 2, period: "afternoon" },
    ]);
    // no refetch on success (initial fetch only)
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it("serialises rapid moves: the second request waits for the first and builds on its order", async () => {
    const { result } = await setup();
    let releaseFirst!: () => void;
    mockReorder.mockImplementationOnce(
      () => new Promise((resolve) => (releaseFirst = () => resolve([])))
    );

    let first!: Promise<boolean>;
    let second!: Promise<boolean>;
    act(() => {
      first = result.current.handleMoveOptionLocation("day-1", "opt-1", "b", {
        toPeriod: "morning",
        beforeOlId: "a",
      });
      second = result.current.handleMoveOptionLocation("day-1", "opt-1", "c", {
        toPeriod: "morning",
        beforeOlId: "b",
      });
    });

    await waitFor(() => expect(mockReorder).toHaveBeenCalledTimes(1));
    // Second move must not be in flight while the first is pending.
    await new Promise((r) => setTimeout(r, 20));
    expect(mockReorder).toHaveBeenCalledTimes(1);

    await act(async () => {
      releaseFirst();
      await first;
      await second;
    });

    expect(mockReorder).toHaveBeenCalledTimes(2);
    expect(mockReorder.mock.calls[0][3]).toEqual({ ol_ids: ["b", "a", "c"] });
    // Second move was computed from the first move's result, not the original tree.
    expect(mockReorder.mock.calls[1][3]).toEqual({
      ol_ids: ["c", "b", "a"],
      time_periods: { c: "morning" },
    });
  });

  it("omits time_periods when only the order changes", async () => {
    const { result } = await setup();
    await act(async () => {
      await result.current.handleMoveOptionLocation("day-1", "opt-1", "b", {
        toPeriod: "morning",
        beforeOlId: "a",
      });
    });
    expect(mockReorder).toHaveBeenCalledWith("trip-1", "day-1", "opt-1", {
      ol_ids: ["b", "a", "c"],
    });
  });

  it("makes no call for a no-op target", async () => {
    const { result } = await setup();
    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.handleMoveOptionLocation(
        "day-1",
        "opt-1",
        "a",
        {
          toPeriod: "morning",
          beforeOlId: "a",
        }
      );
    });
    expect(ok).toBe(false);
    expect(mockReorder).not.toHaveBeenCalled();
  });

  it("rolls back via refetch, surfaces the error, and exposes a working retry on failure", async () => {
    const { result } = await setup();
    mockReorder.mockRejectedValueOnce(new Error("boom"));

    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.handleMoveOptionLocation(
        "day-1",
        "opt-1",
        "a",
        {
          toPeriod: "afternoon",
          beforeOlId: "end",
        }
      );
    });

    expect(ok).toBe(false);
    expect(mockGet).toHaveBeenCalledTimes(2); // rollback refetch
    expect(stops(result)).toEqual([
      { id: "a", sort: 0, period: "morning" },
      { id: "b", sort: 1, period: "morning" },
      { id: "c", sort: 2, period: "afternoon" },
    ]);
    expect(mockNotifyError).toHaveBeenCalledTimes(1);
    expect(mockNotifyError).toHaveBeenCalledWith("Couldn't move the place", {
      retry: expect.any(Function),
    });

    mockReorder.mockResolvedValueOnce([]);
    await act(async () => {
      retryOfLastError()();
    });
    await waitFor(() => expect(mockReorder).toHaveBeenCalledTimes(2));
    expect(mockReorder).toHaveBeenLastCalledWith("trip-1", "day-1", "opt-1", {
      ol_ids: ["b", "c", "a"],
      time_periods: { a: "afternoon" },
    });
  });

  it("handleReorderOptionLocations delegates: one call, ol_ids only", async () => {
    const { result } = await setup();
    await act(async () => {
      await result.current.handleReorderOptionLocations("day-1", "opt-1", [
        "b",
        "a",
        "c",
      ]);
    });
    expect(mockReorder).toHaveBeenCalledTimes(1);
    expect(mockReorder).toHaveBeenCalledWith("trip-1", "day-1", "opt-1", {
      ol_ids: ["b", "a", "c"],
    });
  });
});

describe("action failures are toasts; retry only where repeating is safe (A4)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("does not toast when nothing failed", async () => {
    await setup();
    expect(mockNotifyError).not.toHaveBeenCalled();
  });

  it("selectOption failure: toast offers retry, which replays the same update", async () => {
    const { result } = await setup();
    mockUpdateDay.mockRejectedValueOnce(new Error("net"));
    act(() => result.current.selectOption("day-1", "opt-2"));
    await waitFor(() => expect(mockNotifyError).toHaveBeenCalled());

    mockUpdateDay.mockResolvedValueOnce({});
    act(() => retryOfLastError()());
    await waitFor(() => expect(mockUpdateDay).toHaveBeenCalledTimes(2));
    expect(mockUpdateDay).toHaveBeenLastCalledWith("trip-1", "day-1", {
      active_option_id: "opt-2",
    });
    expect(result.current.itinerary!.days[0].active_option_id).toBe("opt-2");
  });

  it("time-period failure: toast offers retry that replays the update", async () => {
    const { result } = await setup();
    mockUpdateOl.mockRejectedValueOnce(new Error("nope"));
    await act(async () => {
      await result.current.handleUpdateLocationTimePeriod(
        "day-1",
        "opt-1",
        "a",
        "evening"
      );
    });
    expect(mockNotifyError).toHaveBeenCalledWith(
      "Couldn't change the time of day",
      {
        retry: expect.any(Function),
      }
    );

    mockUpdateOl.mockResolvedValueOnce({});
    await act(async () => {
      retryOfLastError()();
    });
    await waitFor(() => expect(mockUpdateOl).toHaveBeenCalledTimes(2));
    expect(mockUpdateOl).toHaveBeenLastCalledWith(
      "trip-1",
      "day-1",
      "opt-1",
      "a",
      { time_period: "evening" }
    );
  });

  it("generate-days failure: toast offers retry that replays generate", async () => {
    const { result } = await setup();
    mockGenerate.mockRejectedValueOnce(new Error("later"));
    await act(async () => {
      await result.current.handleGenerateDays();
    });
    expect(mockNotifyError).toHaveBeenCalledWith("Couldn't create days", {
      retry: expect.any(Function),
    });
    mockGenerate.mockResolvedValueOnce({});
    await act(async () => {
      retryOfLastError()();
    });
    await waitFor(() => expect(mockGenerate).toHaveBeenCalledTimes(2));
  });

  it("generate-days 409 conflict: toast without retry", async () => {
    const { result } = await setup();
    mockGenerate.mockRejectedValueOnce(
      Object.assign(new Error("conflict"), { status: 409 })
    );
    await act(async () => {
      await result.current.handleGenerateDays();
    });
    expect(mockNotifyError).toHaveBeenCalledWith("This trip already has days");
    expect(mockNotifyError.mock.calls[0]).toHaveLength(1);
  });

  it("non-idempotent failures (add day) toast with NO retry", async () => {
    const { result } = await setup();
    const { api } = await import("@/lib/api");
    const spy = vi
      .spyOn(api.itinerary, "createDay")
      .mockRejectedValueOnce(new Error("x"));
    await act(async () => {
      await result.current.handleAddDay();
    });
    expect(mockNotifyError).toHaveBeenCalledWith("Couldn't add a day");
    expect(mockNotifyError.mock.calls[0]).toHaveLength(1);
    spy.mockRestore();
  });
});

describe("toast copy never shows server detail (A4)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("uses a fixed friendly message, not the ApiError detail", async () => {
    const { result } = await setup();
    mockUpdateDay.mockRejectedValueOnce(
      Object.assign(new Error('500: relation "day_options" does not exist'), {
        status: 500,
      })
    );
    act(() => result.current.selectOption("day-1", "opt-2"));
    await waitFor(() => expect(mockNotifyError).toHaveBeenCalled());
    expect(mockNotifyError.mock.calls[0][0]).toBe("Couldn't switch plan");
    expect(JSON.stringify(mockNotifyError.mock.calls)).not.toContain(
      "day_options"
    );
  });

  it("never uses location/stop/option wording", async () => {
    const { result } = await setup();
    mockReorder.mockRejectedValueOnce(new Error("x"));
    await act(async () => {
      await result.current.handleMoveOptionLocation("day-1", "opt-1", "a", {
        toPeriod: "afternoon",
        beforeOlId: "end",
      });
    });
    expect(mockNotifyError.mock.calls[0][0]).not.toMatch(
      /location|stop|option/i
    );
  });
});

describe("reorder retry goes through the order queue (A4)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("a retry waits for an in-flight order commit instead of overlapping it", async () => {
    const { result } = await setup();
    mockReorder.mockRejectedValueOnce(new Error("boom"));
    await act(async () => {
      await result.current.handleMoveOptionLocation("day-1", "opt-1", "a", {
        toPeriod: "afternoon",
        beforeOlId: "end",
      });
    });
    const retry = retryOfLastError();

    // A new move is in flight (its server call has not resolved yet)...
    let release!: () => void;
    mockReorder.mockImplementationOnce(
      () => new Promise((r) => (release = () => r([])))
    );
    let inFlight!: Promise<boolean>;
    act(() => {
      inFlight = result.current.handleMoveOptionLocation(
        "day-1",
        "opt-1",
        "b",
        { toPeriod: "afternoon", beforeOlId: "end" }
      );
    });
    await waitFor(() => expect(mockReorder).toHaveBeenCalledTimes(2));

    // ...so pressing "Try again" must not hit the server until it settles.
    mockReorder.mockResolvedValueOnce([]);
    act(() => retry());
    await new Promise((r) => setTimeout(r, 30));
    expect(mockReorder).toHaveBeenCalledTimes(2);

    await act(async () => {
      release();
      await inFlight;
    });
    await waitFor(() => expect(mockReorder).toHaveBeenCalledTimes(3));
  });
});

describe("handleScheduleLocationToDay failure (U2)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("reports a toast (no retry) and the follow-up refetch does not hide it", async () => {
    const location = {
      id: "loc-new",
      name: "New",
      city: null,
      address: null,
      google_link: null,
      category: null,
      note: null,
      working_hours: null,
      useful_link: null,
      requires_booking: "no",
      latitude: null,
      longitude: null,
      image_url: null,
      user_image_url: null,
      user_image_crop: null,
      attribution_name: null,
      attribution_uri: null,
    } as unknown as Location;
    const { result } = await setup([location]);
    mockAddOl.mockRejectedValueOnce(new Error("schedule failed"));

    await act(async () => {
      await result.current.handleScheduleLocationToDay("loc-new", "day-1");
    });

    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2));
    expect(mockNotifyError).toHaveBeenCalledWith(
      "Couldn't add the place to the day"
    );
    expect(mockNotifyError.mock.calls[0]).toHaveLength(1);
    expect(result.current.itineraryError).toBeNull();
  });
});
