/// <reference types="vitest/globals" />
import { render, screen } from "@testing-library/react";
import { PlacesSkeleton } from "./PlacesSkeleton";

describe("PlacesSkeleton", () => {
  it("is an accessible busy status named 'Loading places'", () => {
    render(<PlacesSkeleton />);
    const el = screen.getByRole("status", { name: "Loading places" });
    expect(el).toHaveAttribute("aria-busy", "true");
  });

  it("merges a custom className", () => {
    render(<PlacesSkeleton className="h-10" />);
    expect(screen.getByRole("status")).toHaveClass("h-10");
  });

  it("exposes a single status and hides every child from assistive tech", () => {
    render(<PlacesSkeleton />);
    expect(screen.getAllByRole("status")).toHaveLength(1);
    const status = screen.getByRole("status");
    expect(status.children.length).toBeGreaterThan(0);
    for (const child of Array.from(status.children)) {
      expect(child).toHaveAttribute("aria-hidden", "true");
    }
  });

  it("mirrors the Places layout: two-column grid, cards and a sidebar map", () => {
    render(<PlacesSkeleton />);
    expect(screen.getByRole("status")).toHaveClass("lg:grid-cols-trip-places");
    const cards = screen.getAllByTestId("places-skeleton-card");
    // Two rows at every breakpoint: 2 / 4 / 6 cards.
    expect(cards).toHaveLength(6);
    expect(cards.filter((c) => c.classList.contains("hidden"))).toHaveLength(4);
    // The map placeholder only exists at the desktop sidebar breakpoint.
    const map = screen.getByTestId("places-skeleton-map");
    expect(map).toHaveClass("hidden", "lg:flex", "lg:sticky");
  });

  it("reserves room for the search bar by default", () => {
    render(<PlacesSkeleton />);
    expect(screen.getByTestId("places-skeleton-search")).toBeInTheDocument();
  });

  it("omits the search bar when withSearch is false", () => {
    render(<PlacesSkeleton withSearch={false} />);
    expect(
      screen.queryByTestId("places-skeleton-search")
    ).not.toBeInTheDocument();
  });

  it("stops pulsing under prefers-reduced-motion", () => {
    render(<PlacesSkeleton />);
    for (const id of ["places-skeleton-main", "places-skeleton-map"]) {
      const el = screen.getByTestId(id);
      expect(el).toHaveClass("animate-pulse", "motion-reduce:animate-none");
    }
  });
});
