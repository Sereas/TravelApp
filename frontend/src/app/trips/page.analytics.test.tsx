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
const notifyError = vi.fn();
vi.mock("@/lib/feedback", () => ({
  notify: { success: vi.fn(), error: (...a: unknown[]) => notifyError(...a) },
}));
const track = vi.fn();
vi.mock("@/lib/analytics", () => ({ track: (...a: unknown[]) => track(...a) }));

async function clickDelete() {
  render(<TripsPage />);
  await userEvent.click(await screen.findByLabelText("Delete Paris"));
  await userEvent.click(
    await screen.findByRole("button", { name: /^delete trip$/i })
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockList.mockResolvedValue([
    { id: "1", name: "Paris", start_date: null, end_date: null, role: "owner" },
  ]);
});

describe("TripsPage analytics", () => {
  it("tracks trip_deleted after the API resolves", async () => {
    mockDelete.mockResolvedValue(undefined);
    await clickDelete();
    await waitFor(() => expect(track).toHaveBeenCalledWith("trip_deleted"));
    expect(JSON.stringify(track.mock.calls)).not.toContain("Paris");
  });

  it("does not track when deletion fails", async () => {
    mockDelete.mockRejectedValue(new Error("nope"));
    await clickDelete();
    await waitFor(() => expect(notifyError).toHaveBeenCalled());
    expect(track).not.toHaveBeenCalled();
  });
});
