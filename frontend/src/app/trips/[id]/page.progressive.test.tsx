/// <reference types="vitest/globals" />
/**
 * Progressive rendering of /trips/[id]: the shell (header + tab bar) shows as
 * soon as the trip resolves; the Places area has its own loading / error
 * state; members never gate anything. The real TripView is rendered.
 *
 * Contract for the Places placeholder: role="status", aria-busy="true" and the
 * accessible name "Loading places".
 */
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import TripDetailPage from "./page";

vi.mock("@/features/trip-view/PlacesSidebarMapTrigger", () => ({
  PlacesSidebarMapTrigger: () => null,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  useParams: () => ({ id: "trip-1" }),
}));

const timer = vi.hoisted(() => ({
  mark: vi.fn(),
  finish: vi.fn(),
  release: vi.fn(),
}));
vi.mock("@/lib/analytics/trip-open-timer", () => ({
  startTripOpen: () => timer,
  afterPaint: (cb: () => void) => cb(),
}));

const m = {
  getTrip: vi.fn(),
  list: vi.fn(),
  listMembers: vi.fn(),
  getItinerary: vi.fn(),
};
vi.mock("@/lib/api", () => ({
  api: {
    members: { listMembers: (...a: unknown[]) => m.listMembers(...a) },
    trips: { get: (...a: unknown[]) => m.getTrip(...a) },
    locations: { list: (...a: unknown[]) => m.list(...a) },
    itinerary: { get: (...a: unknown[]) => m.getItinerary(...a) },
  },
  ApiError: class ApiError extends Error {},
}));

const trip = {
  id: "trip-1",
  name: "Paris Summer",
  start_date: "2026-06-01",
  end_date: "2026-06-15",
  role: "owner",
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

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const placesSkeleton = () =>
  screen.queryByRole("status", { name: "Loading places" });

beforeEach(() => {
  vi.clearAllMocks();
  m.getTrip.mockResolvedValue(trip);
  m.list.mockResolvedValue([location]);
  m.listMembers.mockResolvedValue([]);
  m.getItinerary.mockResolvedValue({ days: [] });
});

describe("trip page progressive rendering", () => {
  it("shows the header and tab bar while locations are still pending", async () => {
    const locs = deferred<unknown[]>();
    m.list.mockReturnValue(locs.promise);
    render(<TripDetailPage />);

    expect(await screen.findByText("Paris Summer")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /places/i })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /itinerary/i })).toBeInTheDocument();
  });

  it("shows an accessible busy placeholder in the Places area until locations resolve", async () => {
    const locs = deferred<unknown[]>();
    m.list.mockReturnValue(locs.promise);
    render(<TripDetailPage />);
    await screen.findByText("Paris Summer");

    const skeleton = placesSkeleton();
    expect(skeleton).toBeInTheDocument();
    expect(skeleton).toHaveAttribute("aria-busy", "true");
    // No empty-state flash while we do not know the places yet.
    expect(screen.queryByText(/ready to build your/i)).not.toBeInTheDocument();

    locs.resolve([location]);
    expect(
      await screen.findByRole("heading", { name: "Eiffel Tower" })
    ).toBeInTheDocument();
    expect(placesSkeleton()).not.toBeInTheDocument();
  });

  it("shows the empty state (not the skeleton) once locations resolve empty", async () => {
    m.list.mockResolvedValue([]);
    render(<TripDetailPage />);
    expect(await screen.findByText(/ready to build your/i)).toBeInTheDocument();
    expect(placesSkeleton()).not.toBeInTheDocument();
  });

  it("does not wait for members before showing header and places", async () => {
    m.listMembers.mockReturnValue(new Promise(() => {}));
    render(<TripDetailPage />);
    expect(await screen.findByText("Paris Summer")).toBeInTheDocument();
    expect(
      await screen.findByRole("heading", { name: "Eiffel Tower" })
    ).toBeInTheDocument();
    expect(placesSkeleton()).not.toBeInTheDocument();
  });

  it("ignores a failing members request", async () => {
    m.listMembers.mockRejectedValue(new Error("members down"));
    render(<TripDetailPage />);
    expect(
      await screen.findByRole("heading", { name: "Eiffel Tower" })
    ).toBeInTheDocument();
    expect(screen.queryByText("members down")).not.toBeInTheDocument();
  });

  it("shows an error with retry inside the Places area when locations fail", async () => {
    m.list.mockRejectedValueOnce(new Error("locations down"));
    render(<TripDetailPage />);

    // Header stays; the error is local to the Places area.
    expect(await screen.findByText("Paris Summer")).toBeInTheDocument();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("locations down");
    expect(screen.getByRole("tab", { name: /places/i })).toBeInTheDocument();
    expect(placesSkeleton()).not.toBeInTheDocument();
    expect(screen.queryByText(/ready to build your/i)).not.toBeInTheDocument();

    await userEvent.click(
      within(alert).getByRole("button", { name: /try again/i })
    );

    expect(
      await screen.findByRole("heading", { name: "Eiffel Tower" })
    ).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    // Retry refetches ONLY locations, and always from the API.
    expect(m.list).toHaveBeenCalledTimes(2);
    expect(m.getTrip).toHaveBeenCalledTimes(1);
    expect(m.listMembers).toHaveBeenCalledTimes(1);
  });

  it("keeps the header while a locations retry is in flight", async () => {
    m.list.mockRejectedValueOnce(new Error("locations down"));
    render(<TripDetailPage />);
    const alert = await screen.findByRole("alert");

    const retry = deferred<unknown[]>();
    m.list.mockReturnValueOnce(retry.promise);
    await userEvent.click(
      within(alert).getByRole("button", { name: /try again/i })
    );

    await waitFor(() => expect(placesSkeleton()).toBeInTheDocument());
    expect(screen.getByText("Paris Summer")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    retry.resolve([location]);
    await screen.findByRole("heading", { name: "Eiffel Tower" });
  });

  it("shows the page-level error when the trip fails (non-404), even if locations are pending", async () => {
    m.getTrip.mockRejectedValue(new Error("trip down"));
    m.list.mockReturnValue(new Promise(() => {}));
    render(<TripDetailPage />);

    expect(await screen.findByText("trip down")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /all trips/i })).toBeVisible();
    expect(placesSkeleton()).not.toBeInTheDocument();
    expect(screen.queryByText("Paris Summer")).not.toBeInTheDocument();
  });

  it("shows 'Trip not found' for a 404 trip", async () => {
    m.getTrip.mockRejectedValue(
      Object.assign(new Error("nope"), { status: 404 })
    );
    m.list.mockReturnValue(new Promise(() => {}));
    render(<TripDetailPage />);
    expect(await screen.findByText("Trip not found")).toBeInTheDocument();
  });

  it("does not report an unhandled rejection when locations fail while the trip also fails", async () => {
    m.getTrip.mockRejectedValue(new Error("trip down"));
    m.list.mockRejectedValue(new Error("locations down"));
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    render(<TripDetailPage />);
    await screen.findByText("trip down");
    await new Promise((r) => setTimeout(r, 20));
    process.off("unhandledRejection", unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });
});

describe("trip page open timing with progressive rendering", () => {
  const marks = () => timer.mark.mock.calls.map((c) => c[0]);

  it("marks title_visible when the trip resolves and places_usable only after locations do", async () => {
    const locs = deferred<unknown[]>();
    m.list.mockReturnValue(locs.promise);
    render(<TripDetailPage />);
    await screen.findByText("Paris Summer");

    await waitFor(() => expect(marks()).toContain("title_visible"));
    expect(marks()).not.toContain("places_usable");
    expect(timer.finish).not.toHaveBeenCalled();

    locs.resolve([location]);
    await screen.findByRole("heading", { name: "Eiffel Tower" });
    await waitFor(() => expect(marks()).toContain("places_usable"));

    const order = (name: string) =>
      timer.mark.mock.invocationCallOrder[marks().indexOf(name)];
    expect(order("title_visible")).toBeLessThan(order("places_usable"));
    await waitFor(() => expect(timer.finish).toHaveBeenCalledTimes(1));
    // `finish` gets a lazy getter, evaluated by the timer at send time.
    const getter = timer.finish.mock.calls[0][0] as () => unknown;
    expect(getter()).toEqual(
      // trip_phase depends on today's date, so it is not pinned here.
      expect.objectContaining({
        trip_id: "trip-1",
        role: "owner",
        has_dates: true,
        place_count: 1,
        day_count: 0,
        planned_day_count: 0,
        route_count: 0,
      })
    );
  });

  it("never marks places_usable (or finishes) when locations fail", async () => {
    m.list.mockRejectedValue(new Error("locations down"));
    render(<TripDetailPage />);
    await screen.findByRole("alert");
    await waitFor(() => expect(marks()).toContain("title_visible"));
    expect(marks()).not.toContain("places_usable");
    expect(timer.finish).not.toHaveBeenCalled();
  });
});
