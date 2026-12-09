/// <reference types="vitest/globals" />
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useItineraryState } from "./useItineraryState";
import type { ItineraryResponse, Location } from "@/lib/api";

const mockGet = vi.fn();
const mockGetRoute = vi.fn();
const mockTake = vi.fn();

vi.mock("@/lib/api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
  return {
    ...actual,
    api: {
      ...actual.api,
      itinerary: {
        ...actual.api.itinerary,
        get: (...a: unknown[]) => mockGet(...a),
        getRouteWithSegments: (...a: unknown[]) => mockGetRoute(...a),
      },
    },
  };
});

vi.mock("@/features/trip-view/trip-prefetch", () => ({
  takePrefetched: (...a: unknown[]) => mockTake(...a),
}));

function tree(name: string, withRoute = false): ItineraryResponse {
  return {
    days: [
      {
        id: name,
        date: null,
        sort_order: 0,
        active_option_id: null,
        options: [
          {
            id: "opt",
            option_index: 1,
            starting_city: null,
            ending_city: null,
            created_by: null,
            locations: [],
            routes: withRoute
              ? [
                  {
                    route_id: "r1",
                    option_location_ids: ["a", "b"],
                    segments: [],
                  },
                ]
              : [],
          },
        ],
      },
    ],
  } as unknown as ItineraryResponse;
}

const locations: Location[] = [];

describe("useItineraryState — prefetched initial load", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockTake.mockReturnValue(undefined);
  });
  afterEach(() => vi.clearAllMocks());

  it("uses the prefetched itinerary for the initial load without calling the API", async () => {
    mockTake.mockReturnValueOnce(Promise.resolve(tree("pre")));
    const { result } = renderHook(() =>
      useItineraryState({ tripId: "trip-1", enabled: true, locations })
    );
    await waitFor(() => expect(result.current.itinerary).not.toBeNull());
    expect(result.current.itinerary!.days[0].id).toBe("pre");
    expect(mockTake).toHaveBeenCalledWith("trip-1", "itinerary");
    expect(mockGet).not.toHaveBeenCalled();
  });

  it("later fetchItinerary calls hit the API and do not consume the prefetch", async () => {
    mockTake.mockReturnValueOnce(Promise.resolve(tree("pre")));
    mockGet.mockResolvedValue(tree("fresh"));
    const { result } = renderHook(() =>
      useItineraryState({ tripId: "trip-1", enabled: true, locations })
    );
    await waitFor(() => expect(result.current.itinerary).not.toBeNull());
    mockTake.mockClear();

    await act(async () => {
      await result.current.fetchItinerary();
    });
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(mockGet).toHaveBeenCalledWith("trip-1");
    expect(mockTake).not.toHaveBeenCalled();
    expect(result.current.itinerary!.days[0].id).toBe("fresh");
  });

  it("reports a prefetched failure like a normal one and refetches fresh afterwards", async () => {
    mockTake.mockReturnValueOnce(Promise.reject(new Error("boom")));
    mockGet.mockResolvedValue(tree("fresh"));
    const { result } = renderHook(() =>
      useItineraryState({ tripId: "trip-1", enabled: true, locations })
    );
    await waitFor(() => expect(result.current.itineraryError).toBe("boom"));
    expect(mockGet).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.fetchItinerary();
    });
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(result.current.itineraryError).toBeNull();
  });

  it("still auto-recalculates routes with missing segments from prefetched data", async () => {
    mockTake.mockReturnValueOnce(Promise.resolve(tree("pre", true)));
    mockGetRoute.mockResolvedValue({
      duration_seconds: 60,
      distance_meters: 100,
      route_status: "ok",
      segments: [
        {
          segment_order: 0,
          duration_seconds: 60,
          distance_meters: 100,
          encoded_polyline: "x",
        },
      ],
    });
    renderHook(() =>
      useItineraryState({ tripId: "trip-1", enabled: true, locations })
    );
    await waitFor(() =>
      expect(mockGetRoute).toHaveBeenCalledWith("trip-1", "pre", "opt", "r1")
    );
    expect(mockGet).not.toHaveBeenCalled();
  });
});
