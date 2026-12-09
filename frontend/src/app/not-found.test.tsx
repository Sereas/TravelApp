import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import NotFound from "./not-found";

const track = vi.fn();
let pathname = "/does/not/exist";

vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
}));
vi.mock("@/lib/analytics", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/analytics")>("@/lib/analytics");
  return {
    notFoundPath: actual.notFoundPath,
    track: (...a: unknown[]) => track(...a),
  };
});

beforeEach(() => {
  vi.clearAllMocks();
  pathname = "/does/not/exist";
});

describe("app/not-found.tsx", () => {
  it("renders a not-found heading and a link to the trips list", () => {
    render(<NotFound />);
    expect(
      screen.getByRole("heading", { name: /not found/i })
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /trips/i })).toHaveAttribute(
      "href",
      "/trips"
    );
  });

  it("tracks page_not_found once, even across re-renders", () => {
    const { rerender } = render(<NotFound />);
    rerender(<NotFound />);
    expect(track).toHaveBeenCalledTimes(1);
    expect(track).toHaveBeenCalledWith("page_not_found", {
      path: "/(other)",
    });
  });

  it("tracks the route template, never a raw share token", () => {
    pathname = "/shared/SUPERSECRETTOKEN";
    render(<NotFound />);
    expect(track).toHaveBeenCalledTimes(1);
    const props = track.mock.calls[0][1] as { path: string };
    expect(props.path).toBe("/shared/{token}");
    expect(JSON.stringify(track.mock.calls)).not.toContain("SUPERSECRETTOKEN");
  });

  it("tracks the template for ids and strips query strings", () => {
    pathname = "/trips/123e4567-e89b-12d3-a456-426614174000/nope";
    render(<NotFound />);
    expect(track).toHaveBeenCalledWith("page_not_found", {
      path: "/trips/{id}/*",
    });
  });

  it("never sends a raw invite token", () => {
    pathname = "/invite/SECRETINVITE/extra";
    render(<NotFound />);
    expect(track).toHaveBeenCalledWith("page_not_found", {
      path: "/invite/{token}/*",
    });
    expect(JSON.stringify(track.mock.calls)).not.toContain("SECRETINVITE");
  });

  it("drops free text: unknown sections and non-id segments", () => {
    pathname = "/me@example.com/whatever";
    render(<NotFound />);
    expect(track).toHaveBeenCalledWith("page_not_found", { path: "/(other)" });

    track.mockClear();
    pathname = "/trips/some-pasted-text";
    render(<NotFound />);
    expect(track).toHaveBeenCalledWith("page_not_found", { path: "/trips/*" });
  });
});
