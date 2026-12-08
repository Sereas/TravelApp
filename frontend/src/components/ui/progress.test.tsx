import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Progress } from "./progress";

describe("Progress", () => {
  it("exposes progressbar semantics with min/max/now and a label", () => {
    render(<Progress value={40} label="Days with stops" />);
    const bar = screen.getByRole("progressbar", { name: "Days with stops" });
    expect(bar).toHaveAttribute("aria-valuemin", "0");
    expect(bar).toHaveAttribute("aria-valuemax", "100");
    expect(bar).toHaveAttribute("aria-valuenow", "40");
  });

  it("clamps out-of-range values for both width and aria-valuenow", () => {
    const { rerender } = render(<Progress value={250} label="x" />);
    expect(screen.getByRole("progressbar")).toHaveAttribute(
      "aria-valuenow",
      "100"
    );
    rerender(<Progress value={-5} label="x" />);
    expect(screen.getByRole("progressbar")).toHaveAttribute(
      "aria-valuenow",
      "0"
    );
  });

  it("passes aria-valuetext through when given", () => {
    render(<Progress value={50} label="x" valueText="1 of 2" />);
    expect(screen.getByRole("progressbar")).toHaveAttribute(
      "aria-valuetext",
      "1 of 2"
    );
  });

  it("still has an accessible name when no label is supplied", () => {
    render(<Progress value={10} />);
    expect(screen.getByRole("progressbar", { name: "Progress" })).toBeTruthy();
  });
});
