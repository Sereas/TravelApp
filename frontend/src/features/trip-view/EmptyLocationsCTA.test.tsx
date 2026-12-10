/// <reference types="vitest/globals" />
/**
 * EmptyLocationsCTA — calm empty state shown under the search bar when a
 * trip has no places. The search bar above it already handles search, link
 * paste and list import, so the CTA only explains them and offers manual
 * entry. Only rendered in edit mode; read-only gets plain text instead.
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { EmptyLocationsCTA } from "./EmptyLocationsCTA";

function renderCTA(
  overrides: Partial<React.ComponentProps<typeof EmptyLocationsCTA>> = {}
) {
  const defaults: React.ComponentProps<typeof EmptyLocationsCTA> = {
    onStartAddingLocation: vi.fn(),
  };
  return render(<EmptyLocationsCTA {...defaults} {...overrides} />);
}

describe("EmptyLocationsCTA", () => {
  it("renders the main heading", () => {
    renderCTA();
    expect(
      screen.getByRole("heading", { name: /ready to build your pool/i })
    ).toBeInTheDocument();
  });

  it("explains the search bar's ways in (search, link, import)", () => {
    renderCTA();
    const hint = screen.getByText(/search for a place/i);
    expect(hint).toHaveTextContent(/google maps link/i);
    expect(hint).toHaveTextContent(/import list/i);
  });

  it("does not render competing paste-link or import buttons", () => {
    renderCTA();
    expect(
      screen.queryByRole("button", { name: /paste link/i })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /import/i })
    ).not.toBeInTheDocument();
  });

  it("'Add manually' button calls onStartAddingLocation with manual mode", async () => {
    const onStart = vi.fn();
    renderCTA({ onStartAddingLocation: onStart });
    await userEvent.click(
      screen.getByRole("button", { name: /add manually/i })
    );
    expect(onStart).toHaveBeenCalledWith({ mode: "manual" });
  });

  it("does not crash when the optional callback is undefined", () => {
    expect(() => renderCTA({ onStartAddingLocation: undefined })).not.toThrow();
  });
});
