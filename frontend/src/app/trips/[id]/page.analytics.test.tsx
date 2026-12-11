/// <reference types="vitest/globals" />
/**
 * Analytics emit sites in the trip detail page. TripView is replaced by a
 * probe that exposes the page's handlers.
 */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import TripDetailPage from "./page";

vi.mock("@/features/trip-view", () => ({
  TripView: function TripViewProbe(props: {
    onDateRangeSave?: (s: string, e: string) => void | Promise<void>;
    onPhotoUpload: (id: string, f: File, c: unknown) => Promise<void>;
    onMapDelete: (id: string) => Promise<void>;
    renderLocationDeleteTrigger: (l: {
      id: string;
      name: string;
    }) => React.ReactNode;
    itineraryMutations: {
      handleLocationBookingToggle: (id: string, s: string) => Promise<void>;
      handleSaveBookingDetails: (id: string, d: unknown) => Promise<void>;
    };
  }) {
    const swallow = (p: Promise<void> | void) =>
      Promise.resolve(p).catch(() => {});
    return (
      <div>
        <button
          onClick={() => props.onDateRangeSave?.("2026-06-10", "2026-06-20")}
        >
          dates
        </button>
        <button
          onClick={() =>
            swallow(props.onPhotoUpload("loc-1", new File(["x"], "a.png"), {}))
          }
        >
          photo
        </button>
        <button onClick={() => swallow(props.onMapDelete("loc-1"))}>
          map delete
        </button>
        {props.renderLocationDeleteTrigger({ id: "loc-1", name: "Eiffel" })}
        {["yes", "yes_done", "no"].map((s) => (
          <button
            key={s}
            onClick={() =>
              swallow(
                props.itineraryMutations.handleLocationBookingToggle("loc-1", s)
              )
            }
          >
            toggle {s}
          </button>
        ))}
        <button
          onClick={() =>
            swallow(
              props.itineraryMutations.handleSaveBookingDetails("loc-1", {})
            )
          }
        >
          save details
        </button>
      </div>
    );
  },
}));

vi.mock("@/features/trip-view/usePinHighlight", () => ({
  usePinHighlight: () => ({
    highlightedLocationId: null,
    handlePinClick: vi.fn(),
  }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  useParams: () => ({ id: "trip-1" }),
}));

const track = vi.fn();
// trip_opened (open-time measurement) and trip_progress have their own test files.
vi.mock("@/lib/analytics", () => ({
  track: (...a: unknown[]) => {
    if (a[0] !== "trip_opened" && a[0] !== "trip_progress") track(...a);
  },
}));

const m = {
  getTrip: vi.fn(),
  changeDates: vi.fn(),
  list: vi.fn(),
  getItinerary: vi.fn(),
  listMembers: vi.fn(),
  uploadPhoto: vi.fn(),
  del: vi.fn(),
  upsert: vi.fn(),
  bookingDelete: vi.fn(),
};

vi.mock("@/lib/api", () => ({
  api: {
    members: { listMembers: (...a: unknown[]) => m.listMembers(...a) },
    trips: {
      get: (...a: unknown[]) => m.getTrip(...a),
      changeDates: (...a: unknown[]) => m.changeDates(...a),
    },
    locations: {
      list: (...a: unknown[]) => m.list(...a),
      uploadPhoto: (...a: unknown[]) => m.uploadPhoto(...a),
      delete: (...a: unknown[]) => m.del(...a),
    },
    itinerary: { get: (...a: unknown[]) => m.getItinerary(...a) },
    bookings: {
      upsert: (...a: unknown[]) => m.upsert(...a),
      delete: (...a: unknown[]) => m.bookingDelete(...a),
    },
  },
  ApiError: class extends Error {},
}));

const trip = {
  id: "trip-1",
  name: "Paris",
  role: "owner",
  start_date: "2026-06-01",
  end_date: "2026-06-15",
};

async function renderPage() {
  render(<TripDetailPage />);
  await screen.findByRole("button", { name: "dates" });
}
const click = (name: string | RegExp) =>
  userEvent.click(screen.getByRole("button", { name }));

beforeEach(() => {
  vi.clearAllMocks();
  m.getTrip.mockResolvedValue(trip);
  m.list.mockResolvedValue([{ id: "loc-1", name: "Eiffel" }]);
  m.listMembers.mockResolvedValue([]);
  m.getItinerary.mockResolvedValue({ days: [] });
  m.changeDates.mockResolvedValue({ status: "applied", trip });
  m.uploadPhoto.mockResolvedValue({ id: "loc-1", name: "Eiffel" });
  m.del.mockResolvedValue(undefined);
  m.bookingDelete.mockResolvedValue(undefined);
  m.upsert.mockResolvedValue({ id: "b1", status: "confirmed" });
});

describe("trip page analytics", () => {
  it("tracks trip_dates_changed with the reconcile action after success", async () => {
    await renderPage();
    await click("dates");
    await waitFor(() =>
      expect(track).toHaveBeenCalledWith("trip_dates_changed", {
        action: "auto",
      })
    );
  });

  it("does not track trip_dates_changed when the API fails", async () => {
    m.changeDates.mockRejectedValue(new Error("boom"));
    await renderPage();
    await click("dates");
    await waitFor(() => expect(m.changeDates).toHaveBeenCalled());
    expect(track).not.toHaveBeenCalledWith(
      "trip_dates_changed",
      expect.anything()
    );
  });

  it("tracks location_photo_uploaded after success only", async () => {
    await renderPage();
    await click("photo");
    await waitFor(() =>
      expect(track).toHaveBeenCalledWith("location_photo_uploaded")
    );
    track.mockClear();
    m.uploadPhoto.mockRejectedValue(new Error("x"));
    await click("photo");
    await waitFor(() => expect(m.uploadPhoto).toHaveBeenCalledTimes(2));
    expect(track).not.toHaveBeenCalled();
  });

  it("tracks location_deleted from the map popup path, success only", async () => {
    await renderPage();
    await click("map delete");
    await waitFor(() => expect(track).toHaveBeenCalledWith("location_deleted"));
    track.mockClear();
    m.del.mockRejectedValue(new Error("x"));
    await click("map delete");
    await waitFor(() => expect(m.del).toHaveBeenCalledTimes(2));
    expect(track).not.toHaveBeenCalled();
  });

  it("tracks location_deleted from the card delete confirmation", async () => {
    await renderPage();
    await click("Delete location");
    await click(/^delete$/i);
    await waitFor(() => expect(track).toHaveBeenCalledWith("location_deleted"));
  });

  it("tracks booking_saved with the new status for pending and confirmed toggles", async () => {
    m.upsert.mockResolvedValueOnce({ id: "b", status: "pending" });
    await renderPage();
    await click("toggle yes");
    await waitFor(() =>
      expect(track).toHaveBeenCalledWith("booking_saved", { status: "pending" })
    );
    track.mockClear();
    await click("toggle yes_done");
    await waitFor(() =>
      expect(track).toHaveBeenCalledWith("booking_saved", {
        status: "confirmed",
      })
    );
  });

  it("tracks booking_saved from the details form", async () => {
    await renderPage();
    await click("save details");
    await waitFor(() =>
      expect(track).toHaveBeenCalledWith("booking_saved", {
        status: "confirmed",
      })
    );
  });

  it("tracks booking_cleared when the booking is removed", async () => {
    await renderPage();
    await click("toggle no");
    await waitFor(() =>
      expect(track).toHaveBeenCalledWith("booking_cleared", expect.anything())
    );
  });

  it("tracks no booking events when the API fails", async () => {
    m.upsert.mockRejectedValue(new Error("x"));
    m.bookingDelete.mockRejectedValue(new Error("x"));
    await renderPage();
    await click("toggle yes");
    await click("toggle no");
    await click("save details");
    await waitFor(() => expect(m.bookingDelete).toHaveBeenCalled());
    expect(track).not.toHaveBeenCalled();
  });
});
