/// <reference types="vitest/globals" />
/**
 * ItineraryDayCard — U1: drag/drop across periods, menu moves, live region,
 * focus restoration.
 */
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ItineraryDayCard } from "./ItineraryDayCard";
import type { ItineraryDayCardProps } from "./ItineraryDayCard";
import type { ItineraryOption, ItineraryOptionLocation } from "@/lib/api";

vi.mock("@/components/itinerary/ItineraryDayMap", () => ({
  ItineraryDayMap: () => <div />,
}));
vi.mock("@/components/itinerary/ItineraryRouteManager", () => ({
  ItineraryRouteManager: () => <div />,
  RouteBuilderToolbar: () => null,
}));
vi.mock("@/components/itinerary/AddLocationsToOptionDialog", () => ({
  AddLocationsToOptionDialog: () => null,
}));
vi.mock("@/lib/api", () => ({ api: { itinerary: {} } }));

function stop(
  id: string,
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
      name: `Place ${id}`,
      city: null,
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

function makeOption(locations: ItineraryOptionLocation[]): ItineraryOption {
  return {
    id: "opt-1",
    option_index: 1,
    starting_city: null,
    ending_city: null,
    created_by: null,
    locations,
    routes: [],
  };
}

const baseLocations = [
  stop("a1", 0, "morning"),
  stop("a2", 1, "morning"),
  stop("b1", 2, "afternoon"),
  stop("c1", 3, "evening"),
];

function build(overrides: Partial<ItineraryDayCardProps> = {}) {
  const option = makeOption(baseLocations);
  const props: ItineraryDayCardProps = {
    day: {
      id: "day-1",
      date: "2026-09-01",
      sort_order: 0,
      active_option_id: null,
      options: [option],
    },
    tripId: "trip-1",
    currentOption: option,
    tripLocations: [],
    createOptionLoading: false,
    tripStartDate: null,
    tripEndDate: null,
    onSelectOption: vi.fn(),
    onMoveLocation: vi.fn().mockResolvedValue(true),
    onUpdateTimePeriod: vi.fn(),
    onReorderLocations: vi.fn(),
    onInspectLocation: vi.fn(),
    calculatingRouteId: null,
    routeMetricsError: {},
    ...overrides,
  };
  return props;
}

function dt() {
  return { setData: vi.fn(), effectAllowed: "", dropEffect: "" };
}

function dragOnto(fromId: string, targetName: string) {
  const grip = document.querySelector(`[data-ol-grip="${fromId}"]`)!;
  fireEvent.dragStart(grip, { dataTransfer: dt() });
  const target = screen.getByText(targetName);
  fireEvent.dragOver(target, { dataTransfer: dt() });
  fireEvent.drop(target, { dataTransfer: dt() });
}

describe("ItineraryDayCard — drag and drop", () => {
  it("dropping on a row in another period moves the stop into THAT period, before the target", () => {
    const props = build();
    render(<ItineraryDayCard {...props} />);
    dragOnto("a1", "Place c1");
    expect(props.onMoveLocation).toHaveBeenCalledWith("day-1", "opt-1", "a1", {
      toPeriod: "evening",
      beforeOlId: "c1",
    });
  });

  it("dropping on a row in the same period reorders inside it", () => {
    const props = build();
    render(<ItineraryDayCard {...props} />);
    dragOnto("a2", "Place a1");
    expect(props.onMoveLocation).toHaveBeenCalledWith("day-1", "opt-1", "a2", {
      toPeriod: "morning",
      beforeOlId: "a1",
    });
  });

  it("dropping a row on itself or in place calls nothing", () => {
    const props = build();
    render(<ItineraryDayCard {...props} />);
    dragOnto("a1", "Place a1");
    dragOnto("a1", "Place a2"); // a1 before a2 == where it already is
    expect(props.onMoveLocation).not.toHaveBeenCalled();
  });

  it("dropping on a section's end zone moves to the end of that period", () => {
    const props = build();
    render(<ItineraryDayCard {...props} />);
    fireEvent.dragStart(document.querySelector('[data-ol-grip="a1"]')!, {
      dataTransfer: dt(),
    });
    const zones = screen.getAllByTestId("timeline-end-drop-zone");
    expect(zones).toHaveLength(3); // morning, afternoon, evening
    fireEvent.drop(zones[1], { dataTransfer: dt() });
    expect(props.onMoveLocation).toHaveBeenCalledWith("day-1", "opt-1", "a1", {
      toPeriod: "afternoon",
      beforeOlId: "end",
    });
  });

  it("falls back to onReorderLocations for same-period drops when onMoveLocation is absent", () => {
    const props = build({ onMoveLocation: undefined });
    render(<ItineraryDayCard {...props} />);
    dragOnto("a2", "Place a1");
    expect(props.onReorderLocations).toHaveBeenCalledWith("day-1", "opt-1", [
      "a2",
      "a1",
      "b1",
      "c1",
    ]);
  });
});

describe("ItineraryDayCard — menu moves, announcements, focus", () => {
  it("moves via the grip menu and announces the result politely", async () => {
    const props = build();
    render(<ItineraryDayCard {...props} />);
    await userEvent.click(
      screen.getByRole("button", { name: "Reorder Place a1" })
    );
    await userEvent.click(
      await screen.findByRole("menuitem", { name: /move to afternoon/i })
    );

    expect(props.onMoveLocation).toHaveBeenCalledWith("day-1", "opt-1", "a1", {
      toPeriod: "afternoon",
      beforeOlId: "end",
    });
    const status = await screen.findByText(
      "Place a1 moved to Afternoon, position 2 of 2"
    );
    expect(status.closest("[role=status]")).toHaveAttribute(
      "aria-live",
      "polite"
    );
  });

  it("Alt+ArrowDown moves later within the period", async () => {
    const props = build();
    render(<ItineraryDayCard {...props} />);
    fireEvent.keyDown(
      screen.getByRole("button", { name: "Reorder Place a1" }),
      {
        key: "ArrowDown",
        altKey: true,
      }
    );
    expect(props.onMoveLocation).toHaveBeenCalledWith("day-1", "opt-1", "a1", {
      toPeriod: "morning",
      beforeOlId: "end",
    });
    await screen.findByText("Place a1 moved to Morning, position 2 of 2");
  });

  it("announces failure and that order was restored", async () => {
    const props = build({ onMoveLocation: vi.fn().mockResolvedValue(false) });
    render(<ItineraryDayCard {...props} />);
    fireEvent.keyDown(
      screen.getByRole("button", { name: "Reorder Place a1" }),
      {
        key: "ArrowDown",
        altKey: true,
      }
    );
    await screen.findByText("Couldn't move Place a1. Order restored.");
  });

  it("restores focus to the moved row's grip when focus was lost during the move", async () => {
    const onMoveLocation = vi.fn().mockImplementation(async () => {
      // a row remount in another section drops focus to <body>
      (document.activeElement as HTMLElement | null)?.blur();
      return true;
    });
    render(<ItineraryDayCard {...build({ onMoveLocation })} />);
    const grip = screen.getByRole("button", { name: "Reorder Place a1" });
    grip.focus();
    expect(document.activeElement).toBe(grip);

    fireEvent.keyDown(grip, { key: "ArrowDown", altKey: true });

    await waitFor(() =>
      expect(document.activeElement).toBe(
        document.querySelector('[data-ol-grip="a1"]')
      )
    );
  });

  it("does not steal focus if the user already moved on", async () => {
    const onMoveLocation = vi.fn().mockImplementation(async () => {
      screen.getByTestId("other").focus();
      return true;
    });
    render(
      <>
        <input data-testid="other" />
        <ItineraryDayCard {...build({ onMoveLocation })} />
      </>
    );
    const grip = screen.getByRole("button", { name: "Reorder Place a1" });
    grip.focus();
    fireEvent.keyDown(grip, { key: "ArrowDown", altKey: true });
    await screen.findByText(/moved to morning/i);
    expect(document.activeElement).toBe(screen.getByTestId("other"));
  });

  it("restores focus to the grip after choosing from the menu", async () => {
    const onMoveLocation = vi.fn().mockResolvedValue(true);
    render(<ItineraryDayCard {...build({ onMoveLocation })} />);
    await userEvent.click(
      screen.getByRole("button", { name: "Reorder Place a1" })
    );
    await userEvent.click(
      await screen.findByRole("menuitem", { name: /move to evening/i })
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(
        document.querySelector('[data-ol-grip="a1"]')
      )
    );
  });
});

describe("ItineraryDayCard — time-of-day menu", () => {
  it("changes the period through the radio menu", async () => {
    const props = build();
    render(<ItineraryDayCard {...props} />);
    await userEvent.click(
      screen.getByRole("button", { name: /time: afternoon/i })
    );
    await userEvent.click(
      await screen.findByRole("menuitemradio", { name: "Night" })
    );
    expect(props.onUpdateTimePeriod).toHaveBeenCalledWith(
      "day-1",
      "opt-1",
      "b1",
      "night"
    );
  });

  it("no longer renders the hand-built listbox", async () => {
    render(<ItineraryDayCard {...build()} />);
    await userEvent.click(
      screen.getByRole("button", { name: /time: afternoon/i })
    );
    await screen.findByRole("menu");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });
});
