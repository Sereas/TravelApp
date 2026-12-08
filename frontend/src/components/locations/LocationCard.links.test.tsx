/// <reference types="vitest/globals" />
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { LocationCard } from "./LocationCard";

const UNSAFE = [
  "javascript:alert(1)",
  "data:text/html,<script>alert(1)</script>",
  "vbscript:msgbox(1)",
];

async function flip() {
  await userEvent.click(
    screen.getByRole("button", { name: /show location details/i })
  );
}

function hrefs() {
  return Array.from(document.querySelectorAll("a")).map((a) =>
    a.getAttribute("href")
  );
}

describe("LocationCard — unsafe link schemes", () => {
  describe.each(UNSAFE)("with %s", (bad) => {
    it("does not render attribution_uri as a link but keeps the name", () => {
      render(
        <LocationCard
          id="1"
          name="Louvre"
          image_url="https://img.example/p.jpg"
          attribution_name="Jane Photographer"
          attribution_uri={bad}
        />
      );
      expect(screen.getByText("Jane Photographer")).toBeInTheDocument();
      expect(hrefs()).not.toContain(bad);
      expect(
        screen.queryByRole("link", { name: "Jane Photographer" })
      ).toBeNull();
    });

    it("does not render google_link as a link", async () => {
      render(<LocationCard id="1" name="Louvre" google_link={bad} />);
      await flip();
      expect(hrefs()).not.toContain(bad);
      expect(
        screen.queryByRole("link", { name: /open in google maps/i })
      ).toBeNull();
    });

    it("does not render useful_link as a link", async () => {
      render(<LocationCard id="1" name="Louvre" useful_link={bad} />);
      await flip();
      expect(hrefs()).not.toContain(bad);
    });
  });

  it("still renders safe https links", async () => {
    render(
      <LocationCard
        id="1"
        name="Louvre"
        google_link="https://maps.google.com/?cid=1"
        useful_link="https://www.louvre.fr/en"
        image_url="https://img.example/p.jpg"
        attribution_name="Jane"
        attribution_uri="https://example.com/jane"
      />
    );
    await flip();
    expect(hrefs()).toEqual(
      expect.arrayContaining([
        "https://maps.google.com/?cid=1",
        "https://www.louvre.fr/en",
        "https://example.com/jane",
      ])
    );
    for (const a of document.querySelectorAll('a[target="_blank"]')) {
      expect(a.getAttribute("rel")).toBe("noopener noreferrer");
    }
  });
});
