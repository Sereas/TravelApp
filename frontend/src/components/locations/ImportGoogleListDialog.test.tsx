/// <reference types="vitest/globals" />
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const mockStream = vi.fn();
vi.mock("@/lib/api", () => ({
  api: {
    locations: {
      importGoogleListStream: (...a: unknown[]) => mockStream(...a),
    },
  },
}));

import { ImportGoogleListDialog } from "./ImportGoogleListDialog";

async function runImport(complete: Record<string, unknown>) {
  mockStream.mockImplementation(
    async (_t: string, _b: unknown, onEvent: (e: unknown) => void) => {
      onEvent({ event: "complete", ...complete });
    }
  );
  render(
    <ImportGoogleListDialog trigger={<button>Open</button>} tripId="t1" />
  );
  await userEvent.click(screen.getByRole("button", { name: /open/i }));
  await userEvent.type(
    screen.getByLabelText(/google maps list url/i),
    "https://maps.app.goo.gl/abc"
  );
  await userEvent.click(screen.getByRole("button", { name: /^import/i }));
}

const base = {
  imported_count: 2,
  existing_count: 0,
  failed_count: 3,
  imported: [
    { name: "A", status: "imported", detail: null },
    { name: "B", status: "imported", detail: null },
  ],
  existing: [],
  failed: [],
};

describe("ImportGoogleListDialog completion", () => {
  beforeEach(() => vi.clearAllMocks());

  it("explains an early stop when the daily Google lookup limit was reached", async () => {
    await runImport({ ...base, quota_exhausted: true });
    const note = await screen.findByRole("status");
    expect(note).toHaveTextContent(/daily google lookup limit/i);
    expect(note).toHaveTextContent(/stopped early/i);
    expect(note).toHaveTextContent(/saved/i);
  });

  it("shows no limit message on a normal completion", async () => {
    await runImport({ ...base, quota_exhausted: false });
    await screen.findByText(/Imported \(2\)/);
    expect(screen.queryByText(/daily google lookup limit/i)).toBeNull();
  });

  it("shows no limit message when the field is absent", async () => {
    await runImport(base);
    await screen.findByText(/Imported \(2\)/);
    expect(screen.queryByText(/daily google lookup limit/i)).toBeNull();
  });
});
