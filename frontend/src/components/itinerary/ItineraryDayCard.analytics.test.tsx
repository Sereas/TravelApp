/// <reference types="vitest/globals" />
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ItineraryDayCard } from "./ItineraryDayCard";
import type { ItineraryDayCardProps } from "./ItineraryDayCard";

vi.mock("@/components/itinerary/ItineraryDayMap", () => ({
  ItineraryDayMap: () => null,
}));
vi.mock("@/components/itinerary/AddLocationsToOptionDialog", () => ({
  AddLocationsToOptionDialog: () => null,
}));
vi.mock("@/components/itinerary/ItineraryRouteManager", () => ({
  ItineraryRouteManager: (p: {
    onBeginCreate: () => void;
    onBeginEdit: (r: unknown) => void;
  }) => (
    <div>
      <button onClick={p.onBeginCreate}>begin create</button>
      <button
        onClick={() =>
          p.onBeginEdit({
            route_id: "r1",
            transport_mode: "walk",
            option_location_ids: ["a", "b"],
          })
        }
      >
        begin edit
      </button>
    </div>
  ),
  RouteBuilderToolbar: (p: { onSave: () => void }) => (
    <button onClick={p.onSave}>save route</button>
  ),
}));
vi.mock("@/components/itinerary/ItineraryDayTimeline", () => ({
  ItineraryDayTimeline: (p: { onTogglePick: (id: string) => void }) => (
    <div>
      <button onClick={() => p.onTogglePick("a")}>pick a</button>
      <button onClick={() => p.onTogglePick("b")}>pick b</button>
    </div>
  ),
}));

const mockCreateRoute = vi.fn();
const mockUpdateRoute = vi.fn();
vi.mock("@/lib/api", () => ({
  api: {
    itinerary: {
      createRoute: (...a: unknown[]) => mockCreateRoute(...a),
      updateRoute: (...a: unknown[]) => mockUpdateRoute(...a),
    },
  },
}));
const track = vi.fn();
vi.mock("@/lib/analytics", () => ({ track: (...a: unknown[]) => track(...a) }));

const option = {
  id: "opt-1",
  option_index: 1,
  starting_city: null,
  ending_city: null,
  created_by: null,
  locations: [
    {
      id: "a",
      location_id: "la",
      sort_order: 0,
      time_period: "morning",
      location: { id: "la", name: "A" },
    },
    {
      id: "b",
      location_id: "lb",
      sort_order: 1,
      time_period: "morning",
      location: { id: "lb", name: "B" },
    },
  ],
  routes: [],
};
const day = {
  id: "day-1",
  date: "2026-09-01",
  sort_order: 0,
  options: [option],
};

const noop = () => {};
function props(over: Partial<ItineraryDayCardProps> = {}) {
  return {
    day,
    tripId: "t",
    currentOption: option,
    tripLocations: [],
    createOptionLoading: false,
    tripStartDate: null,
    tripEndDate: null,
    onUpdateDayDate: noop,
    onSelectOption: noop,
    onCreateAlternative: noop,
    onDeleteOption: noop,
    onSaveOptionDetails: noop,
    onAddLocations: noop,
    onRemoveLocation: noop,
    onUpdateTimePeriod: noop,
    onReorderLocations: noop,
    onDeleteRoute: noop,
    onRouteCreated: vi.fn().mockResolvedValue(undefined),
    onRetryRouteMetrics: noop,
    onInspectLocation: noop,
    calculatingRouteId: null,
    routeMetricsError: {},
    ...over,
  } as unknown as ItineraryDayCardProps;
}

async function buildAndSave() {
  await userEvent.click(screen.getByRole("button", { name: "begin create" }));
  await userEvent.click(screen.getByRole("button", { name: "pick a" }));
  await userEvent.click(screen.getByRole("button", { name: "pick b" }));
  await userEvent.click(screen.getByRole("button", { name: "save route" }));
}

beforeEach(() => {
  vi.clearAllMocks();
  mockCreateRoute.mockResolvedValue({ route_id: "r" });
  mockUpdateRoute.mockResolvedValue({ route_id: "r" });
});

describe("ItineraryDayCard route analytics", () => {
  it("tracks route_created with mode and stop count after createRoute resolves", async () => {
    render(<ItineraryDayCard {...props()} />);
    await buildAndSave();
    await waitFor(() =>
      expect(track).toHaveBeenCalledWith("route_created", {
        transport_mode: "drive",
        stop_count: 2,
      })
    );
  });

  it("does not track when createRoute fails", async () => {
    mockCreateRoute.mockRejectedValue(new Error("x"));
    render(<ItineraryDayCard {...props()} />);
    await buildAndSave();
    await waitFor(() => expect(mockCreateRoute).toHaveBeenCalled());
    expect(track).not.toHaveBeenCalled();
  });

  it("does not track route edits as route_created", async () => {
    render(<ItineraryDayCard {...props()} />);
    await userEvent.click(screen.getByRole("button", { name: "begin edit" }));
    await userEvent.click(screen.getByRole("button", { name: "save route" }));
    await waitFor(() => expect(mockUpdateRoute).toHaveBeenCalled());
    expect(track).not.toHaveBeenCalled();
  });
});
