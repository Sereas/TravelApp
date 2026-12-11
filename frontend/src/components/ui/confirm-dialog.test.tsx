import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";

function setup(onConfirm: () => Promise<void> | void) {
  render(
    <ConfirmDialog
      trigger={<button>open</button>}
      title="Revoke invite link?"
      description="This link will stop working."
      confirmLabel="Revoke invite link"
      pendingLabel="Revoking…"
      variant="destructive"
      onConfirm={onConfirm}
    />
  );
}

describe("ConfirmDialog", () => {
  it("labels the confirm button with the given verb and object", async () => {
    setup(vi.fn());
    await userEvent.click(screen.getByText("open"));
    expect(
      screen.getByRole("button", { name: "Revoke invite link" })
    ).toBeInTheDocument();
  });

  it("shows the pending label (not 'Deleting…') while confirming, and disables both buttons", async () => {
    let resolve!: () => void;
    const pending = new Promise<void>((r) => (resolve = r));
    setup(() => pending);
    await userEvent.click(screen.getByText("open"));
    await userEvent.click(
      screen.getByRole("button", { name: "Revoke invite link" })
    );
    const busy = await screen.findByRole("button", { name: "Revoking…" });
    expect(busy).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(screen.queryByText("Deleting…")).not.toBeInTheDocument();
    resolve();
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    );
  });

  it("keeps the dialog open when onConfirm rejects", async () => {
    setup(() => Promise.reject(new Error("nope")));
    await userEvent.click(screen.getByText("open"));
    await userEvent.click(
      screen.getByRole("button", { name: "Revoke invite link" })
    );
    expect(
      await screen.findByRole("button", { name: "Revoke invite link" })
    ).toBeEnabled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("falls back to a generic pending label when none is given", async () => {
    let resolve!: () => void;
    const pending = new Promise<void>((r) => (resolve = r));
    render(
      <ConfirmDialog
        trigger={<button>open</button>}
        title="t"
        description="d"
        confirmLabel="Remove member"
        onConfirm={() => pending}
      />
    );
    await userEvent.click(screen.getByText("open"));
    await userEvent.click(
      screen.getByRole("button", { name: "Remove member" })
    );
    expect(
      await screen.findByRole("button", { name: "Working…" })
    ).toBeDisabled();
    resolve();
  });
});
