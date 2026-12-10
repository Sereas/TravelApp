import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ItineraryDayTimeline } from "./ItineraryDayTimeline";
import type { ItineraryOptionLocation } from "@/lib/api";

function stop(
  id: string,
  name: string,
  sort_order: number,
  time_period: string
): ItineraryOptionLocation {
  return {
    id,
    location_id: `loc-${id}`,
    sort_order,
    time_period,
    location: {
      id: `loc-${id}`,
      name,
      city: "Paris",
      address: null,
      google_link: null,
      category: null,
      note: null,
      working_hours: null,
      useful_link: null,
      requires_booking: null,
      latitude: null,
      longitude: null,
      image_url: null,
      user_image_url: null,
      user_image_crop: null,
      attribution_name: null,
      attribution_uri: null,
    },
  };
}

function renderTimeline(
  sorted: ItineraryOptionLocation[],
  overrides: Partial<React.ComponentProps<typeof ItineraryDayTimeline>> = {}
) {
  const props = {
    sorted,
    locRouteMap: new Map(),
    expandedId: null,
    dragId: null,
    dropId: null,
    isPickMode: false,
    pickIds: [],
    currentOptionId: "opt-1",
    dayId: "day-1",
    calculatingRouteId: null,
    onTogglePick: vi.fn(),
    onDragStart: vi.fn(),
    onDragEnd: vi.fn(),
    onDragOver: vi.fn(),
    onDrop: vi.fn(),
    onDropLeave: vi.fn(),
    onToggleExpanded: vi.fn(),
    onInspectLocation: vi.fn(),
    onRemoveLocation: vi.fn(),
    onDropAtEnd: vi.fn(),
    onMoveLocation: vi.fn(),
    onSetTimePeriod: vi.fn(),
    ...overrides,
  };
  return { ...render(<ItineraryDayTimeline {...props} />), props };
}

describe("ItineraryDayTimeline", () => {
  it("renders empty state when there are no locations", () => {
    renderTimeline([]);
    expect(screen.getByText(/No stops planned yet/i)).toBeInTheDocument();
  });

  it("empty state points at the real 'Add locations' button when the user can add", () => {
    renderTimeline([], { canAddLocations: true });
    expect(
      screen.getByText(
        (_, el) =>
          el?.tagName === "P" &&
          /use add locations above to put places on this day/i.test(
            el.textContent ?? ""
          )
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/unscheduled panel/i)).not.toBeInTheDocument();
  });

  it("empty state shows no add hint when the user cannot add (read-only)", () => {
    renderTimeline([], { canAddLocations: false });
    expect(screen.getByText(/No stops planned yet/i)).toBeInTheDocument();
    expect(screen.queryByText(/add locations/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/unscheduled panel/i)).not.toBeInTheDocument();
  });

  it("groups stops into time-of-day sections", () => {
    renderTimeline([
      stop("ol-1", "Cafe de Flore", 0, "morning"),
      stop("ol-2", "Seine Cruise", 1, "evening"),
    ]);

    const morningSection = screen.getByRole("region", {
      name: /morning stops/i,
    });
    const eveningSection = screen.getByRole("region", {
      name: /evening stops/i,
    });
    expect(
      within(morningSection).getByText("Cafe de Flore")
    ).toBeInTheDocument();
    expect(
      within(eveningSection).getByText("Seine Cruise")
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("region", { name: /afternoon stops/i })
    ).not.toBeInTheDocument();
  });

  describe("end-of-period drop zones", () => {
    const two = [
      stop("ol-1", "Cafe de Flore", 0, "morning"),
      stop("ol-2", "Seine Cruise", 1, "evening"),
    ];

    it("renders none when nothing is being dragged", () => {
      renderTimeline(two);
      expect(screen.queryAllByTestId("timeline-end-drop-zone")).toHaveLength(0);
    });

    it("renders one zone per rendered section while dragging (empty periods get none)", () => {
      renderTimeline(two, { dragId: "ol-1" });
      const zones = screen.getAllByTestId("timeline-end-drop-zone");
      expect(zones.map((z) => z.getAttribute("data-period"))).toEqual([
        "morning",
        "evening",
      ]);
      // each zone lives inside its own section
      const morning = screen.getByRole("region", { name: /morning stops/i });
      expect(
        within(morning).getAllByTestId("timeline-end-drop-zone")
      ).toHaveLength(1);
    });

    it("forwards drop/dragLeave with the zone's period", () => {
      const onDropAtEnd = vi.fn();
      const { props } = renderTimeline(two, { dragId: "ol-1", onDropAtEnd });
      const zones = screen.getAllByTestId("timeline-end-drop-zone");
      fireEvent.dragLeave(zones[1]);
      expect(props.onDropLeave).toHaveBeenCalled();
      fireEvent.drop(zones[1]);
      expect(onDropAtEnd).toHaveBeenCalledTimes(1);
      expect(onDropAtEnd.mock.calls[0][0]).toBe("evening");
    });

    it("highlights only the zone that matches dropId", () => {
      renderTimeline(two, { dragId: "ol-1", dropId: "__end__:evening" });
      const [morning, evening] = screen.getAllByTestId(
        "timeline-end-drop-zone"
      );
      expect(evening.className).toContain("border-primary");
      expect(morning.className).not.toContain("border-primary");
    });

    it("reports drag-over so the card can highlight it", () => {
      const onEndZoneDragOver = vi.fn();
      renderTimeline(two, { dragId: "ol-1", onEndZoneDragOver });
      fireEvent.dragOver(screen.getAllByTestId("timeline-end-drop-zone")[0], {
        dataTransfer: { dropEffect: "" },
      });
      expect(onEndZoneDragOver.mock.calls[0][0]).toBe("morning");
    });
  });

  describe("section header legibility (U3)", () => {
    it("label and count use text-xs + text-foreground/70, with no faint/opacity-dimmed or 10px text", () => {
      renderTimeline([
        stop("ol-1", "A", 0, "morning"),
        stop("ol-2", "B", 1, "morning"),
      ]);
      const label = screen
        .getAllByText("Morning")
        .find((el) => el.className.includes("uppercase"))!;
      const count = screen.getByText("2");
      for (const el of [label, count]) {
        expect(el.className).toContain("text-xs");
        expect(el.className).toContain("text-foreground/70");
        expect(el.className).not.toContain("text-[10px]");
        expect(el.className).not.toMatch(/\/(50|25|40|30)\b/);
        expect(el.className).not.toContain("muted-foreground/");
      }
    });

    it("empty-state copy is not opacity-dimmed", () => {
      renderTimeline([]);
      const el = screen.getByText(/No stops planned yet/i);
      expect(el.className).not.toMatch(/\/\d+/);
    });
  });

  describe("move wiring", () => {
    const three = [
      stop("ol-1", "First", 0, "morning"),
      stop("ol-2", "Second", 1, "morning"),
      stop("ol-3", "Third", 2, "afternoon"),
    ];

    it("passes each row its position inside its own period", async () => {
      renderTimeline(three);
      await userEvent.click(
        screen.getByRole("button", { name: "Reorder First" })
      );
      expect(
        await screen.findByRole("menuitem", { name: /move earlier/i })
      ).toHaveAttribute("aria-disabled", "true");
      expect(
        screen.getByRole("menuitem", { name: /move later/i })
      ).not.toHaveAttribute("aria-disabled");
      await userEvent.keyboard("{Escape}");

      // Third is alone in its period: both disabled
      await userEvent.click(
        screen.getByRole("button", { name: "Reorder Third" })
      );
      expect(
        await screen.findByRole("menuitem", { name: /move earlier/i })
      ).toHaveAttribute("aria-disabled", "true");
      expect(
        screen.getByRole("menuitem", { name: /move later/i })
      ).toHaveAttribute("aria-disabled", "true");
    });

    it("forwards Alt+Arrow from a row to onMoveLocation", () => {
      const { props } = renderTimeline(three);
      fireEvent.keyDown(screen.getByRole("button", { name: "Reorder First" }), {
        key: "ArrowDown",
        altKey: true,
      });
      expect(props.onMoveLocation).toHaveBeenCalledWith("ol-1", "later");
    });

    it("forwards time-period changes", async () => {
      const { props } = renderTimeline(three);
      await userEvent.click(
        screen.getByRole("button", { name: /time: afternoon/i })
      );
      await userEvent.click(
        await screen.findByRole("menuitemradio", { name: "Night" })
      );
      expect(props.onSetTimePeriod).toHaveBeenCalledWith("ol-3", "night");
    });
  });
});
