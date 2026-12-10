"use client";

import { useState, useRef, useEffect, useCallback } from "react";
import type { TripMember } from "@/lib/api/types";
import { cn } from "@/lib/utils";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Plus, X, UserPlus, Check } from "lucide-react";

/* ------------------------------------------------------------------ */
/*  Types                                                              */
/* ------------------------------------------------------------------ */

export interface PartyMemberEntry {
  member_id: string | null;
  name: string;
}

export interface PartyMemberPickerProps {
  selected: PartyMemberEntry[];
  tripMembers: TripMember[];
  onChange: (members: PartyMemberEntry[]) => void;
  disabled?: boolean;
  /** Render avatar circles instead of text chips. More compact and visual. */
  avatarMode?: boolean;
}

/* ------------------------------------------------------------------ */
/*  Helpers                                                            */
/* ------------------------------------------------------------------ */

/** Extract the name part before @ from an email, or return the full string. */
function displayName(email: string | null): string {
  if (!email) return "Unknown";
  const atIdx = email.indexOf("@");
  return atIdx > 0 ? email.slice(0, atIdx) : email;
}

/* ------------------------------------------------------------------ */
/*  Component                                                          */
/* ------------------------------------------------------------------ */

/** Get initials (first letter of first + last word, or first two letters). */
function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }
  return name.slice(0, 2).toUpperCase();
}

/** Deterministic color from name string. */
// Values: the `--avatar-N-*` tokens in globals.css.
const AVATAR_COLORS = [
  "bg-avatar-1-bg text-avatar-1-text border-avatar-1-border",
  "bg-avatar-2-bg text-avatar-2-text border-avatar-2-border",
  "bg-avatar-3-bg text-avatar-3-text border-avatar-3-border",
  "bg-avatar-4-bg text-avatar-4-text border-avatar-4-border",
  "bg-avatar-5-bg text-avatar-5-text border-avatar-5-border",
  "bg-avatar-6-bg text-avatar-6-text border-avatar-6-border",
  "bg-avatar-7-bg text-avatar-7-text border-avatar-7-border",
  "bg-avatar-8-bg text-avatar-8-text border-avatar-8-border",
] as const;

function avatarColor(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = name.charCodeAt(i) + ((hash << 5) - hash);
  }
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
}

export function PartyMemberPicker({
  selected,
  tripMembers,
  onChange,
  disabled = false,
  avatarMode = false,
}: PartyMemberPickerProps) {
  const [open, setOpen] = useState(false);
  const [guestName, setGuestName] = useState("");
  const guestInputRef = useRef<HTMLInputElement>(null);

  // Local set of selected member IDs — decoupled from parent props so that
  // toggling a member doesn't cause a parent re-render that could reset
  // the Popover's open state (AP-006 fix).
  const [localSelectedIds, setLocalSelectedIds] = useState<Set<string>>(
    () => new Set(selected.filter((s) => s.member_id).map((s) => s.member_id!))
  );

  // Sync local state when the `selected` prop changes from outside
  // (e.g. different booking loaded).
  useEffect(() => {
    setLocalSelectedIds(
      new Set(selected.filter((s) => s.member_id).map((s) => s.member_id!))
    );
  }, [selected]);

  // Focus the guest input when popover opens
  useEffect(() => {
    if (open) {
      // Small delay to let the popover render
      const t = setTimeout(() => guestInputRef.current?.focus(), 50);
      return () => clearTimeout(t);
    }
  }, [open]);

  const toggleMember = useCallback(
    (member: TripMember) => {
      const name = displayName(member.email);
      setLocalSelectedIds((prev) => {
        const next = new Set(prev);
        let newSelected: PartyMemberEntry[];
        if (next.has(member.id)) {
          next.delete(member.id);
          newSelected = selected.filter((s) => s.member_id !== member.id);
        } else {
          next.add(member.id);
          newSelected = [...selected, { member_id: member.id, name }];
        }
        // Fire onChange async-ish so local state update is committed first
        // This prevents the parent re-render from resetting popover state.
        onChange(newSelected);
        return next;
      });
    },
    [selected, onChange]
  );

  const addGuest = useCallback(() => {
    const trimmed = guestName.trim();
    if (!trimmed) return;
    // Avoid duplicates by name
    if (selected.some((s) => !s.member_id && s.name === trimmed)) return;
    onChange([...selected, { member_id: null, name: trimmed }]);
    setGuestName("");
  }, [guestName, selected, onChange]);

  const removeMember = useCallback(
    (index: number) => {
      const entry = selected[index];
      if (entry?.member_id) {
        setLocalSelectedIds((prev) => {
          const next = new Set(prev);
          next.delete(entry.member_id!);
          return next;
        });
      }
      onChange(selected.filter((_, i) => i !== index));
    },
    [selected, onChange]
  );

  /* Shared popover content — uses localSelectedIds instead of recomputing
     from `selected` prop so toggling doesn't depend on parent re-render. */
  const popoverContent = (
    <PopoverContent
      align="start"
      className="w-[min(16rem,calc(100vw-2rem))] p-0"
      onOpenAutoFocus={(e) => e.preventDefault()}
    >
      {/* Trip members — styled toggle rows (AP-006 fix) */}
      {tripMembers.length > 0 && (
        <div className="p-2">
          <p className="mb-1.5 px-1 text-3xs font-medium uppercase tracking-wider text-muted-foreground">
            Trip members
          </p>
          <div className="space-y-0.5">
            {tripMembers.map((member) => {
              const checked = localSelectedIds.has(member.id);
              const name = displayName(member.email);
              return (
                <button
                  key={member.id}
                  type="button"
                  onClick={() => toggleMember(member)}
                  className={cn(
                    "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors",
                    checked
                      ? "bg-brand/10 text-foreground"
                      : "text-muted-foreground hover:bg-muted/60"
                  )}
                >
                  <span
                    className={cn(
                      "flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-4xs font-semibold",
                      avatarColor(name)
                    )}
                  >
                    {getInitials(name)}
                  </span>
                  <span className="ph-mask min-w-0 flex-1 truncate text-xs">
                    {name}
                  </span>
                  {checked && (
                    <Check size={12} className="shrink-0 text-brand" />
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Divider */}
      {tripMembers.length > 0 && <div className="border-t border-border/40" />}

      {/* Guest input */}
      <div className="p-2">
        <p className="mb-1.5 px-1 text-3xs font-medium uppercase tracking-wider text-muted-foreground">
          Add guest
        </p>
        <div className="flex items-center gap-1.5">
          <div className="relative flex-1">
            <UserPlus
              size={12}
              className="absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground/40"
            />
            <input
              ref={guestInputRef}
              type="text"
              value={guestName}
              onChange={(e) => setGuestName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addGuest();
                }
              }}
              placeholder="Guest name"
              className="h-7 w-full rounded-md border border-border/60 bg-background pl-7 pr-2 text-xs text-foreground placeholder:text-muted-foreground/50 focus:border-brand/40 focus:outline-none focus:ring-1 focus:ring-brand/20"
            />
          </div>
          <button
            type="button"
            onClick={addGuest}
            disabled={!guestName.trim()}
            className="h-7 shrink-0 rounded-md bg-primary px-2.5 text-2xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-40"
          >
            Add
          </button>
        </div>
      </div>
    </PopoverContent>
  );

  /* ---- Avatar mode: named chips with initials circle + name (AP-005 fix) ---- */
  if (avatarMode) {
    return (
      <div className="flex flex-wrap items-center gap-1">
        {selected.map((entry, idx) => (
          <span
            key={entry.member_id ?? `guest-${idx}`}
            className={cn(
              "group/avatar relative inline-flex items-center gap-1 rounded-full border py-0.5 pl-0.5 pr-2 text-2xs",
              avatarColor(entry.name)
            )}
          >
            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-inherit text-4xs font-semibold">
              {getInitials(entry.name)}
            </span>
            <span className="ph-mask max-w-[72px] truncate">{entry.name}</span>
            {!disabled && (
              <button
                type="button"
                onClick={() => removeMember(idx)}
                className={cn(
                  "touch-target -mr-1 shrink-0 rounded-full p-0.5 transition-opacity duration-150",
                  "opacity-0 pointer-events-none",
                  "hover-hover:group-hover/avatar:opacity-100 hover-hover:group-hover/avatar:pointer-events-auto",
                  "hover-none:opacity-100 hover-none:pointer-events-auto"
                )}
                aria-label={`Remove ${entry.name}`}
              >
                <X size={9} />
              </button>
            )}
          </span>
        ))}

        {/* Add button */}
        {!disabled && (
          <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
              <button
                type="button"
                className={cn(
                  "flex h-6 w-6 items-center justify-center rounded-full border border-dashed border-border/60 text-muted-foreground/50 transition-colors",
                  "hover:border-primary/30 hover:bg-muted/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                )}
                aria-label="Add party member"
              >
                <Plus size={11} />
              </button>
            </PopoverTrigger>
            {popoverContent}
          </Popover>
        )}
      </div>
    );
  }

  /* ---- Default mode: text chips ---- */
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {/* Selected member chips */}
      {selected.map((entry, idx) => (
        <span
          key={entry.member_id ?? `guest-${idx}`}
          className={cn(
            "inline-flex items-center gap-1 rounded-full border border-border/50 bg-muted/60 px-2 py-0.5 text-xs text-foreground",
            !entry.member_id && "border-dashed"
          )}
        >
          <span className="ph-mask max-w-[120px] truncate">{entry.name}</span>
          {!disabled && (
            <button
              type="button"
              onClick={() => removeMember(idx)}
              className="shrink-0 rounded-full p-0.5 text-muted-foreground/50 transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              aria-label={`Remove ${entry.name}`}
            >
              <X size={10} />
            </button>
          )}
        </span>
      ))}

      {/* Add button + popover */}
      {!disabled && (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded-full border border-dashed border-border/60 px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:border-primary/30 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              aria-label="Add party member"
            >
              <Plus size={10} />
              Add
            </button>
          </PopoverTrigger>
          {popoverContent}
        </Popover>
      )}

      {/* Party size indicator (only if there are members) */}
      {selected.length > 0 && (
        <span className="text-3xs text-muted-foreground/60">
          {selected.length} {selected.length === 1 ? "person" : "people"}
        </span>
      )}
    </div>
  );
}
