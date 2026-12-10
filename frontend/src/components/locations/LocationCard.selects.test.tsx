/// <reference types="vitest/globals" />
/**
 * LocationCard back-face Category / Booking selects (styled Radix Select).
 * Long labels ("Accommodation", "Yes (booked)") must not be cut silently,
 * and picking an option saves straight away, as the native select did.
 */
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { chooseOption } from "@/test/select";
import { LocationCard } from "./LocationCard";

const mockUpdate = vi.fn();
vi.mock("@/lib/api", () => ({
  api: {
    locations: {
      update: (...args: unknown[]) => mockUpdate(...args),
    },
  },
}));

beforeEach(() => {
  mockUpdate.mockReset();
  mockUpdate.mockImplementation(
    async (_trip: string, id: string, body: Record<string, unknown>) => ({
      id,
      name: "Louvre",
      ...body,
    })
  );
});

async function renderCard() {
  const utils = render(
    <LocationCard
      id="loc-1"
      name="Louvre"
      tripId="trip-1"
      category="Accommodation"
      requires_booking="yes_done"
    />
  );
  await userEvent.click(
    screen.getByRole("button", { name: /show location details/i })
  );
  return utils;
}

describe("LocationCard selects", () => {
  it("mounts the back face (and its selects) only while flipped", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(
        <LocationCard
          id="loc-1"
          name="Louvre"
          tripId="trip-1"
          category="Museum"
        />
      );
      // Unflipped: no back-face editor in the DOM (perf: 110 cards per trip).
      expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: /back to front/i })
      ).not.toBeInTheDocument();

      await userEvent.click(
        screen.getByRole("button", { name: /show location details/i })
      );
      expect(
        screen.getByRole("combobox", { name: "Category" })
      ).toBeInTheDocument();
      expect(document.getElementById("cat-select-loc-1")).not.toBeNull();

      await userEvent.click(
        screen.getByRole("button", { name: /back to front/i })
      );
      // Still mounted while the flip-out animation runs…
      expect(
        screen.getByRole("combobox", { name: "Category" })
      ).toBeInTheDocument();
      // …then removed.
      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("labels the selects and keeps the full value in a title", async () => {
    await renderCard();
    const category = screen.getByRole("combobox", { name: "Category" });
    const booking = screen.getByRole("combobox", { name: "Booking" });
    expect(category).toHaveTextContent("Accommodation");
    expect(category).toHaveAttribute("title", "Accommodation");
    expect(booking).toHaveTextContent("Yes (booked)");
    expect(booking).toHaveAttribute("title", "Yes (booked)");
  });

  it("saves the category as soon as an option is picked", async () => {
    await renderCard();
    await chooseOption(
      screen.getByRole("combobox", { name: "Category" }),
      "Museum"
    );
    await waitFor(() =>
      expect(mockUpdate).toHaveBeenCalledWith("trip-1", "loc-1", {
        category: "Museum",
      })
    );
  });

  it("saves 'None' as a null category", async () => {
    await renderCard();
    await chooseOption(
      screen.getByRole("combobox", { name: "Category" }),
      "None"
    );
    await waitFor(() =>
      expect(mockUpdate).toHaveBeenCalledWith("trip-1", "loc-1", {
        category: null,
      })
    );
  });

  it("saves the booking status as soon as an option is picked", async () => {
    await renderCard();
    await chooseOption(screen.getByRole("combobox", { name: "Booking" }), "No");
    await waitFor(() =>
      expect(mockUpdate).toHaveBeenCalledWith("trip-1", "loc-1", {
        requires_booking: "no",
      })
    );
  });
});
