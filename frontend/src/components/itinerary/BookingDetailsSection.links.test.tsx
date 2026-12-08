/// <reference types="vitest/globals" />
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  BookingDetailsSection,
  type BookingData,
} from "./BookingDetailsSection";

vi.mock("@/lib/api", () => ({ api: { bookings: { get: vi.fn() } } }));

function booking(url: string): BookingData {
  return {
    id: "bk-1",
    status: "confirmed",
    booking_time: "10:00:00",
    party_size: null,
    party_members: [],
    booked_by_member_id: null,
    booked_by_name: null,
    confirmation_code: null,
    booking_url: url,
    notes: null,
    price_amount: null,
    price_currency: null,
    booking_date_start: null,
    booking_date_end: null,
  };
}

async function open(url: string) {
  render(
    <BookingDetailsSection
      booking={booking(url)}
      locationId="loc-1"
      canEdit
      tripMembers={[]}
      onSave={vi.fn().mockResolvedValue(undefined)}
    />
  );
  await userEvent.click(
    screen.getByRole("button", { name: /edit booking details/i })
  );
}

describe("BookingDetailsSection — unsafe booking_url", () => {
  it.each([
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:msgbox(1)",
  ])("does not render %s as a link", async (bad) => {
    await open(bad);
    expect(
      screen.queryByRole("link", { name: /open booking link/i })
    ).toBeNull();
    expect(document.querySelector(`a[href="${bad}"]`)).toBeNull();
    // the raw value stays visible/editable in the input
    expect(screen.getByDisplayValue(bad)).toBeInTheDocument();
  });

  it("renders https booking_url as a safe external link", async () => {
    await open("https://train.example.com/b/1");
    const link = screen.getByRole("link", { name: /open booking link/i });
    expect(link).toHaveAttribute("href", "https://train.example.com/b/1");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });
});
