/// <reference types="vitest/globals" />
import { act, renderHook, waitFor } from "@testing-library/react";
import { useItineraryState } from "./useItineraryState";
import type { ItineraryResponse, Location } from "@/lib/api";

const it_ = {
  get: vi.fn(),
  updateDay: vi.fn(),
  createDay: vi.fn(),
  generateDays: vi.fn(),
  createOption: vi.fn(),
  updateOption: vi.fn(),
  deleteOption: vi.fn(),
  batchAddLocationsToOption: vi.fn(),
  addLocationToOption: vi.fn(),
  reorderOptionLocations: vi.fn(),
};

vi.mock("@/lib/api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
  return {
    ...actual,
    api: {
      ...actual.api,
      itinerary: {
        ...actual.api.itinerary,
        get: (...a: unknown[]) => it_.get(...a),
        updateDay: (...a: unknown[]) => it_.updateDay(...a),
        createDay: (...a: unknown[]) => it_.createDay(...a),
        generateDays: (...a: unknown[]) => it_.generateDays(...a),
        createOption: (...a: unknown[]) => it_.createOption(...a),
        updateOption: (...a: unknown[]) => it_.updateOption(...a),
        deleteOption: (...a: unknown[]) => it_.deleteOption(...a),
        batchAddLocationsToOption: (...a: unknown[]) =>
          it_.batchAddLocationsToOption(...a),
        addLocationToOption: (...a: unknown[]) => it_.addLocationToOption(...a),
        reorderOptionLocations: (...a: unknown[]) =>
          it_.reorderOptionLocations(...a),
      },
    },
  };
});

const mockNotifyError = vi.fn();
vi.mock("@/lib/feedback", () => ({
  notify: {
    error: (...a: unknown[]) => mockNotifyError(...a),
    success: vi.fn(),
  },
}));

const track = vi.fn();
vi.mock("@/lib/analytics", () => ({ track: (...a: unknown[]) => track(...a) }));

function ol(id: string, order: number) {
  return {
    id,
    location_id: `loc-${id}`,
    sort_order: order,
    time_period: "morning",
    location: { id: `loc-${id}`, name: "Secret Name" },
  };
}

function tree(): ItineraryResponse {
  return {
    days: [
      {
        id: "day-1",
        date: "2026-09-01",
        sort_order: 0,
        active_option_id: "opt-main",
        options: [
          {
            id: "opt-main",
            option_index: 1,
            starting_city: null,
            ending_city: null,
            created_by: null,
            locations: [ol("a", 0), ol("b", 1)],
            routes: [],
          },
          {
            id: "opt-alt",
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
  } as unknown as ItineraryResponse;
}

const locs = [{ id: "loc-x", name: "X" }] as unknown as Location[];

async function setup() {
  const hook = renderHook(() =>
    useItineraryState({ tripId: "t1", enabled: true, locations: locs })
  );
  await waitFor(() => expect(hook.result.current.itinerary).not.toBeNull());
  return hook;
}

beforeEach(() => {
  vi.clearAllMocks();
  it_.get.mockResolvedValue(tree());
  it_.updateDay.mockResolvedValue({});
  it_.createDay.mockResolvedValue({});
  it_.generateDays.mockResolvedValue([{}, {}, {}]);
  it_.createOption.mockResolvedValue({
    id: "opt-new",
    option_index: 3,
    created_by: null,
  });
  it_.updateOption.mockResolvedValue({
    id: "opt-new",
    option_index: 3,
    created_by: "Private Label",
  });
  it_.deleteOption.mockResolvedValue(undefined);
  it_.batchAddLocationsToOption.mockResolvedValue([]);
  it_.addLocationToOption.mockResolvedValue({});
  it_.reorderOptionLocations.mockResolvedValue({});
});

describe("useItineraryState analytics", () => {
  it("tracks itinerary_option_selected with the option_index after the API resolves", async () => {
    const { result } = await setup();
    act(() => result.current.selectOption("day-1", "opt-alt"));
    await waitFor(() =>
      expect(track).toHaveBeenCalledWith("itinerary_option_selected", {
        option_index: 2,
      })
    );
  });

  it("does not track option selection when the API fails", async () => {
    it_.updateDay.mockRejectedValue(new Error("x"));
    const { result } = await setup();
    act(() => result.current.selectOption("day-1", "opt-alt"));
    await waitFor(() => expect(it_.updateDay).toHaveBeenCalled());
    await waitFor(() => expect(mockNotifyError).toHaveBeenCalled());
    expect(track).not.toHaveBeenCalled();
  });

  it("tracks itinerary_day_added", async () => {
    const { result } = await setup();
    await act(() => result.current.handleAddDay());
    expect(track).toHaveBeenCalledWith("itinerary_day_added");
  });

  it("tracks itinerary_days_generated with the generated count", async () => {
    const { result } = await setup();
    await act(() => result.current.handleGenerateDays());
    expect(track).toHaveBeenCalledWith("itinerary_days_generated", {
      count: 3,
    });
  });

  it("does not track day add/generate failures", async () => {
    it_.createDay.mockRejectedValue(new Error("x"));
    it_.generateDays.mockRejectedValue(new Error("x"));
    const { result } = await setup();
    await act(() => result.current.handleAddDay());
    await act(() => result.current.handleGenerateDays());
    expect(track).not.toHaveBeenCalled();
  });

  it("tracks itinerary_option_created", async () => {
    const { result } = await setup();
    await act(async () => {
      await result.current.handleCreateAlternative("day-1", "Private Label");
    });
    expect(track).toHaveBeenCalledWith("itinerary_option_created", {
      option_index: 3,
    });
    expect(JSON.stringify(track.mock.calls)).not.toContain("Private Label");
  });

  it("tracks itinerary_option_deleted with the deleted option_index, success only", async () => {
    const { result } = await setup();
    await act(() => result.current.handleDeleteOption("day-1", "opt-alt"));
    expect(track).toHaveBeenCalledWith("itinerary_option_deleted", {
      option_index: 2,
    });
    track.mockClear();
    it_.deleteOption.mockRejectedValue(new Error("x"));
    await act(() => result.current.handleDeleteOption("day-1", "opt-alt"));
    expect(track).not.toHaveBeenCalled();
  });

  it("tracks itinerary_locations_added with the count, success only", async () => {
    const { result } = await setup();
    await act(() =>
      result.current.handleAddLocationsToOption("day-1", "opt-main", [
        "l1",
        "l2",
      ])
    );
    expect(track).toHaveBeenCalledWith("itinerary_locations_added", {
      count: 2,
    });
    track.mockClear();
    it_.batchAddLocationsToOption.mockRejectedValue(new Error("x"));
    await act(async () => {
      await result.current
        .handleAddLocationsToOption("day-1", "opt-main", ["l1"])
        .catch(() => {});
    });
    expect(track).not.toHaveBeenCalled();
  });

  it("tracks itinerary_locations_scheduled, success only", async () => {
    const { result } = await setup();
    await act(() =>
      result.current.handleScheduleLocationToDay("loc-x", "day-1")
    );
    expect(track).toHaveBeenCalledWith("itinerary_locations_scheduled", {
      count: 1,
    });
    track.mockClear();
    it_.addLocationToOption.mockRejectedValue(new Error("x"));
    await act(() =>
      result.current.handleScheduleLocationToDay("loc-x", "day-1")
    );
    expect(track).not.toHaveBeenCalled();
  });

  it("tracks itinerary_locations_reordered once per successful commit", async () => {
    const { result } = await setup();
    await act(() =>
      result.current.handleReorderOptionLocations("day-1", "opt-main", [
        "b",
        "a",
      ])
    );
    expect(track).toHaveBeenCalledTimes(1);
    expect(track).toHaveBeenCalledWith("itinerary_locations_reordered", {
      count: 2,
    });
    track.mockClear();
    it_.reorderOptionLocations.mockRejectedValue(new Error("x"));
    await act(() =>
      result.current.handleReorderOptionLocations("day-1", "opt-main", [
        "a",
        "b",
      ])
    );
    expect(track).not.toHaveBeenCalled();
  });
});
