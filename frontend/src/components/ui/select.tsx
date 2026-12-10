"use client";

import * as React from "react";
import * as SelectPrimitive from "@radix-ui/react-select";
import { Check, ChevronDown } from "lucide-react";

import { cn } from "@/lib/utils";

const Select = SelectPrimitive.Root;

const SelectGroup = SelectPrimitive.Group;

const SelectValue = SelectPrimitive.Value;

const SelectTrigger = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.Trigger>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.Trigger>
>(({ className, children, ...props }, ref) => (
  <SelectPrimitive.Trigger
    ref={ref}
    className={cn(
      "flex h-10 w-full min-w-0 items-center justify-between gap-2 rounded-md border border-input bg-background px-3 text-left text-sm text-foreground ring-offset-background transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 data-[placeholder]:text-muted-foreground",
      className
    )}
    {...props}
  >
    {children}
    <SelectPrimitive.Icon asChild>
      <ChevronDown
        size={14}
        aria-hidden="true"
        className="shrink-0 text-muted-foreground"
      />
    </SelectPrimitive.Icon>
  </SelectPrimitive.Trigger>
));
SelectTrigger.displayName = SelectPrimitive.Trigger.displayName;

const SelectContent = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.Content>
>(({ className, children, position = "popper", ...props }, ref) => (
  <SelectPrimitive.Portal>
    <SelectPrimitive.Content
      ref={ref}
      position={position}
      sideOffset={position === "popper" ? 4 : undefined}
      className={cn(
        // Mirrors DropdownMenuContent. At least as wide as the trigger, and
        // wider when an option needs it, so option labels are never cut.
        "relative z-50 max-h-[min(20rem,var(--radix-select-content-available-height))] min-w-[var(--radix-select-trigger-width)] overflow-hidden rounded-md border bg-popover text-popover-foreground shadow-md ease-out data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=top]:slide-in-from-bottom-2 origin-[--radix-select-content-transform-origin]",
        className
      )}
      {...props}
    >
      <SelectPrimitive.Viewport className="p-1">
        {children}
      </SelectPrimitive.Viewport>
    </SelectPrimitive.Content>
  </SelectPrimitive.Portal>
));
SelectContent.displayName = SelectPrimitive.Content.displayName;

const SelectItem = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.Item>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.Item>
>(({ className, children, ...props }, ref) => (
  <SelectPrimitive.Item
    ref={ref}
    className={cn(
      "relative flex cursor-pointer select-none items-center whitespace-nowrap rounded-lg py-1.5 pl-8 pr-2.5 text-sm outline-none transition-colors focus:bg-muted focus:text-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50",
      className
    )}
    {...props}
  >
    <span className="absolute left-2.5 flex h-3.5 w-3.5 items-center justify-center">
      <SelectPrimitive.ItemIndicator>
        <Check className="h-3.5 w-3.5" />
      </SelectPrimitive.ItemIndicator>
    </span>
    <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
  </SelectPrimitive.Item>
));
SelectItem.displayName = SelectPrimitive.Item.displayName;

/* ── SelectField: the common single-select ───────────────────────────── */

export interface SelectOption {
  value: string;
  label: string;
}

// Radix reserves `""` for "no value", so an option whose value is "" (e.g.
// a "None" category) is mapped to this sentinel and back.
const EMPTY_VALUE = "__empty__";
const toRadix = (v: string) => (v === "" ? EMPTY_VALUE : v);
const fromRadix = (v: string) => (v === EMPTY_VALUE ? "" : v);

export interface SelectFieldProps {
  /** Pair with `<label htmlFor={id}>` for the accessible name. */
  id?: string;
  value: string;
  options: readonly SelectOption[];
  onValueChange: (value: string) => void;
  /** Classes for the trigger (size, shape, surface). */
  className?: string;
  /** Optional icon shown at the start of the trigger. */
  icon?: React.ReactNode;
  placeholder?: string;
  disabled?: boolean;
  "aria-label"?: string;
}

/**
 * A labelled single-select built on Radix Select.
 *
 * Long labels are never cut silently: invisible copies of every option label
 * give the trigger the width of the longest one wherever the layout lets it
 * grow; when it can't, the value is truncated with an ellipsis and the full
 * label is in the trigger's `title`.
 */
function SelectField({
  id,
  value,
  options,
  onValueChange,
  className,
  icon,
  placeholder,
  disabled,
  "aria-label": ariaLabel,
}: SelectFieldProps) {
  const selected = options.find((o) => o.value === value);
  // A stored value that is no longer an option (e.g. a retired category)
  // still shows, as placeholder text, rather than an empty trigger.
  const fallback = !selected && value ? value : undefined;
  return (
    <Select
      value={selected ? toRadix(value) : ""}
      onValueChange={(v) => onValueChange(fromRadix(v))}
      disabled={disabled}
    >
      <SelectTrigger
        id={id}
        aria-label={ariaLabel}
        title={selected?.label ?? fallback}
        className={className}
      >
        {icon}
        <span className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)] overflow-hidden">
          <span
            data-select-value
            className="col-start-1 row-start-1 block truncate"
          >
            <SelectValue placeholder={fallback ?? placeholder} />
          </span>
          {options.map((o) => (
            <span
              key={o.value}
              aria-hidden="true"
              className="invisible col-start-1 row-start-1 h-0 whitespace-nowrap"
            >
              {o.label}
            </span>
          ))}
        </span>
      </SelectTrigger>
      <SelectContent>
        {options.map((o) => (
          <SelectItem key={o.value} value={toRadix(o.value)}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export {
  Select,
  SelectGroup,
  SelectValue,
  SelectTrigger,
  SelectContent,
  SelectItem,
  SelectField,
};
