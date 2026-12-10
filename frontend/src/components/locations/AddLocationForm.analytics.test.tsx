/// <reference types="vitest/globals" />
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { chooseOption } from "@/test/select";
import { AddLocationForm } from "./AddLocationForm";

const mockAdd = vi.fn();
vi.mock("@/lib/api", () => ({
  api: {
    locations: { add: (...a: unknown[]) => mockAdd(...a) },
    google: { previewLocationFromLink: vi.fn() },
  },
}));
const track = vi.fn();
vi.mock("@/lib/analytics", () => ({ track: (...a: unknown[]) => track(...a) }));

const save = () =>
  userEvent.click(screen.getByRole("button", { name: /^save location$/i }));

beforeEach(() => {
  vi.clearAllMocks();
  mockAdd.mockResolvedValue({ id: "l1", name: "Secret Cafe" });
});

describe("AddLocationForm analytics", () => {
  it("tracks a manual add (no place id) without free text", async () => {
    render(
      <AddLocationForm
        tripId="t"
        existingLocations={[]}
        onAdded={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    await userEvent.type(
      screen.getByLabelText(/location name/i),
      "Secret Cafe"
    );
    await chooseOption(
      screen.getByRole("combobox", { name: /category/i }),
      "Museum"
    );
    await save();
    await waitFor(() =>
      expect(track).toHaveBeenCalledWith("location_added", {
        surface: "places_tab",
        input: "manual",
        category: "Museum",
        has_place_id: false,
      })
    );
    expect(JSON.stringify(track.mock.calls)).not.toContain("Secret Cafe");
  });

  it("tracks an autocomplete add (prefilled from resolvePlace)", async () => {
    render(
      <AddLocationForm
        tripId="t"
        existingLocations={[]}
        onAdded={vi.fn()}
        onCancel={vi.fn()}
        initialPrefill={{
          name: "Louvre",
          address: "Rue",
          city: "Paris",
          latitude: 1,
          longitude: 2,
          google_place_id: "pid",
          photo_resource_name: null,
          suggested_category: "Museum",
        }}
      />
    );
    await save();
    await waitFor(() =>
      expect(track).toHaveBeenCalledWith("location_added", {
        surface: "places_tab",
        input: "autocomplete",
        category: "Museum",
        has_place_id: true,
      })
    );
  });

  it("does not track when the API fails", async () => {
    mockAdd.mockRejectedValue(new Error("nope"));
    render(
      <AddLocationForm
        tripId="t"
        existingLocations={[]}
        onAdded={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    await userEvent.type(screen.getByLabelText(/location name/i), "X");
    await save();
    await screen.findByText("nope");
    expect(track).not.toHaveBeenCalled();
  });
});
