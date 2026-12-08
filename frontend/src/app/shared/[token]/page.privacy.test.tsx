/// <reference types="vitest/globals" />
/**
 * Privacy contract (C1): even if the public API (maliciously or by mistake)
 * still returns booking data, the shared page must not render any of it,
 * while notes and user photos still appear. The real ItineraryTab is used so
 * the itinerary rows / day summary are covered.
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/features/trip-view/PlacesSidebarMapTrigger", () => ({
  PlacesSidebarMapTrigger: () => <div data-testid="sidebar-map-mock" />,
}));
vi.mock("@/components/itinerary/day-map/ItineraryDayMap", () => ({
  ItineraryDayMap: () => <div data-testid="day-map-mock" />,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  useParams: () => ({ token: "share-tok-123" }),
}));

const mockGetSharedTrip = vi.fn();
vi.mock("@/lib/api", () => ({
  api: {
    sharing: { getSharedTrip: (...a: unknown[]) => mockGetSharedTrip(...a) },
  },
  ApiError: class ApiError extends Error {
    status: number;
    constructor(message: string, status: number) {
      super(message);
      this.status = status;
    }
  },
}));

const SENTINELS = [
  "CONF-SECRET-4711",
  "Booker Bobby",
  "777.77",
  "SECRET-NOTE-FOR-BOOKING",
  "secret@example.com",
];

const evilBooking = {
  id: "bk-1",
  status: "confirmed",
  booking_time: "19:30:00",
  party_size: 4,
  confirmation_code: "CONF-SECRET-4711",
  booked_by_name: "Booker Bobby",
  price_amount: 777.77,
  price_currency: "EUR",
  booking_date_start: "2026-09-01",
  booking_date_end: "2026-09-03",
  notes: "SECRET-NOTE-FOR-BOOKING",
};

const evilLocation = {
  id: "loc-1",
  name: "Le Grand Restaurant",
  city: "Paris",
  address: "1 Rue Test",
  category: "Restaurant",
  note: "Visible owner note",
  latitude: 48.85,
  longitude: 2.35,
  image_url: null,
  user_image_url: "https://img.example.com/user-photo.jpg",
  // --- must never reach the DOM ---
  requires_booking: "yes_done",
  booking_status: "confirmed",
  booking_time: "19:30:00",
  booking_confirmation_code: "CONF-SECRET-4711",
  booking: evilBooking,
  added_by_email: "secret@example.com",
  google_place_id: "ChIJsecret",
};

const data = {
  trip: {
    name: "Paris Trip",
    start_date: "2026-09-01",
    end_date: "2026-09-03",
  },
  locations: [evilLocation],
  itinerary: {
    days: [
      {
        id: "day-1",
        date: "2026-09-01",
        sort_order: 0,
        options: [
          {
            id: "opt-1",
            option_index: 1,
            starting_city: null,
            ending_city: null,
            created_by: null,
            routes: [],
            locations: [
              {
                id: "ol-1",
                location_id: "loc-1",
                sort_order: 0,
                time_period: "evening",
                location: evilLocation,
              },
            ],
          },
        ],
      },
    ],
  },
};

import SharedTripPage from "./page";

describe("SharedTripPage privacy", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetSharedTrip.mockResolvedValue(structuredClone(data));
  });

  it("renders no booking data on the places tab, but notes and photos", async () => {
    const { container } = render(<SharedTripPage />);
    await screen.findByRole("heading", { name: "Le Grand Restaurant" });

    const html = container.ownerDocument.body.innerHTML;
    for (const s of SENTINELS) expect(html).not.toContain(s);
    expect(html).toMatch(/user-photo\.jpg/);
    expect(html).toContain("Visible owner note");
    expect(screen.queryByText(/confirmed|pending/i)).toBeNull();
    expect(screen.queryByText(/booked/i)).toBeNull();
  });

  it("renders no booking data or booking summary on the itinerary tab", async () => {
    const { container } = render(<SharedTripPage />);
    await screen.findByRole("heading", { name: "Le Grand Restaurant" });
    await userEvent.click(screen.getByRole("tab", { name: /itinerary/i }));
    await screen.findAllByText("Le Grand Restaurant");

    const html = container.ownerDocument.body.innerHTML;
    for (const s of SENTINELS) expect(html).not.toContain(s);
    expect(screen.queryByText(/bookings?\b/i)).toBeNull();
    expect(screen.queryByText(/\d+\s*\/\s*\d+\s*confirmed/i)).toBeNull();
  });

  it("shows the note when a stop is expanded, still without booking data", async () => {
    const { container } = render(<SharedTripPage />);
    await screen.findByRole("heading", { name: "Le Grand Restaurant" });
    await userEvent.click(screen.getByRole("tab", { name: /itinerary/i }));
    const row = (await screen.findAllByText("Le Grand Restaurant"))[0];
    await userEvent.click(row);

    const html = container.ownerDocument.body.innerHTML;
    expect(html).toContain("Visible owner note");
    for (const s of SENTINELS) expect(html).not.toContain(s);
  });
});
