/**
 * A1 spike: how the toaster behaves while a Radix Dialog (modal) is open.
 *
 * Findings are asserted so a library upgrade that changes them fails loudly.
 */
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@/components/ui/sheet";
import { Toaster } from "@/components/ui/toaster";
import { notify } from "@/lib/feedback";

// jsdom does not load Tailwind, so `pointer-events-auto` on the card is not
// computed; the real-browser behaviour is covered by the class assertion below
// and by the visual check. `pointerEventsCheck: 0` skips user-event's check of
// the `pointer-events: none` Radix puts on <body>.
function renderWithDialog(onOpenChange = vi.fn()) {
  render(
    <>
      <Toaster />
      <Dialog open onOpenChange={onOpenChange}>
        <DialogContent>
          <DialogTitle>Edit</DialogTitle>
          <DialogDescription>Body</DialogDescription>
          <input aria-label="Name" />
        </DialogContent>
      </Dialog>
    </>
  );
  return onOpenChange;
}

describe("toaster while a modal is open", () => {
  afterEach(() => act(() => notify.dismiss()));

  it("clicking a toast action does not close the Dialog", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const retry = vi.fn();
    const onOpenChange = renderWithDialog();
    act(() => {
      notify.error("Could not save", { retry });
    });
    const btn = await screen.findByRole("button", { name: "Try again" });
    await user.click(btn);
    expect(retry).toHaveBeenCalledTimes(1);
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it("the card opts back in to pointer events under the modal's body lock", async () => {
    renderWithDialog();
    act(() => {
      notify.success("Saved");
    });
    expect(await screen.findByTestId("toast-card")).toHaveClass(
      "pointer-events-auto"
    );
  });

  it("clicking the toast body does not close the Dialog", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onOpenChange = renderWithDialog();
    act(() => {
      notify.success("Saved");
    });
    await user.click(await screen.findByText("Saved"));
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it("still closes the Dialog on a click elsewhere outside it", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onOpenChange = vi.fn();
    render(
      <>
        <button>outside</button>
        <Dialog open onOpenChange={onOpenChange}>
          <DialogContent>
            <DialogTitle>Edit</DialogTitle>
            <DialogDescription>Body</DialogDescription>
          </DialogContent>
        </Dialog>
      </>
    );
    // pointer-events:none on body is not enforced by jsdom; click the overlay.
    const overlay = document.querySelector("[data-state=open].fixed.inset-0");
    await user.click(overlay as Element);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("a Sheet is guarded the same way", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onOpenChange = vi.fn();
    render(
      <>
        <Toaster />
        <Sheet open onOpenChange={onOpenChange}>
          <SheetContent>
            <SheetTitle>Sheet</SheetTitle>
            <SheetDescription>Body</SheetDescription>
          </SheetContent>
        </Sheet>
      </>
    );
    act(() => {
      notify.success("Saved");
    });
    await user.click(await screen.findByText("Saved"));
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it("focus does not ping-pong between the toast and the dialog", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderWithDialog();
    act(() => {
      notify.error("Could not save", { retry: vi.fn() });
    });
    const btn = await screen.findByRole("button", { name: "Try again" });
    const focusSpy = vi.fn();
    document.addEventListener("focusin", focusSpy);
    await user.click(btn);
    await new Promise((r) => setTimeout(r, 50));
    document.removeEventListener("focusin", focusSpy);
    expect(focusSpy.mock.calls.length).toBeLessThan(5);
  });

  it("Dialog's hideOthers does NOT aria-hide the toaster region (it is a live region), so toasts stay announced", async () => {
    renderWithDialog();
    act(() => {
      notify.success("Saved");
    });
    await screen.findByText("Saved");
    const region = document.querySelector("section[aria-label^=Notifications]");
    expect(region).not.toBeNull();
    expect(region).not.toHaveAttribute("aria-hidden", "true");
    expect(region).toHaveAttribute("aria-live", "polite");
  });
});
