import { cn } from "@/lib/utils";

interface ProgressProps {
  value: number;
  className?: string;
  /** Accessible name for the progress bar. */
  label?: string;
  /** Human-readable value announced instead of the raw percentage. */
  valueText?: string;
}

export function Progress({
  value,
  className,
  label = "Progress",
  valueText,
}: ProgressProps) {
  const clamped = Math.max(0, Math.min(100, value));
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={clamped}
      aria-valuetext={valueText}
      className={cn(
        "relative h-2 w-full overflow-hidden rounded-full bg-muted",
        className
      )}
    >
      <div
        className="h-full rounded-full bg-brand transition-all duration-500 ease-out"
        style={{ width: `${clamped}%` }}
      />
    </div>
  );
}
