/// <reference types="vitest/globals" />
/**
 * ItineraryLocationRow — U1 (move without a mouse), time-period menu,
 * U2 (persistent booking-toggle failure).
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ItineraryLocationRow } from "./ItineraryLocationRow";
import { ReadOnlyProvider } from "@/lib/read-only-context";

const optionLocation = {
  id: "ol-1",
  location_id: "loc-1",
  sort_order: 0,
  time_period: "morning",
  location: {
    id: "loc-1",
    name: "Louvre",
    city: "Paris",
    address: null,
    google_link: null,
    category: null,
    note: null,
    working_hours: null,
    useful_link: null,
    requires_booking: "no",
    latitude: null,
    longitude: null,
    image_url: null,
    user_image_url: null,
    user_image_crop: null,
    attribution_name: null,
    attribution_uri: null,
  },
};

function renderRow(
  overrides: Partial<React.ComponentProps<typeof ItineraryLocationRow>> = {},
  { readOnly = false } = {}
) {
  const props = {
    optionLocation,
    expanded: false,
    isDrag: false,
    isDrop: false,
    isPickMode: false,
    picking: false,
    pickSeq: 0,
    routeInfos: [],
    topConnectorColor: null,
    bottomConnectorColor: null,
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
    onRemoveLocation: vi.fn(),
    onMove: vi.fn(),
    onSetTimePeriod: vi.fn(),
    positionInPeriod: { index: 1, count: 3 },
    ...overrides,
  };
  return {
    ...render(
      <ReadOnlyProvider value={readOnly}>
        <ItineraryLocationRow {...props} />
      </ReadOnlyProvider>
    ),
    props,
  };
}

describe("ItineraryLocationRow — reorder grip", () => {
  it("is a real button, draggable, named after the place", () => {
    renderRow();
    const grip = screen.getByRole("button", { name: "Reorder Louvre" });
    expect(grip.tagName).toBe("BUTTON");
    expect(grip).toHaveAttribute("type", "button");
    expect(grip).toHaveAttribute("draggable", "true");
    expect(grip).toHaveAttribute("data-ol-grip", "ol-1");
  });

  it("opens a menu with earlier/later and the other periods on click", async () => {
    renderRow();
    await userEvent.click(
      screen.getByRole("button", { name: "Reorder Louvre" })
    );

    expect(
      await screen.findByRole("menuitem", { name: /move earlier/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("menuitem", { name: /move later/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("menuitem", { name: /move to afternoon/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("menuitem", { name: /move to evening/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("menuitem", { name: /move to night/i })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("menuitem", { name: /move to morning/i })
    ).not.toBeInTheDocument();
  });

  it("clicking the grip again closes the menu", async () => {
    renderRow();
    const grip = screen.getByRole("button", { name: "Reorder Louvre" });
    await userEvent.click(grip);
    await screen.findByRole("menu");
    await userEvent.click(grip);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("disables Move earlier at the first position and Move later at the last", async () => {
    const { unmount } = renderRow({ positionInPeriod: { index: 0, count: 3 } });
    await userEvent.click(
      screen.getByRole("button", { name: "Reorder Louvre" })
    );
    expect(
      await screen.findByRole("menuitem", { name: /move earlier/i })
    ).toHaveAttribute("aria-disabled", "true");
    expect(
      screen.getByRole("menuitem", { name: /move later/i })
    ).not.toHaveAttribute("aria-disabled");
    unmount();

    renderRow({ positionInPeriod: { index: 2, count: 3 } });
    await userEvent.click(
      screen.getByRole("button", { name: "Reorder Louvre" })
    );
    expect(
      await screen.findByRole("menuitem", { name: /move later/i })
    ).toHaveAttribute("aria-disabled", "true");
    expect(
      screen.getByRole("menuitem", { name: /move earlier/i })
    ).not.toHaveAttribute("aria-disabled");
  });

  it("calls onMove('later') when Move later is chosen", async () => {
    const { props } = renderRow();
    await userEvent.click(
      screen.getByRole("button", { name: "Reorder Louvre" })
    );
    await userEvent.click(
      await screen.findByRole("menuitem", { name: /move later/i })
    );
    expect(props.onMove).toHaveBeenCalledWith("ol-1", "later");
  });

  it("calls onMove with the period for 'Move to <period>'", async () => {
    const { props } = renderRow();
    await userEvent.click(
      screen.getByRole("button", { name: "Reorder Louvre" })
    );
    await userEvent.click(
      await screen.findByRole("menuitem", { name: /move to evening/i })
    );
    expect(props.onMove).toHaveBeenCalledWith("ol-1", { toPeriod: "evening" });
  });

  it("Alt+ArrowUp / Alt+ArrowDown move earlier / later without opening the menu", () => {
    const { props } = renderRow();
    const grip = screen.getByRole("button", { name: "Reorder Louvre" });
    fireEvent.keyDown(grip, { key: "ArrowUp", altKey: true });
    expect(props.onMove).toHaveBeenLastCalledWith("ol-1", "earlier");
    fireEvent.keyDown(grip, { key: "ArrowDown", altKey: true });
    expect(props.onMove).toHaveBeenLastCalledWith("ol-1", "later");
    expect(props.onMove).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("Alt+Arrow does nothing at the period boundary; plain Arrow never moves", () => {
    const { props } = renderRow({ positionInPeriod: { index: 0, count: 1 } });
    const grip = screen.getByRole("button", { name: "Reorder Louvre" });
    fireEvent.keyDown(grip, { key: "ArrowUp", altKey: true });
    fireEvent.keyDown(grip, { key: "ArrowDown", altKey: true });
    fireEvent.keyDown(grip, { key: "ArrowDown" });
    expect(props.onMove).not.toHaveBeenCalled();
  });

  it("Enter opens the menu from the keyboard", async () => {
    renderRow();
    const grip = screen.getByRole("button", { name: "Reorder Louvre" });
    grip.focus();
    await userEvent.keyboard("{Enter}");
    expect(await screen.findByRole("menu")).toBeInTheDocument();
  });

  it("is hidden in read-only mode", () => {
    renderRow({}, { readOnly: true });
    expect(
      screen.queryByRole("button", { name: /reorder louvre/i })
    ).not.toBeInTheDocument();
  });

  it("has a 44px touch target", () => {
    renderRow();
    expect(
      screen.getByRole("button", { name: "Reorder Louvre" }).className
    ).toContain("touch-target");
  });
});

describe("ItineraryLocationRow — time-of-day menu", () => {
  it("opens a menu of radio items with the current period checked", async () => {
    renderRow({
      optionLocation: { ...optionLocation, time_period: "afternoon" },
    });
    await userEvent.click(
      screen.getByRole("button", { name: /time: afternoon/i })
    );
    const radios = await screen.findAllByRole("menuitemradio");
    expect(radios.map((r) => r.textContent)).toEqual([
      "Morning",
      "Afternoon",
      "Evening",
      "Night",
    ]);
    expect(radios[1]).toHaveAttribute("aria-checked", "true");
    expect(radios[0]).toHaveAttribute("aria-checked", "false");
  });

  it("calls onSetTimePeriod with the chosen period", async () => {
    const { props } = renderRow();
    await userEvent.click(
      screen.getByRole("button", { name: /time: morning/i })
    );
    await userEvent.click(
      await screen.findByRole("menuitemradio", { name: "Evening" })
    );
    expect(props.onSetTimePeriod).toHaveBeenCalledWith("ol-1", "evening");
  });

  it("closes on Escape and supports arrow-key navigation", async () => {
    const { props } = renderRow();
    await userEvent.click(
      screen.getByRole("button", { name: /time: morning/i })
    );
    await screen.findByRole("menu");
    await userEvent.keyboard("{ArrowDown}{Enter}");
    expect(props.onSetTimePeriod).toHaveBeenCalledTimes(1);

    await userEvent.click(
      screen.getByRole("button", { name: /time: morning/i })
    );
    await screen.findByRole("menu");
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("is a static label (no button) in read-only mode", () => {
    renderRow({}, { readOnly: true });
    expect(
      screen.queryByRole("button", { name: /time: morning/i })
    ).not.toBeInTheDocument();
    expect(screen.getByText("Morning")).toBeInTheDocument();
  });
});

describe("ItineraryLocationRow — booking toggle failure (U2)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  async function toggleAndFail() {
    const onToggleBooking = vi
      .fn<(id: string, s: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error("Server said no"));
    const utils = renderRow({ onToggleBooking });
    // "no" state shows the add-booking affordance
    fireEvent.click(
      screen.getByRole("button", { name: /mark as needs booking/i })
    );
    await act(async () => {
      await Promise.resolve();
    });
    return { onToggleBooking, ...utils };
  }

  it("shows a persistent 'Not saved' with Retry and Dismiss that survives well past 1.5s", async () => {
    await toggleAndFail();
    expect(screen.getByText(/not saved/i)).toBeInTheDocument();
    expect(screen.getByText(/server said no/i)).toBeInTheDocument();

    await act(async () => {
      vi.advanceTimersByTime(10_000);
    });
    expect(screen.getByText(/not saved/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeInTheDocument();
  });

  it("Retry replays the same intended status; Dismiss clears the message", async () => {
    const { onToggleBooking } = await toggleAndFail();
    expect(onToggleBooking).toHaveBeenCalledWith("loc-1", "yes");

    onToggleBooking.mockResolvedValueOnce(undefined);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(onToggleBooking).toHaveBeenCalledTimes(2);
    expect(onToggleBooking).toHaveBeenLastCalledWith("loc-1", "yes");
    expect(screen.queryByText(/not saved/i)).not.toBeInTheDocument();
  });

  it("Dismiss hides the failure", async () => {
    await toggleAndFail();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText(/not saved/i)).not.toBeInTheDocument();
  });

  it("shows 'Saved' after success and fades it out", async () => {
    const onToggleBooking = vi
      .fn<(id: string, s: string) => Promise<void>>()
      .mockResolvedValue(undefined);
    renderRow({ onToggleBooking });
    fireEvent.click(
      screen.getByRole("button", { name: /mark as needs booking/i })
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByText("Saved")).toBeInTheDocument();
    await act(async () => {
      vi.advanceTimersByTime(2500);
    });
    expect(screen.queryByText("Saved")).not.toBeInTheDocument();
  });
});
