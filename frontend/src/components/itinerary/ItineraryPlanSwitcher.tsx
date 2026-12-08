"use client";

import { useEffect, useRef, useState } from "react";
import { Anchor as PopoverAnchor } from "@radix-ui/react-popover";
import { type ItineraryDay, type ItineraryOption } from "@/lib/api";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent } from "@/components/ui/popover";
import { useReadOnly } from "@/lib/read-only-context";
import { ChevronDown, Pencil, Plus, Trash2 } from "lucide-react";

interface ItineraryPlanSwitcherProps {
  day: ItineraryDay;
  currentOption: ItineraryOption | undefined;
  createOptionLoading: boolean;
  onSelectOption: (dayId: string, optionId: string) => void;
  onCreateAlternative: (
    dayId: string,
    name?: string
  ) => Promise<string | null> | void;
  onDeleteOption: (dayId: string, optionId: string) => void;
  onSaveOptionDetails: (
    dayId: string,
    optionId: string,
    updates: {
      starting_city?: string | null;
      ending_city?: string | null;
      created_by?: string | null;
    }
  ) => void;
}

function optionLabel(option: ItineraryOption): string {
  if (option.option_index === 1) return option.created_by || "Main plan";
  return option.created_by || `Plan ${option.option_index - 1}`;
}

export function ItineraryPlanSwitcher({
  day,
  currentOption,
  createOptionLoading,
  onSelectOption,
  onCreateAlternative,
  onDeleteOption,
  onSaveOptionDetails,
}: ItineraryPlanSwitcherProps) {
  const readOnly = useReadOnly();
  const [menuOpen, setMenuOpen] = useState(false);
  // The add / rename name field lives in a small popover anchored to the
  // trigger: choosing the menu item closes the menu and opens the form.
  const [formMode, setFormMode] = useState<"add" | "rename" | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [newPlanName, setNewPlanName] = useState("");
  const newPlanNameRef = useRef("");
  const addSubmitLockRef = useRef(false);
  const renameCancelledRef = useRef(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuContentRef = useRef<HTMLDivElement>(null);

  // Radix focuses the first item on keyboard-open and the menu itself on
  // pointer-open. Land on the selected plan in both cases (after Radix's own
  // focus pass, hence the 0ms timeout).
  useEffect(() => {
    if (!menuOpen) return;
    const id = setTimeout(() => {
      menuContentRef.current
        ?.querySelector<HTMLElement>(
          '[role="menuitemradio"][aria-checked="true"]'
        )
        ?.focus();
    }, 0);
    return () => clearTimeout(id);
  }, [menuOpen]);
  // A menu item that opens a form/dialog records it here; it is opened only
  // after the menu has fully closed (onCloseAutoFocus). Opening a second
  // focus-trapping layer while the menu is still unmounting makes the two
  // focus scopes fight each other.
  const pendingRef = useRef<"add" | "rename" | "delete" | null>(null);

  async function handleAddPlan() {
    if (addSubmitLockRef.current || createOptionLoading) return;
    // Ref + state: the popover can fire onOpenChange(false) on input blur
    // before the Create click runs; onPointerDown preventDefault on Create
    // avoids that.
    const raw = newPlanNameRef.current.trim() || newPlanName.trim();
    const name = raw || undefined;
    addSubmitLockRef.current = true;
    setNewPlanName("");
    newPlanNameRef.current = "";
    setFormMode(null);
    try {
      const newOptionId = await onCreateAlternative(day.id, name);
      if (newOptionId) {
        onSelectOption(day.id, newOptionId);
      }
    } finally {
      addSubmitLockRef.current = false;
    }
  }

  function handleCancelAdd() {
    setFormMode(null);
    setNewPlanName("");
    newPlanNameRef.current = "";
  }

  function openAfterMenuCloses(action: "add" | "rename" | "delete") {
    pendingRef.current = action;
  }

  function runPendingAction() {
    const action = pendingRef.current;
    pendingRef.current = null;
    if (action === "delete") {
      setDeleteOpen(true);
      return;
    }
    newPlanNameRef.current = "";
    setNewPlanName("");
    renameCancelledRef.current = false;
    setFormMode(action);
  }

  const currentLabel = currentOption
    ? optionLabel(currentOption)
    : "Choose plan";

  return (
    <div className="flex flex-wrap items-center justify-end gap-1">
      <Popover
        open={formMode !== null}
        onOpenChange={(open) => {
          if (!open) setFormMode(null);
        }}
      >
        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <PopoverAnchor asChild>
            <DropdownMenuTrigger asChild>
              <button
                ref={triggerRef}
                type="button"
                id={`plan-switch-${day.id}`}
                className="inline-flex items-center gap-1.5 rounded-full bg-brand-muted px-3 py-1.5 text-xs font-medium text-brand-strong outline-none transition-all duration-200 hover:bg-brand-muted/70 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                title="Choose plan for this day"
              >
                <span className="min-w-0 max-w-[10rem] truncate">
                  {currentLabel}
                </span>
                <ChevronDown
                  className="h-3 w-3 shrink-0 opacity-60"
                  aria-hidden
                />
              </button>
            </DropdownMenuTrigger>
          </PopoverAnchor>
          <DropdownMenuContent
            ref={menuContentRef}
            align="end"
            sideOffset={6}
            className="w-[min(calc(100vw-1.5rem),17rem)]"
            onCloseAutoFocus={(event) => {
              if (pendingRef.current) {
                event.preventDefault();
                runPendingAction();
              }
            }}
          >
            {/* Arrow keys only move focus; Enter/Space selects (a server write). */}
            <DropdownMenuRadioGroup
              aria-label="Plans for this day"
              className="max-h-64 overflow-y-auto"
              value={currentOption?.id ?? ""}
              onValueChange={(optionId) => {
                if (optionId !== currentOption?.id) {
                  onSelectOption(day.id, optionId);
                }
              }}
            >
              {day.options.map((option) => (
                <DropdownMenuRadioItem
                  key={option.id}
                  value={option.id}
                  className="text-muted-foreground data-[state=checked]:bg-brand-muted/35 data-[state=checked]:font-medium data-[state=checked]:text-foreground"
                >
                  <span className="min-w-0 flex-1 truncate">
                    {optionLabel(option)}
                  </span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>

            {/* Actions: add, rename, delete — never shown in read-only mode */}
            {!readOnly && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  className="text-muted-foreground"
                  onSelect={() => openAfterMenuCloses("add")}
                >
                  <Plus className="h-3.5 w-3.5 shrink-0" strokeWidth={2.25} />
                  Add plan
                </DropdownMenuItem>
                {currentOption && (
                  <>
                    <DropdownMenuItem
                      className="text-muted-foreground"
                      onSelect={() => openAfterMenuCloses("rename")}
                    >
                      <Pencil className="h-3.5 w-3.5 shrink-0" />
                      Rename plan
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      className="text-destructive focus:bg-destructive/10 focus:text-destructive"
                      onSelect={() => {
                        openAfterMenuCloses("delete");
                      }}
                    >
                      <Trash2 className="h-3.5 w-3.5 shrink-0" />
                      Delete plan
                    </DropdownMenuItem>
                  </>
                )}
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>

        <PopoverContent
          align="end"
          sideOffset={6}
          className="w-[min(calc(100vw-1.5rem),17rem)] p-2"
          onInteractOutside={(event) => {
            // The menu item that opened this form (and the trigger) are
            // "outside" the popover; interacting with them must not dismiss it.
            const target = event.target as HTMLElement | null;
            if (
              target?.closest('[role="menu"]') ||
              triggerRef.current?.contains(target)
            ) {
              event.preventDefault();
            }
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            triggerRef.current?.focus();
          }}
        >
          {formMode === "add" && (
            <div className="space-y-2">
              <label className="sr-only" htmlFor={`new-plan-${day.id}`}>
                New plan name
              </label>
              <Input
                id={`new-plan-${day.id}`}
                autoFocus
                value={newPlanName}
                placeholder="New plan name"
                className="h-8 text-xs"
                disabled={createOptionLoading}
                onChange={(event) => {
                  const v = event.target.value;
                  newPlanNameRef.current = v;
                  setNewPlanName(v);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void handleAddPlan();
                  }
                  if (event.key === "Escape") {
                    event.preventDefault();
                    handleCancelAdd();
                  }
                }}
              />
              <div className="flex gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  className="h-7 flex-1 text-xs"
                  disabled={createOptionLoading}
                  onPointerDown={(event) => event.preventDefault()}
                  onClick={() => void handleAddPlan()}
                >
                  Create
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 text-xs text-muted-foreground"
                  disabled={createOptionLoading}
                  onClick={handleCancelAdd}
                >
                  Cancel
                </Button>
              </div>
            </div>
          )}
          {formMode === "rename" && currentOption && (
            <div>
              <label className="sr-only" htmlFor={`rename-${currentOption.id}`}>
                Plan name
              </label>
              <Input
                id={`rename-${currentOption.id}`}
                autoFocus
                defaultValue={currentOption.created_by ?? ""}
                placeholder="Name this plan"
                className="h-8 text-xs"
                onBlur={(event) => {
                  if (renameCancelledRef.current) {
                    renameCancelledRef.current = false;
                    return;
                  }
                  const value = event.target.value.trim() || null;
                  onSaveOptionDetails(day.id, currentOption.id, {
                    created_by: value,
                  });
                  setFormMode(null);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    event.currentTarget.blur();
                  }
                  if (event.key === "Escape") {
                    event.preventDefault();
                    renameCancelledRef.current = true;
                    setFormMode(null);
                  }
                }}
              />
            </div>
          )}
        </PopoverContent>
      </Popover>

      {!readOnly && currentOption && (
        <Dialog open={deleteOpen} onOpenChange={setDeleteOpen}>
          <DialogContent
            className="sm:max-w-md"
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              triggerRef.current?.focus();
            }}
          >
            <DialogHeader>
              <DialogTitle>Delete this plan?</DialogTitle>
              <DialogDescription>
                {`"${currentLabel}" and all its locations will be removed.`}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                onClick={() => setDeleteOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="destructive"
                onClick={() => {
                  onDeleteOption(day.id, currentOption.id);
                  setDeleteOpen(false);
                }}
              >
                Delete
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
