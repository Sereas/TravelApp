/// <reference types="vitest/globals" />
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CreateTripDialog } from "./CreateTripDialog";

const mockCreateTrip = vi.fn();
vi.mock("@/lib/api", () => ({
  api: { trips: { create: (...a: unknown[]) => mockCreateTrip(...a) } },
}));

const track = vi.fn();
vi.mock("@/lib/analytics", () => ({ track: (...a: unknown[]) => track(...a) }));

// Replace the calendar popover with plain buttons that pick fixed dates.
vi.mock("@/components/ui/date-picker", () => ({
  DatePicker: ({
    placeholder,
    onChange,
  }: {
    placeholder: string;
    onChange: (d: Date) => void;
  }) => (
    <button
      type="button"
      onClick={() =>
        onChange(
          placeholder === "Start date"
            ? new Date(2026, 5, 1)
            : new Date(2026, 5, 5)
        )
      }
    >
      pick {placeholder}
    </button>
  ),
}));

async function open() {
  render(
    <CreateTripDialog trigger={<button>Open</button>} onCreated={vi.fn()} />
  );
  await userEvent.click(screen.getByRole("button", { name: /^open$/i }));
  await userEvent.type(screen.getByLabelText(/trip name/i), "Secret Trip");
}
const submit = () =>
  userEvent.click(screen.getByRole("button", { name: /create trip/i }));

beforeEach(() => {
  vi.clearAllMocks();
  mockCreateTrip.mockResolvedValue({ id: "t1", name: "Secret Trip" });
});

describe("CreateTripDialog analytics", () => {
  it("tracks trip_created without dates", async () => {
    await open();
    await submit();
    await waitFor(() =>
      expect(track).toHaveBeenCalledWith("trip_created", {
        trip_id: "t1",
        has_dates: false,
      })
    );
  });

  it("tracks trip_created with a duration bucket, not exact days", async () => {
    await open();
    await userEvent.click(
      screen.getByRole("button", { name: /pick start date/i })
    );
    await userEvent.click(
      screen.getByRole("button", { name: /pick end date/i })
    );
    await submit();
    await waitFor(() =>
      expect(track).toHaveBeenCalledWith("trip_created", {
        trip_id: "t1",
        has_dates: true,
        duration_bucket: "4-7",
      })
    );
    expect(JSON.stringify(track.mock.calls)).not.toContain("Secret Trip");
    expect(JSON.stringify(track.mock.calls)).not.toContain("duration_days");
  });

  it("does not track when creation fails", async () => {
    mockCreateTrip.mockRejectedValue(new Error("x"));
    await open();
    await submit();
    await screen.findByText("x");
    expect(track).not.toHaveBeenCalled();
  });
});
