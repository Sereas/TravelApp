/// <reference types="vitest/globals" />
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import TripDetailPage from "./page";

vi.mock("@/features/trip-view/PlacesSidebarMapTrigger", () => ({
  PlacesSidebarMapTrigger: () => null,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  useParams: () => ({ id: "trip-1" }),
}));

const mockGetTrip = vi.fn();
const mockListLocations = vi.fn();
const mockListMembers = vi.fn();
const mockGetItinerary = vi.fn();
const mockTake = vi.fn();

vi.mock("@/features/trip-view/trip-prefetch", () => ({
  takePrefetched: (...a: unknown[]) => mockTake(...a),
}));

vi.mock("@/lib/api", () => ({
  api: {
    members: { listMembers: (...a: unknown[]) => mockListMembers(...a) },
    trips: { get: (...a: unknown[]) => mockGetTrip(...a) },
    locations: { list: (...a: unknown[]) => mockListLocations(...a) },
    itinerary: { get: (...a: unknown[]) => mockGetItinerary(...a) },
  },
  ApiError: class ApiError extends Error {},
}));

const trip = {
  id: "trip-1",
  name: "Paris Summer",
  start_date: "2026-06-01",
  end_date: "2026-06-15",
};
const location = {
  id: "loc-1",
  name: "Eiffel Tower",
  address: null,
  google_link: null,
  note: null,
  city: "Paris",
  working_hours: null,
  requires_booking: null,
  category: "Viewpoint",
  google_place_id: null,
  latitude: null,
  longitude: null,
  image_url: null,
  user_image_url: null,
  attribution_name: null,
  attribution_uri: null,
};

/** takePrefetched mock: serve the given promises once per key. */
function prefetched(map: Record<string, Promise<unknown>>) {
  const left = { ...map };
  mockTake.mockImplementation((_id: string, key: string) => {
    const p = left[key];
    delete left[key];
    return p;
  });
}

describe("TripDetailPage — prefetched initial load", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockTake.mockReturnValue(undefined);
    mockGetItinerary.mockResolvedValue({ days: [] });
    mockListMembers.mockResolvedValue([]);
  });

  it("renders from prefetched promises without calling the API again", async () => {
    prefetched({
      trip: Promise.resolve(trip),
      locations: Promise.resolve([location]),
      members: Promise.resolve([]),
      itinerary: Promise.resolve({ days: [] }),
    });
    render(<TripDetailPage />);
    expect(await screen.findByText("Paris Summer")).toBeInTheDocument();
    expect(screen.getAllByText("Eiffel Tower").length).toBeGreaterThan(0);
    expect(mockGetTrip).not.toHaveBeenCalled();
    expect(mockListLocations).not.toHaveBeenCalled();
    expect(mockListMembers).not.toHaveBeenCalled();
    expect(mockGetItinerary).not.toHaveBeenCalled();
  });

  it("ignores a failed prefetched members request", async () => {
    prefetched({
      trip: Promise.resolve(trip),
      locations: Promise.resolve([location]),
      members: Promise.reject(new Error("members down")),
    });
    render(<TripDetailPage />);
    expect(await screen.findByText("Paris Summer")).toBeInTheDocument();
  });

  it("shows 'Trip not found' for a prefetched 404, and Retry hits the API fresh", async () => {
    const left: Record<string, Promise<unknown>> = {
      trip: Promise.reject(Object.assign(new Error("nope"), { status: 404 })),
      locations: Promise.resolve([location]),
      members: Promise.resolve([]),
    };
    // Always hands out a promise, so a retry that consulted the prefetch
    // would never reach the API mocks below.
    mockTake.mockImplementation((_id: string, key: string) => {
      const p = left[key] ?? Promise.resolve(undefined);
      delete left[key];
      return p;
    });
    render(<TripDetailPage />);
    expect(await screen.findByText("Trip not found")).toBeInTheDocument();
    expect(mockGetTrip).not.toHaveBeenCalled();

    mockTake.mockClear();
    mockGetTrip.mockResolvedValue(trip);
    mockListLocations.mockResolvedValue([location]);
    await userEvent.click(screen.getByRole("button", { name: /try again/i }));
    await waitFor(() =>
      expect(screen.getByText("Paris Summer")).toBeInTheDocument()
    );
    expect(mockTake).not.toHaveBeenCalledWith("trip-1", "trip");
    expect(mockTake).not.toHaveBeenCalledWith("trip-1", "locations");
    expect(mockTake).not.toHaveBeenCalledWith("trip-1", "members");
    expect(mockGetTrip).toHaveBeenCalledTimes(1);
    expect(mockListLocations).toHaveBeenCalledTimes(1);
    expect(mockListMembers).toHaveBeenCalledTimes(1);
  });

  it("falls back to the API when nothing was prefetched", async () => {
    mockGetTrip.mockResolvedValue(trip);
    mockListLocations.mockResolvedValue([location]);
    render(<TripDetailPage />);
    expect(await screen.findByText("Paris Summer")).toBeInTheDocument();
    expect(mockGetTrip).toHaveBeenCalledWith("trip-1");
    expect(mockListLocations).toHaveBeenCalledWith("trip-1");
    expect(mockListMembers).toHaveBeenCalledWith("trip-1");
  });
});
