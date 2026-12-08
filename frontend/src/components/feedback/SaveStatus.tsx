import { cn } from "@/lib/utils";

export type SaveState = "idle" | "saving" | "saved" | "error";

export interface SaveStatusProps {
  status: SaveState;
  /** Error text shown after "Not saved". */
  message?: string;
  onRetry?: () => void;
  onDismiss?: () => void;
  className?: string;
}

const buttonClass =
  "font-medium underline underline-offset-2 hover:no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm";

/**
 * Inline save feedback. Callers own the timing (e.g. returning to "idle"
 * after "Saved"). Error uses role="alert" so it is announced; the other
 * states use a polite status region.
 */
export function SaveStatus({
  status,
  message,
  onRetry,
  onDismiss,
  className,
}: SaveStatusProps) {
  if (status === "idle") return null;

  if (status === "error") {
    return (
      <span
        role="alert"
        aria-live="polite"
        className={cn(
          "inline-flex flex-wrap items-center gap-x-2 text-xs text-destructive",
          className
        )}
      >
        <span>
          <span className="font-medium">Not saved</span>
          {message ? <> — {message}</> : null}
        </span>
        {onRetry && (
          <button type="button" onClick={onRetry} className={buttonClass}>
            Retry
          </button>
        )}
        {onDismiss && (
          <button type="button" onClick={onDismiss} className={buttonClass}>
            Dismiss
          </button>
        )}
      </span>
    );
  }

  return (
    <span
      role="status"
      aria-live="polite"
      className={cn(
        "text-xs text-muted-foreground",
        status === "saving" && "motion-safe:animate-pulse",
        className
      )}
    >
      {status === "saving" ? "Saving…" : "Saved"}
    </span>
  );
}
