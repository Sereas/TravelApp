/// <reference types="vitest/globals" />
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TripCard } from "./TripCard";

const markTripNavigation = vi.fn();
vi.mock("@/lib/analytics/trip-open-timer", () => ({
  markTripNavigation: (...a: unknown[]) => markTripNavigation(...a),
}));

const prefetchTrip = vi.fn();
vi.mock("@/features/trip-view/trip-prefetch", () => ({
  prefetchTrip: (...a: unknown[]) => prefetchTrip(...a),
}));

describe("TripCard", () => {
  beforeEach(() => prefetchTrip.mockClear());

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

  it("prefetches the trip on a plain left click", async () => {
    render(<TripCard id="trip-9" name="Trip" href="/trips/trip-9" />);
    await userEvent.click(screen.getByRole("link"));
    expect(prefetchTrip).toHaveBeenCalledWith("trip-9");
  });

  it.each([
    ["ctrl", { ctrlKey: true }],
    ["meta", { metaKey: true }],
    ["shift", { shiftKey: true }],
    ["alt", { altKey: true }],
    ["middle button", { button: 1 }],
  ])("does not prefetch on %s click", (_name, init) => {
    render(<TripCard id="trip-9" name="Trip" href="/trips/trip-9" />);
    fireEvent.click(screen.getByRole("link"), init);
    expect(prefetchTrip).not.toHaveBeenCalled();
  });

  it("shows the delete control on touch devices and to keyboard focus, not only on hover", () => {
    render(<TripCard id="1" name="Paris Trip" onDelete={vi.fn()} />);
    const wrapper = screen.getByRole("button", {
      name: /delete paris trip/i,
    }).parentElement!;
    expect(wrapper.className).toContain("hover-none:opacity-100");
    expect(wrapper.className).toContain("hover-hover:group-hover:opacity-100");
    expect(wrapper.className).toContain("focus-within:opacity-100");
  });
});
