/// <reference types="vitest/globals" />
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import TripsPage from "./page";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

const mockList = vi.fn();
const mockDelete = vi.fn();
vi.mock("@/lib/api", () => ({
  api: {
    trips: {
      list: (...a: unknown[]) => mockList(...a),
      delete: (...a: unknown[]) => mockDelete(...a),
    },
  },
}));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

const notifySuccess = vi.fn();
const notifyError = vi.fn();
vi.mock("@/lib/feedback", () => ({
  notify: {
    success: (...a: unknown[]) => notifySuccess(...a),
    error: (...a: unknown[]) => notifyError(...a),
  },
}));

async function confirmDelete() {
  render(<TripsPage />);
  await userEvent.click(await screen.findByLabelText("Delete Paris"));
  await userEvent.click(
    await screen.findByRole("button", { name: "Delete trip" })
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockList.mockResolvedValue([
    { id: "1", name: "Paris", start_date: null, end_date: null, role: "owner" },
  ]);
});

describe("TripsPage delete trip feedback", () => {
  it("shows a success toast and removes the card after the confirm", async () => {
    mockDelete.mockResolvedValue(undefined);
    await confirmDelete();
    await waitFor(() =>
      expect(notifySuccess).toHaveBeenCalledWith("Trip deleted")
    );
    expect(mockDelete).toHaveBeenCalledWith("1");
    expect(notifyError).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.queryByText("Paris")).not.toBeInTheDocument()
    );
  });

  it("shows an error toast (no success toast) when deletion fails, and keeps the trip", async () => {
    mockDelete.mockRejectedValue(new Error("nope"));
    await confirmDelete();
    await waitFor(() => expect(notifyError).toHaveBeenCalledTimes(1));
    expect(notifyError.mock.calls[0][0]).toMatch(/could not delete/i);
    expect(notifySuccess).not.toHaveBeenCalled();
    expect(screen.getByText("Paris")).toBeInTheDocument();
  });

  it("does not delete or toast when the dialog is cancelled", async () => {
    render(<TripsPage />);
    await userEvent.click(await screen.findByLabelText("Delete Paris"));
    await userEvent.click(
      await screen.findByRole("button", { name: "Cancel" })
    );
    expect(mockDelete).not.toHaveBeenCalled();
    expect(notifySuccess).not.toHaveBeenCalled();
  });
});
