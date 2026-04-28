"use client";

import { useState, useRef, useEffect, useCallback } from "react";
import type { TripMember } from "@/lib/api/types";
import { cn } from "@/lib/utils";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Plus, X, UserPlus } from "lucide-react";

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

export function PartyMemberPicker({
  selected,
  tripMembers,
  onChange,
  disabled = false,
}: PartyMemberPickerProps) {
  const [open, setOpen] = useState(false);
  const [guestName, setGuestName] = useState("");
  const guestInputRef = useRef<HTMLInputElement>(null);

  // Focus the guest input when popover opens
  useEffect(() => {
    if (open) {
      // Small delay to let the popover render
      const t = setTimeout(() => guestInputRef.current?.focus(), 50);
      return () => clearTimeout(t);
    }
  }, [open]);

  const selectedMemberIds = new Set(
    selected.filter((s) => s.member_id).map((s) => s.member_id!)
  );

  const toggleMember = useCallback(
    (member: TripMember) => {
      if (selectedMemberIds.has(member.id)) {
        onChange(selected.filter((s) => s.member_id !== member.id));
      } else {
        onChange([
          ...selected,
          { member_id: member.id, name: displayName(member.email) },
        ]);
      }
    },
    [selected, selectedMemberIds, onChange]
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
      onChange(selected.filter((_, i) => i !== index));
    },
    [selected, onChange]
  );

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
          <span className="max-w-[120px] truncate">{entry.name}</span>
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
          <PopoverContent
            align="start"
            className="w-[min(16rem,calc(100vw-2rem))] p-0"
          >
            {/* Trip members */}
            {tripMembers.length > 0 && (
              <div className="p-2">
                <p className="mb-1.5 px-1 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                  Trip members
                </p>
                <div className="space-y-0.5">
                  {tripMembers.map((member) => {
                    const checked = selectedMemberIds.has(member.id);
                    return (
                      <label
                        key={member.id}
                        className={cn(
                          "flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm transition-colors hover:bg-muted/60",
                          checked && "bg-muted/40"
                        )}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleMember(member)}
                          className="h-3.5 w-3.5 rounded border-border accent-brand"
                        />
                        <span className="min-w-0 truncate text-xs">
                          {member.email ?? "Unknown"}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Divider */}
            {tripMembers.length > 0 && (
              <div className="border-t border-border/40" />
            )}

            {/* Guest input */}
            <div className="p-2">
              <p className="mb-1.5 px-1 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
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
                  className="h-7 shrink-0 rounded-md bg-primary px-2.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-40 disabled:pointer-events-none"
                >
                  Add
                </button>
              </div>
            </div>
          </PopoverContent>
        </Popover>
      )}

      {/* Party size indicator (only if there are members) */}
      {selected.length > 0 && (
        <span className="text-[10px] text-muted-foreground/60">
          {selected.length} {selected.length === 1 ? "person" : "people"}
        </span>
      )}
    </div>
  );
}
