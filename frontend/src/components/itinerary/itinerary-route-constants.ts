import { Car, Footprints, TrainFront } from "lucide-react";

/**
 * Route colours. Values are the `--route-N` tokens in globals.css; `token` is
 * for inline styles and the map (`tokenColor(token)`, `resolveCssVars`).
 */

export const ROUTE_COLORS = [
  {
    bar: "border-l-route-1",
    bg: "bg-route-1/10",
    text: "text-route-1",
    dot: "bg-route-1",
    token: "route-1",
  },
  {
    bar: "border-l-route-2",
    bg: "bg-route-2/10",
    text: "text-route-2",
    dot: "bg-route-2",
    token: "route-2",
  },
  {
    bar: "border-l-route-3",
    bg: "bg-route-3/10",
    text: "text-route-3",
    dot: "bg-route-3",
    token: "route-3",
  },
  {
    bar: "border-l-route-4",
    bg: "bg-route-4/10",
    text: "text-route-4",
    dot: "bg-route-4",
    token: "route-4",
  },
  {
    bar: "border-l-route-5",
    bg: "bg-route-5/10",
    text: "text-route-5",
    dot: "bg-route-5",
    token: "route-5",
  },
];

export const TRANSPORT = [
  { key: "walk", label: "Walk", icon: Footprints },
  { key: "drive", label: "Drive", icon: Car },
  { key: "transit", label: "Transit", icon: TrainFront },
] as const;

export type TransportMode = "walk" | "drive" | "transit";
