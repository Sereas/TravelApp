"use client";

/**
 * Toast surface. The ONLY components file that imports `sonner` (the other is
 * `lib/feedback/notify.ts`); everything else calls `notify.*` from
 * `@/lib/feedback`. Sonner supplies the queue, live region and stacking; the
 * look is ours: `ToastCard` is rendered through `toast.custom`, so every
 * colour, radius and shadow comes from the tokens in globals.css.
 *
 * Messages contain place names: the region carries `ph-mask` (hidden in
 * session replay) and `ph-no-capture` (skipped by autocapture).
 */

import * as React from "react";
import { Toaster as Sonner, toast } from "sonner";
import { CheckCircle2, Info, TriangleAlert, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type ToastKind = "success" | "error" | "info";

export interface ToastCardAction {
  label: string;
  onClick: () => void;
}

export interface ToastCardProps {
  id: string | number;
  kind: ToastKind;
  message: string;
  /** Visible time in ms; paused while hovered or focused. */
  durationMs: number;
  action?: ToastCardAction;
  /** The timer ran out. */
  onExpire?: () => void;
  /** The person closed it (X button or Escape). */
  onDismiss?: () => void;
}

const ICONS = {
  success: { Icon: CheckCircle2, className: "text-toast-action" },
  error: { Icon: TriangleAlert, className: "text-toast-destructive" },
  info: { Icon: Info, className: "text-toast-foreground/70" },
} as const;

/**
 * Sonner wraps each toast in a focusable `<li data-sonner-toast>`. Hover, focus
 * and Escape are listened for on that element (falling back to the card when
 * rendered outside Sonner) so the timer also pauses while the `<li>` itself has
 * focus, not only the buttons inside the card.
 */
function useToastHost(
  rootRef: React.RefObject<HTMLElement | null>,
  handlers: {
    onHover: (hovered: boolean) => void;
    onFocus: (focused: boolean) => void;
    onEscape: () => void;
  }
) {
  const handlersRef = React.useRef(handlers);
  React.useEffect(() => {
    handlersRef.current = handlers;
  });
  React.useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const host = root.closest<HTMLElement>("[data-sonner-toast]") ?? root;
    const enter = () => handlersRef.current.onHover(true);
    const leave = () => handlersRef.current.onHover(false);
    const focusIn = () => handlersRef.current.onFocus(true);
    const focusOut = (e: FocusEvent) => {
      if (!host.contains(e.relatedTarget as Node | null)) {
        handlersRef.current.onFocus(false);
      }
    };
    const keyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        handlersRef.current.onEscape();
      }
    };
    host.addEventListener("pointerenter", enter);
    host.addEventListener("pointerleave", leave);
    host.addEventListener("focusin", focusIn);
    host.addEventListener("focusout", focusOut);
    host.addEventListener("keydown", keyDown);
    return () => {
      host.removeEventListener("pointerenter", enter);
      host.removeEventListener("pointerleave", leave);
      host.removeEventListener("focusin", focusIn);
      host.removeEventListener("focusout", focusOut);
      host.removeEventListener("keydown", keyDown);
    };
  }, [rootRef]);
}

/**
 * One toast. To restart the timer for a replacement, mount a new card (give it
 * a new React `key`): `notify` does this on every call.
 */
export function ToastCard({
  id,
  kind,
  message,
  durationMs,
  action,
  onExpire,
  onDismiss,
}: ToastCardProps) {
  const rootRef = React.useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = React.useState(false);
  const [focused, setFocused] = React.useState(false);
  const paused = hovered || focused;
  const remaining = React.useRef(durationMs);
  const onExpireRef = React.useRef(onExpire);
  const onDismissRef = React.useRef(onDismiss);
  React.useEffect(() => {
    onExpireRef.current = onExpire;
    onDismissRef.current = onDismiss;
  });

  React.useEffect(() => {
    if (paused) return;
    const startedAt = Date.now();
    const timer = setTimeout(() => {
      onExpireRef.current?.();
      toast.dismiss(id);
    }, remaining.current);
    return () => {
      clearTimeout(timer);
      remaining.current = Math.max(
        0,
        remaining.current - (Date.now() - startedAt)
      );
    };
  }, [paused, id]);

  const dismiss = React.useCallback(() => {
    onDismissRef.current?.();
    toast.dismiss(id);
  }, [id]);

  useToastHost(rootRef, {
    onHover: setHovered,
    onFocus: setFocused,
    onEscape: dismiss,
  });

  const { Icon, className: iconClass } = ICONS[kind];

  return (
    <div
      ref={rootRef}
      role={kind === "error" ? "alert" : "status"}
      data-testid="toast-card"
      data-kind={kind}
      className="pointer-events-auto flex w-full items-center gap-3 rounded-lg bg-toast py-2 pl-4 pr-2 font-sans text-sm text-toast-foreground shadow-lg"
    >
      <Icon aria-hidden className={cn("size-4 shrink-0", iconClass)} />
      <p className="min-w-0 flex-1 break-words py-1">{message}</p>
      {action && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="touch-target h-8 shrink-0 px-2 font-semibold text-toast-action ring-offset-toast hover:bg-toast-foreground/10 hover:text-toast-action focus-visible:ring-toast-action"
          onClick={() => {
            action.onClick();
            toast.dismiss(id);
          }}
        >
          {action.label}
        </Button>
      )}
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label="Dismiss notification"
        className="touch-target size-8 shrink-0 text-toast-foreground/70 ring-offset-toast hover:bg-toast-foreground/10 hover:text-toast-foreground focus-visible:ring-toast-action"
        onClick={dismiss}
      >
        <X />
      </Button>
    </div>
  );
}

export function Toaster() {
  return (
    <Sonner
      position="bottom-center"
      visibleToasts={3}
      // Expanded, not a collapsed stack: our cards are `unstyled`, so a
      // collapsed stack can show text from the toasts behind the front one,
      // and clipping the <li> (overflow-hidden) would cut off the card shadow.
      // With at most three cards the extra height is small.
      expand
      offset={{ bottom: "calc(var(--safe-bottom) + 1rem)" }}
      mobileOffset={{ bottom: "calc(var(--safe-bottom) + 1rem)" }}
      className="ph-mask ph-no-capture"
      containerAriaLabel="Notifications"
      toastOptions={{ unstyled: true }}
    />
  );
}
