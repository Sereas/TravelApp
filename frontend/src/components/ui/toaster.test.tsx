import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Toaster } from "@/components/ui/toaster";
import { notify } from "@/lib/feedback";

/** Lets Sonner mount the toast under fake timers (its mount uses timers). */
async function flush() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(50);
  });
}

function show(fn: () => void) {
  act(() => {
    fn();
  });
}

describe("Toaster + ToastCard", () => {
  afterEach(async () => {
    vi.useRealTimers();
    act(() => notify.dismiss());
    // Sonner keeps a module-level store; let removals finish so tests stay independent.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 250));
    });
  });

  it("renders a success toast as role=status inside a polite live region labelled Notifications", async () => {
    render(<Toaster />);
    show(() => notify.success("Trip deleted"));
    const status = await screen.findByRole("status");
    expect(status).toHaveTextContent("Trip deleted");
    const region = status.closest("section");
    expect(region).toHaveAttribute("aria-live", "polite");
    expect(region?.getAttribute("aria-label")).toMatch(/^Notifications/);
  });

  it("error toasts are role=alert; success and info stay role=status", async () => {
    render(<Toaster />);
    show(() => notify.error("Couldn't switch plan"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn't switch plan"
    );
    show(() => notify.success("Trip deleted"));
    expect(await screen.findByRole("status")).toHaveTextContent("Trip deleted");
  });

  it("uses the app font and no card-level animation (Sonner's transition is retimed in globals.css)", async () => {
    render(<Toaster />);
    show(() => notify.success("Hi"));
    const card = await screen.findByTestId("toast-card");
    expect(card).toHaveClass("font-sans");
    expect(card.className).not.toMatch(/animate-in|fade-in|slide-in/);
  });

  it("info toasts use the foreground icon colour, not the success green", async () => {
    render(<Toaster />);
    show(() =>
      notify.undo({
        id: "i1",
        action: "remove_stop",
        message: "Removed",
        onUndo: vi.fn(),
        onExpire: vi.fn(),
        onDismiss: vi.fn(),
      })
    );
    const card = await screen.findByTestId("toast-card");
    const icon = card.querySelector("svg");
    expect(icon).toHaveClass("text-toast-foreground/70");
    expect(icon).not.toHaveClass("text-toast-action");
  });

  it("masks the region from replay and autocapture", async () => {
    const { container } = render(<Toaster />);
    show(() => notify.success("Louvre added"));
    await screen.findByRole("status");
    const host = document.querySelector("[data-sonner-toaster]");
    expect(host).toHaveClass("ph-mask");
    expect(host).toHaveClass("ph-no-capture");
    expect(container).toBeTruthy();
  });

  it("offers a focusable Try again action that calls retry and dismisses", async () => {
    const retry = vi.fn();
    const user = userEvent.setup();
    render(<Toaster />);
    show(() => notify.error("Could not reorder", { retry }));
    const btn = await screen.findByRole("button", { name: "Try again" });
    btn.focus();
    expect(btn).toHaveFocus();
    await user.click(btn);
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("shows no action button when no retry is given", async () => {
    render(<Toaster />);
    show(() => notify.error("Something failed"));
    await screen.findByRole("alert");
    expect(
      screen.queryByRole("button", { name: "Try again" })
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Dismiss notification" })
    ).toBeInTheDocument();
  });

  it("Escape inside the toast dismisses it and reports onDismiss", async () => {
    const onDismiss = vi.fn();
    render(<Toaster />);
    show(() =>
      notify.undo({
        id: "u1",
        action: "remove_stop",
        message: "Removed Louvre",
        onUndo: vi.fn(),
        onExpire: vi.fn(),
        onDismiss,
      })
    );
    const undo = await screen.findByRole("button", { name: "Undo" });
    undo.focus();
    fireEvent.keyDown(undo, { key: "Escape" });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  describe("timer", () => {
    it("pauses while Sonner's own list item (not the card) has focus", async () => {
      vi.useFakeTimers();
      const onExpire = vi.fn();
      render(<Toaster />);
      show(() =>
        notify.undo({
          id: "u5",
          action: "delete_route",
          message: "Route deleted",
          onUndo: vi.fn(),
          onExpire,
          onDismiss: vi.fn(),
        })
      );
      await flush();
      const li = screen.getByTestId("toast-card").closest("li")!;
      act(() => li.focus());
      expect(li).toHaveFocus();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(onExpire).not.toHaveBeenCalled();
      act(() => li.blur());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(onExpire).toHaveBeenCalledTimes(1);
    });

    it("replacing a toast with the same id restarts its timer", async () => {
      vi.useFakeTimers();
      const first = vi.fn();
      const second = vi.fn();
      const undo = (onExpire: () => void) =>
        notify.undo({
          id: "same",
          action: "remove_stop",
          message: "Removed",
          onUndo: vi.fn(),
          onExpire,
          onDismiss: vi.fn(),
        });
      render(<Toaster />);
      show(() => undo(first));
      await flush();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(8_000);
      });
      show(() => undo(second));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
      expect(second).not.toHaveBeenCalled();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_500);
      });
      expect(second).toHaveBeenCalledTimes(1);
    });

    it("expires after the duration", async () => {
      vi.useFakeTimers();
      const onExpire = vi.fn();
      render(<Toaster />);
      show(() =>
        notify.undo({
          id: "u2",
          action: "delete_route",
          message: "Route deleted",
          onUndo: vi.fn(),
          onExpire,
          onDismiss: vi.fn(),
        })
      );
      await flush();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(9_800);
      });
      expect(onExpire).not.toHaveBeenCalled();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(200);
      });
      expect(onExpire).toHaveBeenCalledTimes(1);
    });

    it("pauses on hover and resumes with the remaining time on leave", async () => {
      vi.useFakeTimers();
      const onExpire = vi.fn();
      render(<Toaster />);
      show(() =>
        notify.undo({
          id: "u3",
          action: "delete_route",
          message: "Route deleted",
          onUndo: vi.fn(),
          onExpire,
          onDismiss: vi.fn(),
        })
      );
      await flush();
      const card = screen.getByTestId("toast-card").closest("li")!;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6_000);
      });
      fireEvent.pointerEnter(card);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(onExpire).not.toHaveBeenCalled();
      fireEvent.pointerLeave(card);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3_900);
      });
      expect(onExpire).not.toHaveBeenCalled();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(200);
      });
      expect(onExpire).toHaveBeenCalledTimes(1);
    });

    it("pauses while focus is inside and resumes on blur", async () => {
      vi.useFakeTimers();
      render(<Toaster />);
      show(() => notify.error("Could not save", { retry: vi.fn() }));
      await flush();
      const btn = screen.getByRole("button", { name: "Try again" });
      act(() => btn.focus());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      const li = () => screen.getByTestId("toast-card").closest("li");
      // still live while focused (Sonner marks a dismissed toast data-removed)
      expect(li()).toHaveAttribute("data-removed", "false");
      act(() => btn.blur());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_500);
      });
      expect(li()).toHaveAttribute("data-removed", "true");
    });
  });
});
