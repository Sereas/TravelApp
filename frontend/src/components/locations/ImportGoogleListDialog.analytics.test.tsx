/// <reference types="vitest/globals" />
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const mockStream = vi.fn();
vi.mock("@/lib/api", () => ({
  api: {
    locations: {
      importGoogleListStream: (...a: unknown[]) => mockStream(...a),
    },
  },
}));
const track = vi.fn();
vi.mock("@/lib/analytics", () => ({ track: (...a: unknown[]) => track(...a) }));

import { ImportGoogleListDialog } from "./ImportGoogleListDialog";

const URL_TEXT = "https://maps.app.goo.gl/PRIVATELIST";

async function run(impl: (onEvent: (e: unknown) => void) => Promise<void>) {
  mockStream.mockImplementation(
    async (_t: string, _b: unknown, onEvent: (e: unknown) => void) =>
      impl(onEvent)
  );
  render(
    <ImportGoogleListDialog trigger={<button>Open</button>} tripId="t1" />
  );
  await userEvent.click(screen.getByRole("button", { name: /open/i }));
  await userEvent.type(
    screen.getByLabelText(/google maps list url/i),
    URL_TEXT
  );
  await userEvent.click(screen.getByRole("button", { name: /^import/i }));
}

beforeEach(() => vi.clearAllMocks());

describe("ImportGoogleListDialog analytics", () => {
  it("tracks started, then completed with counts and duration", async () => {
    await run(async (emit) => {
      emit({
        event: "complete",
        imported_count: 2,
        existing_count: 1,
        failed_count: 3,
        imported: [],
        existing: [],
        failed: [],
        quota_exhausted: true,
      });
    });
    await waitFor(() => expect(track).toHaveBeenCalledTimes(2));
    expect(track.mock.calls[0]).toEqual(["list_import_started"]);
    const [name, props] = track.mock.calls[1];
    expect(name).toBe("list_import_completed");
    expect(props).toMatchObject({
      imported_count: 2,
      existing_count: 1,
      failed_count: 3,
      quota_exhausted: true,
    });
    expect(typeof props.duration_ms).toBe("number");
    expect(JSON.stringify(track.mock.calls)).not.toContain("PRIVATELIST");
  });

  it("tracks quota_exhausted=false when the field is absent", async () => {
    await run(async (emit) => {
      emit({
        event: "complete",
        imported_count: 0,
        existing_count: 0,
        failed_count: 0,
        imported: [],
        existing: [],
        failed: [],
      });
    });
    await waitFor(() => expect(track).toHaveBeenCalledTimes(2));
    expect(track.mock.calls[1][1].quota_exhausted).toBe(false);
  });

  it("tracks list_import_failed for an SSE error event (without the message)", async () => {
    await run(async (emit) => {
      emit({ event: "error", message: "secret detail" });
    });
    await screen.findByText(/secret detail/);
    expect(track).toHaveBeenCalledWith("list_import_failed", {
      duration_ms: expect.any(Number),
    });
    expect(JSON.stringify(track.mock.calls)).not.toContain("secret detail");
  });

  it("tracks list_import_failed when the stream rejects", async () => {
    await run(async () => {
      throw new Error("network");
    });
    await screen.findByText(/network/);
    expect(track.mock.calls.map((c) => c[0])).toEqual([
      "list_import_started",
      "list_import_failed",
    ]);
  });
});
