import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  BookingsDaySummary,
  type BookingSummaryEntry,
} from "./BookingsDaySummary";

function b(over: Partial<BookingSummaryEntry> = {}): BookingSummaryEntry {
  return {
    locationName: "Place",
    status: "confirmed",
    booking_time: null,
    confirmation_code: null,
    price_amount: null,
    price_currency: null,
    category: null,
    booking_date_start: null,
    booking_date_end: null,
    ...over,
  };
}

describe("BookingsDaySummary", () => {
  it("renders nothing without bookings", () => {
    const { container } = render(
      <BookingsDaySummary bookings={[]} dayDate="2026-06-01" />
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("shows separate Confirmed and Pending figures instead of 'Day total'", () => {
    render(
      <BookingsDaySummary
        dayDate="2026-06-01"
        bookings={[
          b({ locationName: "A", price_amount: 100, price_currency: "EUR" }),
          b({
            locationName: "B",
            status: "pending",
            price_amount: 40,
            price_currency: "EUR",
          }),
        ]}
      />
    );
    expect(screen.queryByText("Day total")).not.toBeInTheDocument();
    const confirmed = screen.getByTestId("booking-total-confirmed");
    const pending = screen.getByTestId("booking-total-pending");
    expect(within(confirmed).getByText("Confirmed")).toBeInTheDocument();
    expect(confirmed).toHaveTextContent(/€100/);
    expect(within(pending).getByText("Pending")).toBeInTheDocument();
    expect(pending).toHaveTextContent(/€40/);
  });

  it("omits the Pending line when nothing is pending", () => {
    render(
      <BookingsDaySummary
        dayDate="2026-06-01"
        bookings={[b({ price_amount: 10, price_currency: "EUR" })]}
      />
    );
    expect(screen.getByTestId("booking-total-confirmed")).toBeInTheDocument();
    expect(
      screen.queryByTestId("booking-total-pending")
    ).not.toBeInTheDocument();
  });

  it("excludes cancelled bookings from the denominator and totals and shows a cancelled count", () => {
    const { container } = render(
      <BookingsDaySummary
        dayDate="2026-06-01"
        bookings={[
          b({ locationName: "A", price_amount: 100, price_currency: "EUR" }),
          b({
            locationName: "B",
            status: "cancelled",
            price_amount: 999,
            price_currency: "EUR",
          }),
        ]}
      />
    );
    expect(container).toHaveTextContent("1/1 confirmed");
    expect(container).toHaveTextContent("1 cancelled");
    const confirmed = screen.getByTestId("booking-total-confirmed");
    expect(confirmed).toHaveTextContent(/€100/);
    expect(confirmed).not.toHaveTextContent(/999/);
  });

  it("does not show a cancelled count when none are cancelled", () => {
    const { container } = render(
      <BookingsDaySummary dayDate="2026-06-01" bookings={[b()]} />
    );
    expect(container).not.toHaveTextContent(/cancelled/);
  });

  it("keeps currencies separate", () => {
    render(
      <BookingsDaySummary
        dayDate="2026-06-01"
        bookings={[
          b({ locationName: "A", price_amount: 100, price_currency: "EUR" }),
          b({ locationName: "B", price_amount: 50, price_currency: "USD" }),
        ]}
      />
    );
    const confirmed = screen.getByTestId("booking-total-confirmed");
    expect(confirmed).toHaveTextContent(/€100/);
    expect(confirmed).toHaveTextContent(/\$50/);
    expect(confirmed).not.toHaveTextContent(/150/);
  });

  describe("multi-night stay", () => {
    const stay = b({
      locationName: "Hotel",
      category: "Accommodation",
      price_amount: 400,
      price_currency: "EUR",
      booking_date_start: "2026-06-10",
      booking_date_end: "2026-06-14",
    });

    it("adds the price on the check-in day", () => {
      render(<BookingsDaySummary bookings={[stay]} dayDate="2026-06-10" />);
      expect(screen.getByTestId("booking-total-confirmed")).toHaveTextContent(
        /€400/
      );
      expect(screen.queryByText(/continuing stay/i)).not.toBeInTheDocument();
    });

    it("shows a continuing stay with no price or total on later nights", () => {
      render(<BookingsDaySummary bookings={[stay]} dayDate="2026-06-12" />);
      expect(screen.getByText(/continuing stay/i)).toBeInTheDocument();
      expect(screen.queryByText(/€400/)).not.toBeInTheDocument();
      expect(
        screen.queryByTestId("booking-total-confirmed")
      ).not.toBeInTheDocument();
    });

    it("counts the full price once when the day has no date", () => {
      render(<BookingsDaySummary bookings={[stay]} dayDate={null} />);
      expect(screen.getByTestId("booking-total-confirmed")).toHaveTextContent(
        /€400/
      );
    });
  });
});
