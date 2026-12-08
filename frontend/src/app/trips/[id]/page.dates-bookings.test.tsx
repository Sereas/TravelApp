/// <reference types="vitest/globals" />
/**
 * Page-level tests for the "one authoritative write per user action" flows
 * (audit A1 booking delete, A2 trip dates) and visible failures (U2).
 *
 * TripView is replaced by a probe so these tests exercise only the page's
 * handlers and the real DateChangeDialog + useItineraryState, independent of
 * the (separately evolving) itinerary components.
 */
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import TripDetailPage from "./page";

const { MockApiError } = vi.hoisted(() => {
  class MockApiError extends Error {
    constructor(
      message: string,
      public status: number,
      public detail?: unknown
    ) {
      super(message);
      this.name = "ApiError";
    }
    get code(): string | undefined {
      const d = this.detail as { code?: string } | undefined;
      return d && typeof d === "object" ? d.code : undefined;
    }
  }
  return { MockApiError };
});

vi.mock("@/features/trip-view", () => ({
  TripView: function TripViewProbe(props: {
    trip: { name: string; start_date: string | null; end_date: string | null };
    itineraryState: {
      itinerary: {
        days: Array<{
          options: Array<{
            locations: Array<{
              location: {
                requires_booking: string | null;
                booking?: { status: string | null } | null;
              };
            }>;
          }>;
        }>;
      } | null;
    };
    itineraryMutations: {
      handleLocationBookingToggle?: (id: string, s: string) => Promise<void>;
    };
    onDateRangeSave?: (s: string, e: string) => void | Promise<void>;
    onInlineNameSave?: (n: string) => void | Promise<void>;
  }) {
    const [result, setResult] = useState("idle");
    const loc =
      props.itineraryState.itinerary?.days[0]?.options[0]?.locations[0]
        ?.location;
    return (
      <div>
        <span data-testid="name">{props.trip.name}</span>
        <span data-testid="dates">
          {props.trip.start_date}|{props.trip.end_date}
        </span>
        <span data-testid="req">{loc?.requires_booking ?? "none"}</span>
        <span data-testid="booking">{loc?.booking?.status ?? "none"}</span>
        <span data-testid="toggle-result">{result}</span>
        <button
          onClick={() => props.onDateRangeSave?.("2026-06-10", "2026-06-20")}
        >
          change dates
        </button>
        <button onClick={() => props.onInlineNameSave?.("Renamed")}>
          rename
        </button>
        <button
          onClick={() =>
            props.itineraryMutations
              .handleLocationBookingToggle?.("loc-1", "no")
              .then(
                () => setResult("resolved"),
                (e: Error) => setResult(`rejected:${e.message}`)
              )
          }
        >
          booking to no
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

const mockGetTrip = vi.fn();
const mockUpdateTrip = vi.fn();
const mockChangeDates = vi.fn();
const mockListLocations = vi.fn();
const mockGetItinerary = vi.fn();
const mockReconcileDays = vi.fn();
const mockBookingDelete = vi.fn();
const mockListMembers = vi.fn();

vi.mock("@/lib/api", () => ({
  api: {
    members: { listMembers: (...a: unknown[]) => mockListMembers(...a) },
    trips: {
      get: (...a: unknown[]) => mockGetTrip(...a),
      update: (...a: unknown[]) => mockUpdateTrip(...a),
      changeDates: (...a: unknown[]) => mockChangeDates(...a),
    },
    locations: { list: (...a: unknown[]) => mockListLocations(...a) },
    itinerary: {
      get: (...a: unknown[]) => mockGetItinerary(...a),
      reconcileDays: (...a: unknown[]) => mockReconcileDays(...a),
    },
    bookings: { delete: (...a: unknown[]) => mockBookingDelete(...a) },
  },
  ApiError: MockApiError,
}));

const OLD = { start_date: "2026-06-01", end_date: "2026-06-15" };
const NEW = { start_date: "2026-06-10", end_date: "2026-06-20" };
const sampleTrip = {
  id: "trip-1",
  name: "Paris Summer",
  role: "owner",
  ...OLD,
};

const bookingSummary = {
  id: "b1",
  status: "confirmed",
  booking_time: null,
  party_size: 2,
  confirmation_code: "XYZ",
  booked_by_name: "Alice",
  booking_date_start: null,
  booking_date_end: null,
  price_amount: null,
  price_currency: null,
};

const locations = [
  {
    id: "loc-1",
    name: "Eiffel Tower",
    requires_booking: "yes_done",
    city: "Paris",
  },
];

function summary(over: Record<string, unknown> = {}) {
  return {
    id: "loc-1",
    name: "Eiffel Tower",
    city: "Paris",
    requires_booking: "yes_done",
    booking: bookingSummary,
    ...over,
  };
}

function day(id: string, date: string, withStops: boolean) {
  return {
    id,
    date,
    sort_order: 0,
    active_option_id: `${id}-o`,
    options: [
      {
        id: `${id}-o`,
        option_index: 1,
        starting_city: null,
        routes: [],
        locations: withStops
          ? [
              {
                id: `${id}-ol`,
                location_id: "loc-1",
                sort_order: 0,
                time_period: "morning",
                location: summary(),
              },
            ]
          : [],
      },
    ],
  };
}

// d-full (Jun 2, 1 stop) and d-empty (Jun 3) are before the new range.
const itinerary = {
  days: [
    day("d-full", "2026-06-02", true),
    day("d-empty", "2026-06-03", false),
  ],
};

function required(ids: string[]) {
  return new MockApiError("conflict", 409, {
    code: "RECONCILE_REQUIRED",
    non_empty_day_ids: ids,
  });
}
const conflict = (code: string) => new MockApiError("conflict", 409, { code });

async function renderPage() {
  render(<TripDetailPage />);
  await screen.findByTestId("name");
  await waitFor(() => expect(mockGetItinerary).toHaveBeenCalled());
  await waitFor(() =>
    expect(screen.getByTestId("req")).toHaveTextContent("yes_done")
  );
}

const clickChangeDates = () =>
  userEvent.click(screen.getByRole("button", { name: "change dates" }));

describe("TripDetailPage — trip dates (A2)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetTrip.mockResolvedValue(sampleTrip);
    mockListLocations.mockResolvedValue(locations);
    mockListMembers.mockResolvedValue([]);
    mockGetItinerary.mockResolvedValue(itinerary);
  });

  it("makes exactly one changeDates call with expected + new dates", async () => {
    mockChangeDates.mockResolvedValue({
      status: "applied",
      trip: { ...sampleTrip, ...NEW },
    });
    await renderPage();
    const itineraryCalls = mockGetItinerary.mock.calls.length;

    await clickChangeDates();

    await waitFor(() =>
      expect(screen.getByTestId("dates")).toHaveTextContent(
        "2026-06-10|2026-06-20"
      )
    );
    expect(mockChangeDates).toHaveBeenCalledTimes(1);
    expect(mockChangeDates).toHaveBeenCalledWith("trip-1", {
      expected_start_date: "2026-06-01",
      expected_end_date: "2026-06-15",
      start_date: "2026-06-10",
      end_date: "2026-06-20",
      reconcile: "auto",
      generate_missing_days: false,
    });
    expect(mockReconcileDays).not.toHaveBeenCalled();
    expect(mockUpdateTrip).not.toHaveBeenCalled();
    // Itinerary refetched after success
    await waitFor(() =>
      expect(mockGetItinerary.mock.calls.length).toBeGreaterThan(itineraryCalls)
    );
  });

  it("treats status 'unchanged' as success", async () => {
    mockChangeDates.mockResolvedValue({
      status: "unchanged",
      trip: { ...sampleTrip, ...NEW },
    });
    await renderPage();
    await clickChangeDates();
    await waitFor(() =>
      expect(screen.getByTestId("dates")).toHaveTextContent(
        "2026-06-10|2026-06-20"
      )
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("opens the dialog for the days the server lists on RECONCILE_REQUIRED", async () => {
    mockChangeDates.mockRejectedValueOnce(required(["d-full"]));
    await renderPage();
    await clickChangeDates();

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/Tue, Jun 2/)).toBeInTheDocument();
    expect(within(dialog).getByText("1 stop")).toBeInTheDocument();
    // The empty day the server did not list is not shown
    expect(within(dialog).queryByText(/Wed, Jun 3/)).not.toBeInTheDocument();
    expect(mockChangeDates).toHaveBeenCalledTimes(1);
    // Header is optimistic while the user decides
    expect(screen.getByTestId("dates")).toHaveTextContent(
      "2026-06-10|2026-06-20"
    );
    expect(mockReconcileDays).not.toHaveBeenCalled();
    expect(mockUpdateTrip).not.toHaveBeenCalled();
  });

  it("per-day confirm sends delete/keep ids in one call and ends with new dates", async () => {
    mockChangeDates
      .mockRejectedValueOnce(required(["d-full"]))
      .mockResolvedValueOnce({
        status: "applied",
        trip: { ...sampleTrip, ...NEW },
      });
    await renderPage();
    await clickChangeDates();
    const dialog = await screen.findByRole("dialog");

    await userEvent.click(
      within(dialog).getByRole("button", { name: "Delete" })
    );
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Confirm" })
    );

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    );
    expect(mockChangeDates).toHaveBeenCalledTimes(2);
    expect(mockChangeDates).toHaveBeenLastCalledWith("trip-1", {
      expected_start_date: "2026-06-01",
      expected_end_date: "2026-06-15",
      start_date: "2026-06-10",
      end_date: "2026-06-20",
      reconcile: "per_day",
      delete_day_ids: ["d-full"],
      keep_day_ids: [],
      generate_missing_days: false,
    });
    expect(screen.getByTestId("dates")).toHaveTextContent(
      "2026-06-10|2026-06-20"
    );
    expect(mockReconcileDays).not.toHaveBeenCalled();
    expect(mockUpdateTrip).not.toHaveBeenCalled();
  });

  it("shift confirm sends reconcile 'shift' with the offset", async () => {
    mockChangeDates
      .mockRejectedValueOnce(required(["d-full"]))
      .mockResolvedValueOnce({
        status: "applied",
        trip: { ...sampleTrip, ...NEW },
      });
    await renderPage();
    await clickChangeDates();
    const dialog = await screen.findByRole("dialog");

    await userEvent.click(
      within(dialog).getByRole("button", {
        name: /shift all days by \+9 days/i,
      })
    );

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    );
    expect(mockChangeDates).toHaveBeenLastCalledWith(
      "trip-1",
      expect.objectContaining({ reconcile: "shift", offset_days: 9 })
    );
  });

  it("fail-then-retry ends with the NEW dates (rejected-promise regression)", async () => {
    mockChangeDates
      .mockRejectedValueOnce(required(["d-full"]))
      .mockRejectedValueOnce(new MockApiError("Database busy", 500))
      .mockResolvedValueOnce({
        status: "applied",
        trip: { ...sampleTrip, ...NEW },
      });
    await renderPage();
    await clickChangeDates();
    const dialog = await screen.findByRole("dialog");

    await userEvent.click(
      within(dialog).getByRole("button", { name: "Confirm" })
    );
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Database busy"
    );
    // Dialog stays open, header still shows what the user asked for
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    await userEvent.click(
      within(dialog).getByRole("button", { name: "Confirm" })
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    );
    expect(screen.getByTestId("dates")).toHaveTextContent(
      "2026-06-10|2026-06-20"
    );
    expect(mockChangeDates).toHaveBeenCalledTimes(3);
  });

  it("cancel reverts the optimistic header dates without further writes", async () => {
    mockChangeDates.mockRejectedValueOnce(required(["d-full"]));
    await renderPage();
    await clickChangeDates();
    const dialog = await screen.findByRole("dialog");

    await userEvent.click(
      within(dialog).getByRole("button", { name: "Cancel" })
    );

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    );
    expect(screen.getByTestId("dates")).toHaveTextContent(
      "2026-06-01|2026-06-15"
    );
    expect(mockChangeDates).toHaveBeenCalledTimes(1);
  });

  it("refetches the itinerary first when a listed day is unknown locally", async () => {
    const fresh = {
      days: [...itinerary.days, day("d-new", "2026-06-04", true)],
    };
    mockGetItinerary.mockResolvedValueOnce(itinerary).mockResolvedValue(fresh);
    mockChangeDates.mockRejectedValueOnce(required(["d-new"]));
    await renderPage();
    await clickChangeDates();

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/Thu, Jun 4/)).toBeInTheDocument();
    expect(mockGetItinerary.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("TRIP_DATES_CONFLICT refetches trip + itinerary and shows a message", async () => {
    mockChangeDates.mockRejectedValueOnce(conflict("TRIP_DATES_CONFLICT"));
    await renderPage();
    const itineraryCalls = mockGetItinerary.mock.calls.length;
    mockGetTrip.mockResolvedValue({
      ...sampleTrip,
      start_date: "2026-07-01",
      end_date: "2026-07-05",
    });

    await clickChangeDates();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /changed elsewhere.*try again/i
    );
    await waitFor(() =>
      expect(screen.getByTestId("dates")).toHaveTextContent(
        "2026-07-01|2026-07-05"
      )
    );
    expect(mockGetTrip).toHaveBeenCalledTimes(2);
    expect(mockGetItinerary.mock.calls.length).toBeGreaterThan(itineraryCalls);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("RECONCILE_STALE from the dialog closes it, refetches and shows a message", async () => {
    mockChangeDates
      .mockRejectedValueOnce(required(["d-full"]))
      .mockRejectedValueOnce(conflict("RECONCILE_STALE"));
    await renderPage();
    await clickChangeDates();
    const dialog = await screen.findByRole("dialog");
    mockGetTrip.mockResolvedValue(sampleTrip);

    await userEvent.click(
      within(dialog).getByRole("button", { name: "Confirm" })
    );

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(/try again/i);
    await waitFor(() =>
      expect(screen.getByTestId("dates")).toHaveTextContent(
        "2026-06-01|2026-06-15"
      )
    );
  });

  it("a failed first attempt reverts the header and explains why", async () => {
    mockChangeDates.mockRejectedValueOnce(new MockApiError("Server down", 500));
    await renderPage();
    await clickChangeDates();

    expect(await screen.findByRole("alert")).toHaveTextContent("Server down");
    expect(screen.getByTestId("dates")).toHaveTextContent(
      "2026-06-01|2026-06-15"
    );
    expect(screen.getByTestId("name")).toBeInTheDocument(); // view not wiped
  });

  it("the date failure message can be dismissed", async () => {
    mockChangeDates.mockRejectedValueOnce(new MockApiError("Server down", 500));
    await renderPage();
    await clickChangeDates();
    const alert = await screen.findByRole("alert");
    await userEvent.click(
      within(alert).getByRole("button", { name: /dismiss/i })
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("TripDetailPage — visible failures (U2)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetTrip.mockResolvedValue(sampleTrip);
    mockListLocations.mockResolvedValue(locations);
    mockListMembers.mockResolvedValue([]);
    mockGetItinerary.mockResolvedValue(itinerary);
  });

  it("a failed trip rename rolls back and shows a message", async () => {
    mockUpdateTrip.mockRejectedValueOnce(new MockApiError("Name taken", 409));
    await renderPage();
    await userEvent.click(screen.getByRole("button", { name: "rename" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Name taken");
    expect(screen.getByTestId("name")).toHaveTextContent("Paris Summer");
  });
});

describe("TripDetailPage — booking requirement to 'no' (A1)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetTrip.mockResolvedValue(sampleTrip);
    mockListLocations.mockResolvedValue(locations);
    mockListMembers.mockResolvedValue([]);
    mockGetItinerary.mockResolvedValue(itinerary);
  });

  it("restores status and booking summary and rejects when DELETE fails", async () => {
    mockBookingDelete.mockRejectedValueOnce(
      new MockApiError("Database unavailable", 500)
    );
    await renderPage();
    expect(screen.getByTestId("booking")).toHaveTextContent("confirmed");

    await userEvent.click(
      screen.getByRole("button", { name: "booking to no" })
    );

    await waitFor(() =>
      expect(screen.getByTestId("toggle-result")).toHaveTextContent(
        "rejected:Database unavailable"
      )
    );
    expect(mockBookingDelete).toHaveBeenCalledWith("trip-1", "loc-1");
    expect(screen.getByTestId("req")).toHaveTextContent("yes_done");
    expect(screen.getByTestId("booking")).toHaveTextContent("confirmed");
  });

  it("sets the status to 'no' and clears the booking when DELETE resolves", async () => {
    mockBookingDelete.mockResolvedValueOnce(undefined); // idempotent 204
    await renderPage();

    await userEvent.click(
      screen.getByRole("button", { name: "booking to no" })
    );

    await waitFor(() =>
      expect(screen.getByTestId("toggle-result")).toHaveTextContent("resolved")
    );
    expect(screen.getByTestId("req")).toHaveTextContent("no");
    expect(screen.getByTestId("booking")).toHaveTextContent("none");
  });
});
