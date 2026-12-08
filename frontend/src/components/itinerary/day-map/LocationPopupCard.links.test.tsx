/// <reference types="vitest/globals" />
import { render, screen } from "@testing-library/react";
import { LocationPopupCard } from "./LocationPopupCard";

describe("LocationPopupCard — unsafe link schemes", () => {
  it.each(["javascript:alert(1)", "data:text/html,<b>x</b>"])(
    "renders no anchors for %s",
    (bad) => {
      render(
        <LocationPopupCard name="Test" useful_link={bad} google_link={bad} />
      );
      expect(document.querySelector("a")).toBeNull();
    }
  );

  it("keeps the safe link when the other one is unsafe", () => {
    render(
      <LocationPopupCard
        name="Test"
        useful_link="javascript:alert(1)"
        google_link="https://maps.google.com/?cid=1"
      />
    );
    const anchors = document.querySelectorAll("a");
    expect(anchors).toHaveLength(1);
    expect(anchors[0]).toHaveAttribute(
      "href",
      "https://maps.google.com/?cid=1"
    );
    expect(anchors[0]).toHaveAttribute("rel", "noopener noreferrer");
    expect(screen.getByText("Maps")).toBeInTheDocument();
  });
});
