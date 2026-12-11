import { toast } from "sonner";
import {
  ERROR_DURATION_MS,
  SUCCESS_DURATION_MS,
  UNDO_DURATION_MS,
  notify,
} from "@/lib/feedback";
import type { ToastCardProps } from "@/components/ui/toaster";

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), {
    custom: vi.fn(() => "toast-1"),
    dismiss: vi.fn(),
  }),
  Toaster: () => null,
}));

type CustomCall = [
  (id: string | number) => { props: ToastCardProps },
  { id?: string; duration?: number },
];

function lastCall(): { props: ToastCardProps; opts: CustomCall[1] } {
  const calls = vi.mocked(toast.custom).mock.calls as unknown as CustomCall[];
  const [render, opts] = calls[calls.length - 1];
  return { props: render("t").props, opts };
}

describe("notify", () => {
  beforeEach(() => vi.clearAllMocks());

  it("success: 4 s, success kind, no action, library timer disabled", () => {
    notify.success("Trip deleted");
    const { props, opts } = lastCall();
    expect(props).toMatchObject({
      kind: "success",
      message: "Trip deleted",
      durationMs: SUCCESS_DURATION_MS,
    });
    expect(SUCCESS_DURATION_MS).toBe(4_000);
    expect(props.action).toBeUndefined();
    expect(opts.duration).toBe(Infinity);
  });

  it("error: 10 s and no action without retry", () => {
    notify.error("Failed");
    const { props } = lastCall();
    expect(props.kind).toBe("error");
    expect(props.durationMs).toBe(ERROR_DURATION_MS);
    expect(ERROR_DURATION_MS).toBe(10_000);
    expect(props.action).toBeUndefined();
  });

  it("error with retry: adds a Try again action wired to retry", () => {
    const retry = vi.fn();
    notify.error("Failed", { retry });
    const { props } = lastCall();
    expect(props.action?.label).toBe("Try again");
    props.action?.onClick();
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("undo: 10 s, stable id, Undo action, forwards expire and dismiss", () => {
    const onUndo = vi.fn();
    const onExpire = vi.fn();
    const onDismiss = vi.fn();
    notify.undo({
      id: "remove_stop:abc",
      action: "remove_stop",
      message: "Removed",
      onUndo,
      onExpire,
      onDismiss,
    });
    const { props, opts } = lastCall();
    expect(opts.id).toBe("remove_stop:abc");
    expect(props.durationMs).toBe(UNDO_DURATION_MS);
    expect(props.action?.label).toBe("Undo");
    // Only the first way out counts: Undo, then a late expire/dismiss is ignored.
    props.action?.onClick();
    props.onExpire?.();
    props.onDismiss?.();
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(onExpire).not.toHaveBeenCalled();
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("dismiss forwards to the library", () => {
    notify.dismiss("x");
    expect(toast.dismiss).toHaveBeenCalledWith("x");
  });
});
