/// <reference types="vitest/globals" />
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ItineraryRouteManager } from "./ItineraryRouteManager";
import type { ItineraryOption, ItineraryOptionLocation } from "@/lib/api";

function ol(id: string, i: number): ItineraryOptionLocation {
  return {
    id,
    location_id: `loc-${id}`,
    sort_order: i,
    time_period: "morning",
    location: { id: `loc-${id}`, name: `Place ${id}` } as never,
  };
}

function renderManager(
  mode: "walk" | "transit",
  estimate_basis: "departure_now" | null
) {
  const locs = [ol("a", 0), ol("b", 1)];
  const option = {
    id: "opt-1",
    option_index: 1,
    locations: locs,
    routes: [
      {
        route_id: "r1",
        label: null,
        transport_mode: mode,
        duration_seconds: 600,
        distance_meters: 2000,
        sort_order: 0,
        option_location_ids: ["a", "b"],
        segments: [
          {
            segment_order: 0,
            duration_seconds: 600,
            distance_meters: 2000,
            encoded_polyline: null,
            estimate_basis,
          },
        ],
      },
    ],
  } as unknown as ItineraryOption;
  render(
    <ItineraryRouteManager
      day={{ id: "d1", date: null, sort_order: 0, options: [option] } as never}
      currentOption={option}
      sortedLocations={locs}
      routes={option.routes}
      calculatingRouteId={null}
      routeMetricsError={{}}
      builderMode={null}
      onRetryRouteMetrics={vi.fn()}
      onDeleteRoute={vi.fn()}
      onBeginCreate={vi.fn()}
      onBeginEdit={vi.fn()}
    />
  );
}

async function expand() {
  await userEvent.click(
    screen.getByRole("button", { name: /expand segments/i })
  );
}

describe("ItineraryRouteManager transit label (H3)", () => {
  it("qualifies transit estimates computed for leaving now", async () => {
    renderManager("transit", "departure_now");
    await expand();
    expect(screen.getByText(/if leaving now/i)).toBeInTheDocument();
  });

  it("does not qualify walk legs or transit legs without a basis", async () => {
    renderManager("walk", null);
    await expand();
    expect(screen.queryByText(/if leaving now/i)).not.toBeInTheDocument();
  });

  it("no qualifier for transit when estimate_basis is null", async () => {
    renderManager("transit", null);
    await expand();
    expect(screen.queryByText(/if leaving now/i)).not.toBeInTheDocument();
  });
});
