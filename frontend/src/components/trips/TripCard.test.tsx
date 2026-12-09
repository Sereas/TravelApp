/// <reference types="vitest/globals" />
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TripCard } from "./TripCard";

const markTripNavigation = vi.fn();
vi.mock("@/lib/analytics/trip-open-timer", () => ({
  markTripNavigation: (...a: unknown[]) => markTripNavigation(...a),
}));

describe("TripCard", () => {
  it("renders trip name", () => {
    render(<TripCard id="1" name="Paris Trip" />);
    expect(screen.getByText("Paris Trip")).toBeInTheDocument();
  });

  it("renders formatted date range when both dates provided", () => {
    render(
      <TripCard
        id="1"
        name="Trip"
        startDate="2026-06-01"
        endDate="2026-06-10"
      />
    );
    expect(screen.getByText(/Jun 1, 2026 — Jun 10, 2026/)).toBeInTheDocument();
  });

  it("renders 'Starts' label when only start date provided", () => {
    render(<TripCard id="1" name="Trip" startDate="2026-06-01" />);
    expect(screen.getByText(/Starts Jun 1, 2026/)).toBeInTheDocument();
  });

  it("renders 'Ends' label when only end date provided", () => {
    render(<TripCard id="1" name="Trip" endDate="2026-06-10" />);
    expect(screen.getByText(/Ends Jun 10, 2026/)).toBeInTheDocument();
  });

  it("shows friendly placeholder when no dates set", () => {
    render(<TripCard id="1" name="Trip" />);
    expect(screen.getByText("Dates still open")).toBeInTheDocument();
  });

  it("calls onClick with trip id when clicked", async () => {
    const handleClick = vi.fn();
    render(<TripCard id="trip-42" name="Trip" onClick={handleClick} />);
    await userEvent.click(screen.getByRole("button"));
    expect(handleClick).toHaveBeenCalledWith("trip-42");
  });

  it("is keyboard accessible when clickable", async () => {
    const handleClick = vi.fn();
    render(<TripCard id="trip-42" name="Trip" onClick={handleClick} />);
    const card = screen.getByRole("button");
    card.focus();
    await userEvent.keyboard("{Enter}");
    expect(handleClick).toHaveBeenCalledWith("trip-42");
  });

  it("marks the trip navigation when the link is clicked", async () => {
    markTripNavigation.mockClear();
    render(<TripCard id="trip-9" name="Trip" href="/trips/trip-9" />);
    await userEvent.click(screen.getByRole("link"));
    expect(markTripNavigation).toHaveBeenCalledWith("trip-9");
  });
});
