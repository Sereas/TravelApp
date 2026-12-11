/**
 * Every way an undo toast can leave must call exactly one of
 * onUndo / onExpire / onDismiss, once.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { Toaster } from "@/components/ui/toaster";
import { notify } from "@/lib/feedback";

function setup(id = "life") {
  const cbs = { onUndo: vi.fn(), onExpire: vi.fn(), onDismiss: vi.fn() };
  render(<Toaster />);
  act(() => {
    notify.undo({ id, action: "remove_stop", message: "Removed", ...cbs });
  });
  return cbs;
}

function counts(c: ReturnType<typeof setup>) {
  return [c.onUndo, c.onExpire, c.onDismiss].map((f) => f.mock.calls.length);
}

async function settle(ms = 400) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe("toast lifecycle: exactly one outcome", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(async () => {
    vi.useRealTimers();
    act(() => notify.dismiss());
    await act(async () => {
      await new Promise((r) => setTimeout(r, 250));
    });
  });

  it("Undo click -> onUndo only", async () => {
    const c = setup();
    await settle(50);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await settle();
    expect(counts(c)).toEqual([1, 0, 0]);
  });

  it("timer -> onExpire only", async () => {
    const c = setup();
    await settle(10_500);
    expect(counts(c)).toEqual([0, 1, 0]);
  });

  it("X button -> onDismiss only", async () => {
    const c = setup();
    await settle(50);
    fireEvent.click(
      screen.getByRole("button", { name: "Dismiss notification" })
    );
    await settle();
    expect(counts(c)).toEqual([0, 0, 1]);
  });

  it("Sonner-side dismissal (notify.dismiss, swipe) -> onDismiss only", async () => {
    const c = setup();
    await settle(50);
    act(() => notify.dismiss("life"));
    await settle();
    expect(counts(c)).toEqual([0, 0, 1]);
    await settle(10_500);
    expect(counts(c)).toEqual([0, 0, 1]);
  });

  it("dismiss-all -> onDismiss once", async () => {
    const c = setup();
    await settle(50);
    act(() => notify.dismiss());
    await settle();
    expect(counts(c)).toEqual([0, 0, 1]);
  });

  it("replacing the toast with the same id ends the old one with onDismiss", async () => {
    const c = setup("dup");
    await settle(50);
    const next = { onUndo: vi.fn(), onExpire: vi.fn(), onDismiss: vi.fn() };
    act(() => {
      notify.undo({
        id: "dup",
        action: "remove_stop",
        message: "Again",
        ...next,
      });
    });
    await settle();
    expect(counts(c)).toEqual([0, 0, 1]);
    expect(next.onDismiss).not.toHaveBeenCalled();
  });

  it("pushing it past visibleToasts does not fire anything early", async () => {
    const c = setup("first");
    await settle(50);
    act(() => {
      for (const n of ["a", "b", "c", "d"]) notify.success(n);
    });
    await settle(1_000);
    expect(counts(c)).toEqual([0, 0, 0]);
    await settle(10_000);
    expect(counts(c)).toEqual([0, 1, 0]);
  });
});
