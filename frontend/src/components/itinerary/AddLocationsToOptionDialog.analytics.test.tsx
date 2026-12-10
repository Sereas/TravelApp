/// <reference types="vitest/globals" />
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { chooseOption } from "@/test/select";
import { AddLocationsToOptionDialog } from "./AddLocationsToOptionDialog";

const mockAdd = vi.fn();
const mockResolve = vi.fn();
const mockPreview = vi.fn();
vi.mock("@/lib/api", () => ({
  api: {
    locations: { add: (...a: unknown[]) => mockAdd(...a) },
    google: {
      resolvePlace: (...a: unknown[]) => mockResolve(...a),
      previewLocationFromLink: (...a: unknown[]) => mockPreview(...a),
    },
  },
}));
const track = vi.fn();
vi.mock("@/lib/analytics", () => ({ track: (...a: unknown[]) => track(...a) }));

const setQuery = vi.fn();
vi.mock("@/features/locations/useAutocomplete", () => ({
  useAutocomplete: () => ({
    setQuery,
    suggestions: [
      {
        place_id: "pid-1",
        main_text: "Louvre",
        secondary_text: "Paris",
        types: [],
      },
    ],
    loading: false,
    consumeSession: () => "tok",
    resetSession: vi.fn(),
  }),
}));

const place = {
  name: "Louvre",
  address: "Rue",
  city: "Paris",
  latitude: 1,
  longitude: 2,
  google_place_id: "pid-1",
  suggested_category: "Museum",
  photo_resource_name: null,
};

async function openDialog() {
  render(
    <AddLocationsToOptionDialog
      trigger={<button>Add locations</button>}
      allLocations={[]}
      alreadyAddedIds={new Set()}
      startingCity={null}
      endingCity={null}
      onConfirm={vi.fn()}
      tripId="trip-1"
    />
  );
  await userEvent.click(screen.getByRole("button", { name: /add locations/i }));
  return screen.getByPlaceholderText(/search your locations/i);
}

beforeEach(() => {
  vi.clearAllMocks();
  mockResolve.mockResolvedValue(place);
  mockPreview.mockResolvedValue(place);
  mockAdd.mockResolvedValue({ id: "new", name: "Louvre" });
});

describe("AddLocationsToOptionDialog analytics", () => {
  it("tracks an autocomplete-created location", async () => {
    const input = await openDialog();
    await userEvent.type(input, "Lou");
    await userEvent.click(
      await screen.findByRole("option", { name: /louvre/i })
    );
    await userEvent.click(
      await screen.findByRole("button", { name: /add to plan/i })
    );
    await waitFor(() =>
      expect(track).toHaveBeenCalledWith("location_added", {
        surface: "itinerary_dialog",
        input: "autocomplete",
        category: "Museum",
        has_place_id: true,
      })
    );
  });

  it("tracks a url-pasted location", async () => {
    const input = await openDialog();
    await userEvent.type(input, "https://maps.app.goo.gl/abc");
    await userEvent.click(
      await screen.findByRole("button", {
        name: /resolve this google maps link/i,
      })
    );
    await userEvent.click(
      await screen.findByRole("button", { name: /add to plan/i })
    );
    await waitFor(() =>
      expect(track).toHaveBeenCalledWith("location_added", {
        surface: "itinerary_dialog",
        input: "url_paste",
        category: "Museum",
        has_place_id: true,
      })
    );
  });

  it("uses the category picked in the styled select", async () => {
    const input = await openDialog();
    await userEvent.type(input, "Lou");
    await userEvent.click(
      await screen.findByRole("option", { name: /louvre/i })
    );
    await chooseOption(
      await screen.findByRole("combobox", { name: /category/i }),
      "Restaurant"
    );
    await userEvent.click(
      await screen.findByRole("button", { name: /add to plan/i })
    );
    await waitFor(() =>
      expect(mockAdd).toHaveBeenCalledWith(
        "trip-1",
        expect.objectContaining({ category: "Restaurant" })
      )
    );
  });

  it("does not track when creation fails", async () => {
    mockAdd.mockRejectedValue(new Error("nope"));
    const input = await openDialog();
    await userEvent.type(input, "Lou");
    await userEvent.click(
      await screen.findByRole("option", { name: /louvre/i })
    );
    await userEvent.click(
      await screen.findByRole("button", { name: /add to plan/i })
    );
    await screen.findByText("nope");
    expect(track).not.toHaveBeenCalled();
  });
});
