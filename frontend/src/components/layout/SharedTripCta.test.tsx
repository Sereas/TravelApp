/// <reference types="vitest/globals" />
/**
 * SharedTripCta — the "Plan your own trip" way in for visitors of a public
 * shared trip. Lives in the site header (not in TripView) so the shared view
 * keeps rendering the trip body through TripView alone.
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SharedTripCta } from "./SharedTripCta";

let pathname: string | null = "/shared/tok123";
vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
}));

vi.mock("next/link", () => ({
  __esModule: true,
  default: ({
    children,
    href,
    onClick,
    className,
  }: {
    children: React.ReactNode;
    href: string;
    onClick?: () => void;
    className?: string;
  }) => (
    <a
      href={href}
      className={className}
      onClick={(e) => {
        e.preventDefault();
        onClick?.();
      }}
    >
      {children}
    </a>
  ),
}));

const mockTrack = vi.fn();
vi.mock("@/lib/analytics", () => ({
  track: (...args: unknown[]) => mockTrack(...args),
}));

describe("SharedTripCta", () => {
  beforeEach(() => {
    mockTrack.mockClear();
    pathname = "/shared/tok123";
  });

  it("links visitors of a shared trip to sign-up", () => {
    render(<SharedTripCta />);
    const link = screen.getByRole("link", { name: /plan your own trip/i });
    expect(link).toHaveAttribute("href", "/login?tab=signup");
  });

  it("tracks the click without ids or free text", async () => {
    render(<SharedTripCta />);
    await userEvent.click(
      screen.getByRole("link", { name: /plan your own trip/i })
    );
    expect(mockTrack).toHaveBeenCalledWith("shared_trip_cta_clicked");
  });

  it.each(["/trips", "/trips/abc", "/", "/login", null])(
    "renders nothing outside shared trips (%s)",
    (p) => {
      pathname = p;
      const { container } = render(<SharedTripCta />);
      expect(container).toBeEmptyDOMElement();
    }
  );
});
