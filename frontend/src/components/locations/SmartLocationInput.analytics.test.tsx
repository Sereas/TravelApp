/// <reference types="vitest/globals" />
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const { mockAutocomplete, mockResolve, track } = vi.hoisted(() => ({
  mockAutocomplete: vi.fn(),
  mockResolve: vi.fn(),
  track: vi.fn(),
}));

vi.mock("@/lib/api", () => ({
  api: {
    google: { autocomplete: mockAutocomplete, resolvePlace: mockResolve },
  },
}));
vi.mock("@/lib/analytics", () => ({
  track: (...a: unknown[]) => track(...a),
}));
vi.mock("./ImportGoogleListDialog", () => ({
  ImportGoogleListDialog: () => null,
}));

import { SmartLocationInput } from "./SmartLocationInput";

const g = (n: number) => ({
  place_id: `p${n}`,
  main_text: `Secret Place ${n}`,
  secondary_text: null,
  types: [],
});

const ended = () =>
  track.mock.calls.filter((c) => c[0] === "place_search_ended");

function setup(
  props: Partial<React.ComponentProps<typeof SmartLocationInput>> = {}
) {
  return render(
    <SmartLocationInput
      tripId="trip-1"
      onSubmit={vi.fn()}
      onImported={vi.fn()}
      {...props}
    />
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockAutocomplete.mockResolvedValue({ suggestions: [g(1), g(2), g(3)] });
  mockResolve.mockResolvedValue({ name: "Secret Place 2" });
});

describe("SmartLocationInput place_search_ended", () => {
  it("reports a Google pick with its rank and the trip id", async () => {
    setup();
    await userEvent.type(screen.getByRole("combobox"), "par");
    await userEvent.click(await screen.findByText("Secret Place 2"));
    await waitFor(() => expect(ended()).toHaveLength(1));
    expect(ended()[0][1]).toEqual({
      outcome: "selected",
      result_count: 3,
      selected_rank: 2,
      query_count: 1,
      trip_id: "trip-1",
    });
    // No double report once the input clears itself.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 200));
    });
    expect(ended()).toHaveLength(1);
    expect(JSON.stringify(track.mock.calls)).not.toContain("Secret");
  });

  it("reports an existing-place pick as selected without a rank", async () => {
    mockAutocomplete.mockResolvedValue({ suggestions: [] });
    const onPickExisting = vi.fn();
    setup({
      existingLocations: [
        { id: "l1", name: "Parc Monceau", google_place_id: null },
      ],
      onPickExisting,
    });
    await userEvent.type(screen.getByRole("combobox"), "par");
    // The session starts once the query has actually been sent.
    await waitFor(() => expect(mockAutocomplete).toHaveBeenCalled());
    await userEvent.click(await screen.findByText("Parc Monceau"));
    await waitFor(() => expect(ended()).toHaveLength(1));
    expect(ended()[0][1]).toMatchObject({ outcome: "selected" });
    expect("selected_rank" in ended()[0][1]).toBe(false);
    expect(onPickExisting).toHaveBeenCalledWith("l1");
  });

  it("reports abandoned when the text is cleared", async () => {
    setup();
    const input = screen.getByRole("combobox");
    await userEvent.type(input, "par");
    await screen.findByText("Secret Place 1");
    await userEvent.clear(input);
    await waitFor(() => expect(ended()).toHaveLength(1));
    expect(ended()[0][1]).toMatchObject({
      outcome: "abandoned",
      result_count: 3,
      query_count: 1,
    });
  });

  it("reports no_results when closed over an empty list (Escape)", async () => {
    mockAutocomplete.mockResolvedValue({ suggestions: [] });
    setup();
    const input = screen.getByRole("combobox");
    await userEvent.type(input, "zzzz");
    await waitFor(() => expect(mockAutocomplete).toHaveBeenCalled());
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    await userEvent.type(input, "{Escape}");
    // Escape only closes an open dropdown; blur ends the session.
    await userEvent.tab();
    await waitFor(() => expect(ended()).toHaveLength(1), { timeout: 1000 });
    expect(ended()[0][1]).toMatchObject({
      outcome: "no_results",
      result_count: 0,
    });
  });

  it("reports abandoned on blur without a pick", async () => {
    setup();
    await userEvent.type(screen.getByRole("combobox"), "par");
    await screen.findByText("Secret Place 1");
    await userEvent.tab();
    await waitFor(() => expect(ended()).toHaveLength(1), { timeout: 1000 });
    expect(ended()[0][1]).toMatchObject({ outcome: "abandoned" });
  });

  it("records a pick from the reopened list after blur and refocus", async () => {
    setup();
    const input = screen.getByRole("combobox");
    await userEvent.type(input, "par");
    await screen.findByText("Secret Place 1");
    await userEvent.tab(); // blur
    await waitFor(() => expect(ended()).toHaveLength(1), { timeout: 1000 });
    expect(ended()[0][1]).toMatchObject({ outcome: "abandoned" });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 200)); // slow: well past 150 ms
    });
    await userEvent.click(input); // refocus reopens the list
    await userEvent.click(await screen.findByText("Secret Place 3"));
    await waitFor(() => expect(ended()).toHaveLength(2));
    expect(ended()[1][1]).toEqual({
      outcome: "selected",
      result_count: 3,
      selected_rank: 3,
      query_count: 0,
      trip_id: "trip-1",
    });
  });

  it("does not fire the blur timer after unmount", async () => {
    const { unmount } = setup();
    const input = screen.getByRole("combobox");
    await userEvent.type(input, "par");
    await screen.findByText("Secret Place 1");
    const spy = vi.spyOn(globalThis, "clearTimeout");
    await userEvent.tab();
    unmount(); // abandons once via the hook cleanup
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 250));
    });
    expect(ended()).toHaveLength(1);
  });

  it("reports abandoned on unmount", async () => {
    const { unmount } = setup();
    await userEvent.type(screen.getByRole("combobox"), "par");
    await screen.findByText("Secret Place 1");
    unmount();
    expect(ended()).toHaveLength(1);
    expect(ended()[0][1]).toMatchObject({ outcome: "abandoned" });
  });

  it("reports abandoned when free text is submitted instead of picked", async () => {
    setup();
    const input = screen.getByRole("combobox");
    await userEvent.type(input, "par");
    await screen.findByText("Secret Place 1");
    await userEvent.type(input, "{Enter}");
    await waitFor(() => expect(ended()).toHaveLength(1));
    expect(ended()[0][1]).toMatchObject({ outcome: "abandoned" });
  });

  it("does not report for a pasted Google Maps URL", async () => {
    setup();
    await userEvent.type(
      screen.getByRole("combobox"),
      "https://maps.app.goo.gl/abc{Enter}"
    );
    expect(ended()).toEqual([]);
    expect(mockAutocomplete).not.toHaveBeenCalled();
  });

  it("does not report in read-only mode", async () => {
    const { unmount } = setup({ readOnly: true });
    unmount();
    expect(ended()).toEqual([]);
  });
});
