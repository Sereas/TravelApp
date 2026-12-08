/// <reference types="vitest/globals" />
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ItineraryDay } from "@/lib/api";
import { DateChangeDialog } from "./DateChangeDialog";

function makeDay(
  id: string,
  date: string,
  stops: number,
  city = "Paris"
): ItineraryDay {
  return {
    id,
    date,
    sort_order: 0,
    options: [
      {
        id: `${id}-opt`,
        option_index: 1,
        starting_city: null,
        locations: Array.from({ length: stops }, (_, i) => ({
          id: `${id}-ol-${i}`,
          location_id: `${id}-loc-${i}`,
          sort_order: i,
          time_period: "morning",
          location: { id: `${id}-loc-${i}`, name: `Stop ${i}`, city },
        })),
        routes: [],
      },
    ],
  } as unknown as ItineraryDay;
}

const days = [
  makeDay("d1", "2026-06-01", 2),
  makeDay("d2", "2026-06-02", 1, "Lyon"),
];

function setup(
  overrides: Partial<React.ComponentProps<typeof DateChangeDialog>> = {}
) {
  const onConfirm = vi.fn().mockResolvedValue(undefined);
  const onClose = vi.fn();
  render(
    <DateChangeDialog
      open
      onClose={onClose}
      onConfirm={onConfirm}
      orphanedDays={days}
      oldStart="2026-06-01"
      oldEnd="2026-06-15"
      newStart="2026-06-10"
      newEnd="2026-06-20"
      canShift={true}
      offsetDays={9}
      {...overrides}
    />
  );
  return { onConfirm, onClose };
}

describe("DateChangeDialog", () => {
  it("offers the shift option only when canShift is true", () => {
    setup({ canShift: true });
    expect(
      screen.getByRole("button", { name: /shift all days by \+9 days/i })
    ).toBeInTheDocument();
  });

  it("hides the shift option when canShift is false", () => {
    setup({ canShift: false });
    expect(
      screen.queryByRole("button", { name: /shift all days/i })
    ).not.toBeInTheDocument();
  });

  it("shift sends the offset", async () => {
    const { onConfirm } = setup();
    await userEvent.click(
      screen.getByRole("button", { name: /shift all days/i })
    );
    expect(onConfirm).toHaveBeenCalledWith({ action: "shift", offsetDays: 9 });
  });

  it("defaults content days to keep and sends per-day ids", async () => {
    const { onConfirm } = setup();
    await userEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(onConfirm).toHaveBeenCalledWith({
      action: "per_day",
      deleteDayIds: [],
      keepDayIds: ["d1", "d2"],
    });
  });

  it("sends the user's delete vs keep choices", async () => {
    const { onConfirm } = setup();
    // Two rows, each with Keep / Delete; flip the first row to Delete.
    await userEvent.click(screen.getAllByRole("button", { name: "Delete" })[0]);
    await userEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(onConfirm).toHaveBeenCalledWith({
      action: "per_day",
      deleteDayIds: ["d1"],
      keepDayIds: ["d2"],
    });
  });

  it("does not call onClose itself after a successful confirm", async () => {
    const { onConfirm, onClose } = setup();
    await userEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalled());
    expect(onClose).not.toHaveBeenCalled();
  });

  it("shows a visible alert when confirm fails and keeps choices", async () => {
    const onConfirm = vi
      .fn()
      .mockRejectedValueOnce(new Error("Server exploded"))
      .mockResolvedValue(undefined);
    const { onClose } = setup({ onConfirm });

    await userEvent.click(screen.getAllByRole("button", { name: "Delete" })[0]);
    await userEvent.click(screen.getByRole("button", { name: "Confirm" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Server exploded");
    expect(onClose).not.toHaveBeenCalled();
    // Dialog still open, buttons usable again
    expect(screen.getByRole("button", { name: "Confirm" })).toBeEnabled();

    // Retry keeps the same choices and clears the alert
    await userEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(2));
    expect(onConfirm).toHaveBeenLastCalledWith({
      action: "per_day",
      deleteDayIds: ["d1"],
      keepDayIds: ["d2"],
    });
    await waitFor(() =>
      expect(screen.queryByRole("alert")).not.toBeInTheDocument()
    );
  });

  it("shows an alert when a shift fails", async () => {
    const onConfirm = vi.fn().mockRejectedValue(new Error("Shift failed"));
    setup({ onConfirm });
    await userEvent.click(
      screen.getByRole("button", { name: /shift all days/i })
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("Shift failed");
  });

  it("disables buttons and shows progress while saving", async () => {
    let finish!: () => void;
    const onConfirm = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        })
    );
    setup({ onConfirm });
    await userEvent.click(screen.getByRole("button", { name: "Confirm" }));

    expect(screen.getByRole("button", { name: /saving/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(
      screen.getByRole("button", { name: /shift all days/i })
    ).toBeDisabled();
    finish();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Confirm" })).toBeEnabled()
    );
  });

  it("Cancel calls onClose", async () => {
    const { onClose } = setup();
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("copes with a trip that had no previous dates", () => {
    setup({ oldStart: null, oldEnd: null, canShift: false });
    expect(screen.getByText(/jun 10, 2026/i)).toBeInTheDocument();
  });
});
