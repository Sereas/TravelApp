/// <reference types="vitest/globals" />
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ItineraryLocationRow } from "./ItineraryLocationRow";

const optionLocation = {
  id: "ol-1",
  location_id: "loc-1",
  sort_order: 0,
  time_period: "morning",
  location: {
    id: "loc-1",
    name: "Eiffel Tower",
    city: "Paris",
    address: "Champ de Mars",
    google_link: "https://maps.google.com",
    category: "Viewpoint",
    note: "Go at sunset",
    working_hours: "9:00-23:00",
    useful_link: null,
    requires_booking: "yes",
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
  overrides: Partial<React.ComponentProps<typeof ItineraryLocationRow>> = {}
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
    ...overrides,
  };

  return {
    ...render(<ItineraryLocationRow {...props} />),
    props,
  };
}

describe("ItineraryLocationRow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("toggles expanded details", async () => {
    const { props } = renderRow();

    const expandBtn = screen.getByRole("button", {
      expanded: false,
      name: /^Eiffel Tower/,
    });
    await userEvent.click(expandBtn);
    expect(props.onToggleExpanded).toHaveBeenCalledWith("ol-1");
  });

  it("removes a location from the current option", async () => {
    const { props } = renderRow();

    await userEvent.click(
      screen.getByRole("button", { name: /remove eiffel tower/i })
    );
    expect(props.onRemoveLocation).toHaveBeenCalledWith(
      "day-1",
      "opt-1",
      "ol-1"
    );
  });

  it("removes a stop that is in no route with one click (no confirmation)", async () => {
    const { props } = renderRow({ routeInfos: [] });
    await userEvent.click(
      screen.getByRole("button", { name: /remove eiffel tower/i })
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(props.onRemoveLocation).toHaveBeenCalledTimes(1);
  });

  describe("touch devices (no hover)", () => {
    it("remove control is visible without hover", () => {
      renderRow();
      const btn = screen.getByRole("button", { name: /remove eiffel tower/i });
      expect(btn.className).toContain("hover-none:opacity-100");
      expect(btn.className).toContain("hover-hover:group-hover:opacity-100");
    });

    it("'add booking' affordance is visible without hover", () => {
      renderRow({
        optionLocation: {
          ...optionLocation,
          location: { ...optionLocation.location, requires_booking: "no" },
        },
        onToggleBooking: vi.fn(),
      });
      const btn = screen.getByRole("button", {
        name: /mark as needs booking/i,
      });
      expect(btn.className).toContain("hover-none:opacity-100");
      expect(btn.className).toContain("hover-hover:group-hover:opacity-100");
    });
  });

  describe("removing a stop that is part of a route", () => {
    function routeInfo(mode: string, olIds: string[], idx = 0) {
      return {
        route: {
          route_id: `r-${mode}`,
          transport_mode: mode,
          option_location_ids: olIds,
        },
        idx,
        color: { token: "route-1" },
      };
    }

    it("asks first and names the route that will be deleted", async () => {
      const { props } = renderRow({
        routeInfos: [routeInfo("walk", ["ol-1", "ol-2"])],
      });
      await userEvent.click(
        screen.getByRole("button", { name: /remove eiffel tower/i })
      );
      const dialog = await screen.findByRole("dialog");
      expect(dialog).toHaveTextContent(/remove eiffel tower from this day/i);
      expect(dialog).toHaveTextContent(/also deletes the walking route/i);
      expect(props.onRemoveLocation).not.toHaveBeenCalled();

      await userEvent.click(screen.getByRole("button", { name: /^remove$/i }));
      expect(props.onRemoveLocation).toHaveBeenCalledWith(
        "day-1",
        "opt-1",
        "ol-1"
      );
    });

    it("says the stop leaves a longer route, which is recalculated", async () => {
      renderRow({
        routeInfos: [routeInfo("drive", ["ol-0", "ol-1", "ol-2"], 1)],
      });
      await userEvent.click(
        screen.getByRole("button", { name: /remove eiffel tower/i })
      );
      const dialog = await screen.findByRole("dialog");
      expect(dialog).toHaveTextContent(/out of the driving route/i);
      expect(dialog).toHaveTextContent(/recalculated/i);
      expect(dialog).not.toHaveTextContent(/deletes/i);
    });

    it("cancel keeps the stop", async () => {
      const { props } = renderRow({
        routeInfos: [routeInfo("transit", ["ol-1", "ol-2"])],
      });
      await userEvent.click(
        screen.getByRole("button", { name: /remove eiffel tower/i })
      );
      await screen.findByRole("dialog");
      await userEvent.click(screen.getByRole("button", { name: /cancel/i }));
      expect(props.onRemoveLocation).not.toHaveBeenCalled();
    });
  });

  it("shows extra details when expanded", () => {
    renderRow({ expanded: true });

    // Address is intentionally not shown (city already visible in subtitle)
    expect(screen.getByText(/9:00-23:00/)).toBeInTheDocument();
  });

  it("masks the location note in session replay", () => {
    renderRow({ expanded: true });
    expect(screen.getByText("Go at sunset")).toHaveClass("ph-mask");
  });

  it("renders a location image when one is available", () => {
    renderRow({
      optionLocation: {
        ...optionLocation,
        id: "ol-1",
        location: {
          ...optionLocation.location,
          image_url: "https://images.example/eiffel.jpg",
        },
      },
    });

    expect(screen.getByRole("img", { name: /eiffel tower/i })).toHaveAttribute(
      "src",
      "https://images.example/eiffel.jpg"
    );
  });

  it("hides note in collapsed view", () => {
    renderRow();

    expect(screen.queryByText(/go at sunset/i)).not.toBeInTheDocument();
  });
});
