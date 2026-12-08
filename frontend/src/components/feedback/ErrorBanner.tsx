import { cn } from "@/lib/utils";

export interface ErrorBannerProps {
  message: string;
  className?: string;
  /** Must genuinely re-attempt the failed work (not just hide the banner). */
  onRetry?: () => void;
  /** Defaults to "Try again". */
  retryLabel?: string;
  /** Hides the banner without re-attempting anything. */
  onDismiss?: () => void;
  /** Defaults to "Dismiss". */
  dismissLabel?: string;
}

const actionClass =
  "text-sm font-medium underline underline-offset-4 hover:no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm";

export function ErrorBanner({
  message,
  className,
  onRetry,
  retryLabel = "Try again",
  onDismiss,
  dismissLabel = "Dismiss",
}: ErrorBannerProps) {
  return (
    <div
      role="alert"
      className={cn(
        "rounded-md border border-destructive/50 bg-destructive/10 px-4 py-3 text-sm text-destructive",
        className
      )}
    >
      <p>{message}</p>
      {(onRetry || onDismiss) && (
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
          {onRetry && (
            <button type="button" onClick={onRetry} className={actionClass}>
              {retryLabel}
            </button>
          )}
          {onDismiss && (
            <button type="button" onClick={onDismiss} className={actionClass}>
              {dismissLabel}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
