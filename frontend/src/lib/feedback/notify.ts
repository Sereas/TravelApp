/**
 * The only way the app shows a toast. Imports `sonner` (with
 * `components/ui/toaster.tsx`; ESLint forbids it elsewhere). Components and
 * hooks call `notify.*` and never touch the library.
 *
 * Durations: success 4 s, error 10 s, undo 10 s. Our own timer in `ToastCard`
 * runs them (paused on hover and focus), so Sonner gets `Infinity`.
 */

import { createElement } from "react";
import { toast } from "sonner";
import { ToastCard, type ToastKind } from "@/components/ui/toaster";

export const SUCCESS_DURATION_MS = 4_000;
export const ERROR_DURATION_MS = 10_000;
export const UNDO_DURATION_MS = 10_000;

/** What an Undo toast can reverse. Branch B wires these up. */
export type UndoAction =
  | "remove_stop"
  | "delete_route"
  | "delete_plan"
  | "delete_place"
  | "clear_booking"
  | "reset_photo"
  | "schedule_place"
  | "move_stop";

export interface NotifyErrorOptions {
  /** Offer "Try again". Only pass where repeating the action is safe. */
  retry?: () => void;
}

export interface NotifyUndoOptions {
  /** Stable id: a new undo toast with the same id replaces the old one. */
  id: string;
  action: UndoAction;
  message: string;
  onUndo: () => void;
  /** The 10 s ran out: commit the change. */
  onExpire: () => void;
  /** The person closed the toast without undoing: commit the change. */
  onDismiss: () => void;
}

let nonce = 0;
/** The leave-callback of the toast currently shown for each stable id. */
const live = new Map<string, () => void>();

interface ShowExtra {
  id?: string;
  action?: { label: string; onClick: () => void };
  onExpire?: () => void;
  onDismiss?: () => void;
}

/**
 * Every way a toast can leave calls exactly one of: the action (Undo / Try
 * again), `onExpire` (timer), `onDismiss` (X, Escape, swipe, `notify.dismiss`,
 * or replaced by a newer toast with the same id). `settled` makes the first
 * one win; Sonner's own `onDismiss` fires after ours on every removal and is
 * ignored by it.
 */
function show(
  kind: ToastKind,
  message: string,
  durationMs: number,
  extra: ShowExtra = {}
): string | number {
  let settled = false;
  const once = (fn?: () => void) => () => {
    if (settled) return;
    settled = true;
    if (extra.id && live.get(extra.id) === dismissed) live.delete(extra.id);
    fn?.();
  };
  const dismissed = once(extra.onDismiss);

  if (extra.id) {
    // Replacing a toast: the old one leaves without Undo, so it is dismissed.
    live.get(extra.id)?.();
    live.set(extra.id, dismissed);
  }

  const key = ++nonce;
  return toast.custom(
    (id) =>
      createElement(ToastCard, {
        key, // new card per call, so a replacement restarts the timer
        id,
        kind,
        message,
        durationMs,
        action: extra.action && {
          label: extra.action.label,
          onClick: once(extra.action.onClick),
        },
        onExpire: once(extra.onExpire),
        onDismiss: dismissed,
      }),
    { id: extra.id, duration: Infinity, onDismiss: dismissed }
  );
}

export const notify = {
  success(message: string) {
    return show("success", message, SUCCESS_DURATION_MS);
  },
  error(message: string, options: NotifyErrorOptions = {}) {
    return show("error", message, ERROR_DURATION_MS, {
      action: options.retry
        ? { label: "Try again", onClick: options.retry }
        : undefined,
    });
  },
  undo({ id, message, onUndo, onExpire, onDismiss }: NotifyUndoOptions) {
    return show("info", message, UNDO_DURATION_MS, {
      id,
      action: { label: "Undo", onClick: onUndo },
      onExpire,
      onDismiss,
    });
  },
  dismiss(id?: string | number) {
    toast.dismiss(id);
  },
};
