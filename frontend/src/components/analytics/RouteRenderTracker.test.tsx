/// <reference types="vitest/globals" />
import { render } from "@testing-library/react";
import { RouteRenderTracker } from "./RouteRenderTracker";

let pathname = "/login";
vi.mock("next/navigation", () => ({ usePathname: () => pathname }));
const noteRouteRendered = vi.fn();
vi.mock("@/lib/analytics/trip-open-timer", () => ({
  noteRouteRendered: () => noteRouteRendered(),
}));

beforeEach(() => {
  noteRouteRendered.mockClear();
  pathname = "/login";
});

describe("RouteRenderTracker", () => {
  it("does not note the first route of the document", () => {
    render(<RouteRenderTracker />);
    expect(noteRouteRendered).not.toHaveBeenCalled();
  });

  it("notes every later pathname change", () => {
    const { rerender } = render(<RouteRenderTracker />);
    pathname = "/trips";
    rerender(<RouteRenderTracker />);
    expect(noteRouteRendered).toHaveBeenCalledTimes(1);
    pathname = "/trips/abc";
    rerender(<RouteRenderTracker />);
    expect(noteRouteRendered).toHaveBeenCalledTimes(2);
  });

  it("does not note a re-render on the same pathname", () => {
    const { rerender } = render(<RouteRenderTracker />);
    rerender(<RouteRenderTracker />);
    expect(noteRouteRendered).not.toHaveBeenCalled();
  });
});
