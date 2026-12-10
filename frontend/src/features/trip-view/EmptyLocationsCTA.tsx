"use client";

import { motion } from "motion/react";
import { PenLine } from "lucide-react";
import type { AddingLocationMode } from "./TripView";

export interface EmptyLocationsCTAProps {
  onStartAddingLocation?: (mode: AddingLocationMode) => void;
}

/**
 * Empty state for a trip with no places. It sits under the search bar
 * (`SmartLocationInput`), which already handles search, Google Maps link
 * paste and list import, so it only points at those and offers the one path
 * the bar can't: adding a place by hand.
 */
export function EmptyLocationsCTA({
  onStartAddingLocation,
}: EmptyLocationsCTAProps) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.4 }}
      className="flex flex-col items-center py-12 text-center"
    >
      <h2 className="text-3xl font-bold tracking-tight text-foreground">
        Ready to build your <span className="italic text-primary">pool?</span>
      </h2>
      <p className="mx-auto mt-3 max-w-md text-sm leading-relaxed text-muted-foreground">
        Search for a place or paste a Google Maps link in the bar above. Have a
        saved Google Maps list? Use{" "}
        <span className="font-medium text-foreground">Import list</span> to
        bring in every place at once.
      </p>

      <button
        type="button"
        onClick={() => onStartAddingLocation?.({ mode: "manual" })}
        className="mt-6 inline-flex items-center gap-2 rounded-full border border-input bg-card px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-secondary"
      >
        <PenLine size={15} className="text-muted-foreground" />
        Add manually
      </button>
      <p className="mt-2 text-xs text-muted-foreground">
        For places that aren&#39;t on Google Maps.
      </p>
    </motion.div>
  );
}
