/// <reference types="vitest/globals" />
import { render } from "@testing-library/react";
import { ItineraryLocationRow } from "./ItineraryLocationRow";

function renderWithLink(google_link: string | null) {
  const optionLocation = {
    id: "ol-1",
    location_id: "loc-1",
    sort_order: 0,
    time_period: "morning",
    location: {
      id: "loc-1",
      name: "Eiffel Tower",
      city: "Paris",
      address: null,
      google_link,
      category: "Viewpoint",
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
  return render(
    <ItineraryLocationRow
      optionLocation={optionLocation}
      expanded={false}
      isDrag={false}
      isDrop={false}
      isPickMode={false}
      picking={false}
      pickSeq={0}
      routeInfos={[]}
      topConnectorColor={null}
      bottomConnectorColor={null}
      currentOptionId="opt-1"
      dayId="day-1"
      calculatingRouteId={null}
      onTogglePick={vi.fn()}
      onDragStart={vi.fn()}
      onDragEnd={vi.fn()}
      onDragOver={vi.fn()}
      onDrop={vi.fn()}
      onDropLeave={vi.fn()}
      onToggleExpanded={vi.fn()}
      onRemoveLocation={vi.fn()}
    />
  );
}

describe("ItineraryLocationRow — google_link scheme safety", () => {
  it.each(["javascript:alert(1)", "data:text/html,<b>x</b>"])(
    "does not render %s as a link",
    (bad) => {
      renderWithLink(bad);
      expect(document.querySelector("a")).toBeNull();
    }
  );

  it("renders an https link with rel=noopener noreferrer", () => {
    renderWithLink("https://maps.google.com/?cid=1");
    const a = document.querySelector("a")!;
    expect(a).toHaveAttribute("href", "https://maps.google.com/?cid=1");
    expect(a).toHaveAttribute("target", "_blank");
    expect(a).toHaveAttribute("rel", "noopener noreferrer");
  });
});
