/// <reference types="vitest/globals" />
import {
  clearTripPrefetch,
  prefetchTrip,
  takePrefetched,
} from "./trip-prefetch";

const mockGetTrip = vi.fn();
const mockListLocations = vi.fn();
const mockListMembers = vi.fn();
const mockGetItinerary = vi.fn();

vi.mock("@/lib/api", () => ({
  api: {
    trips: { get: (...a: unknown[]) => mockGetTrip(...a) },
    locations: { list: (...a: unknown[]) => mockListLocations(...a) },
    members: { listMembers: (...a: unknown[]) => mockListMembers(...a) },
    itinerary: { get: (...a: unknown[]) => mockGetItinerary(...a) },
  },
}));

describe("trip-prefetch", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    clearTripPrefetch();
    mockGetTrip.mockResolvedValue({ id: "t1" });
    mockListLocations.mockResolvedValue([]);
    mockListMembers.mockResolvedValue([]);
    mockGetItinerary.mockResolvedValue({ days: [] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("starts the four trip requests with the trip id", () => {
    prefetchTrip("t1");
    expect(mockGetTrip).toHaveBeenCalledWith("t1");
    expect(mockListLocations).toHaveBeenCalledWith("t1");
    expect(mockListMembers).toHaveBeenCalledWith("t1");
    expect(mockGetItinerary).toHaveBeenCalledWith("t1");
  });

  it("returns each resource once, then undefined", async () => {
    prefetchTrip("t1");
    const first = takePrefetched("t1", "trip");
    await expect(first).resolves.toEqual({ id: "t1" });
    expect(takePrefetched("t1", "trip")).toBeUndefined();
    await expect(takePrefetched("t1", "itinerary")).resolves.toEqual({
      days: [],
    });
  });

  it("returns undefined for another trip or when nothing was prefetched", () => {
    expect(takePrefetched("t1", "trip")).toBeUndefined();
    prefetchTrip("t1");
    expect(takePrefetched("t2", "trip")).toBeUndefined();
  });

  it("ignores entries older than 10 seconds", () => {
    prefetchTrip("t1");
    vi.advanceTimersByTime(10_001);
    expect(takePrefetched("t1", "trip")).toBeUndefined();
    expect(takePrefetched("t1", "itinerary")).toBeUndefined();
  });

  it("replaces an existing entry on every prefetch with fresh requests", async () => {
    mockGetTrip.mockResolvedValueOnce({ id: "old" });
    prefetchTrip("t1");
    vi.advanceTimersByTime(5_000);
    mockGetTrip.mockResolvedValueOnce({ id: "new" });
    prefetchTrip("t1");
    expect(mockGetTrip).toHaveBeenCalledTimes(2);
    expect(mockGetItinerary).toHaveBeenCalledTimes(2);
    await expect(takePrefetched("t1", "trip")).resolves.toEqual({ id: "new" });
  });

  it("surfaces a rejection to the consumer as the same error", async () => {
    const err = Object.assign(new Error("nope"), { status: 404 });
    mockGetTrip.mockRejectedValue(err);
    prefetchTrip("t1");
    await expect(takePrefetched("t1", "trip")).rejects.toBe(err);
  });

  it("does not raise an unhandled rejection when nothing consumes it", async () => {
    vi.useRealTimers();
    const onUnhandled = vi.fn();
    process.on("unhandledRejection", onUnhandled);
    mockGetTrip.mockRejectedValue(new Error("boom"));
    mockGetItinerary.mockRejectedValue(new Error("boom"));
    prefetchTrip("t1");
    await new Promise((r) => setTimeout(r, 20));
    process.off("unhandledRejection", onUnhandled);
    expect(onUnhandled).not.toHaveBeenCalled();
  });

  it("treats a synchronous throw as a rejected promise", async () => {
    mockGetTrip.mockImplementation(() => {
      throw new Error("sync");
    });
    prefetchTrip("t1");
    await expect(takePrefetched("t1", "trip")).rejects.toThrow("sync");
  });

  it("clearTripPrefetch drops everything", () => {
    prefetchTrip("t1");
    clearTripPrefetch();
    expect(takePrefetched("t1", "trip")).toBeUndefined();
  });
});
