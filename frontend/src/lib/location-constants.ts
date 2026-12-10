export const REQUIRES_BOOKING_OPTIONS = [
  { value: "no", label: "No" },
  { value: "yes", label: "Yes" },
  { value: "yes_done", label: "Yes (booked)" },
] as const;

export const CATEGORY_OPTIONS = [
  "Accommodation",
  "Bar",
  "Beach",
  "Café",
  "Church",
  "City",
  "Event",
  "Excursion",
  "Hiking",
  "Historic site",
  "Market",
  "Museum",
  "Nature",
  "Nightlife",
  "Park",
  "Parking",
  "Restaurant",
  "Shopping",
  "Spa / Wellness",
  "Transport",
  "Viewpoint",
  "Walking around",
  "Other",
] as const;

export interface DayChoice {
  id: string;
  /** e.g. "May 15" or "Day 3" */
  label: string;
}

export type CategoryKey = (typeof CATEGORY_OPTIONS)[number];

/**
 * Category styling. Colours are tokens in src/app/globals.css
 * (`--category-<slug>-bg|text|tint`); this map only names the classes, written
 * out in full so Tailwind generates them.
 * - bg / text: chip fill and its label or icon colour
 * - gradient: photo placeholder (`bg-gradient-to-br` + this)
 * - dot: filter pill indicator
 * - color: the text colour as a CSS string, for inline styles and map markers
 */
export const CATEGORY_META: Record<
  CategoryKey,
  {
    icon: string;
    bg: string;
    text: string;
    gradient: string;
    dot: string;
    color: string;
  }
> = {
  Museum: {
    icon: "Landmark",
    bg: "bg-category-museum-bg",
    text: "text-category-museum-text",
    gradient: "from-category-museum-tint to-category-museum-bg",
    dot: "bg-category-museum-text",
    color: "hsl(var(--category-museum-text))",
  },
  Restaurant: {
    icon: "UtensilsCrossed",
    bg: "bg-category-restaurant-bg",
    text: "text-category-restaurant-text",
    gradient: "from-category-restaurant-tint to-category-restaurant-bg",
    dot: "bg-category-restaurant-text",
    color: "hsl(var(--category-restaurant-text))",
  },
  Café: {
    icon: "Coffee",
    bg: "bg-category-cafe-bg",
    text: "text-category-cafe-text",
    gradient: "from-category-cafe-tint to-category-cafe-bg",
    dot: "bg-category-cafe-text",
    color: "hsl(var(--category-cafe-text))",
  },
  Bar: {
    icon: "Wine",
    bg: "bg-category-bar-bg",
    text: "text-category-bar-text",
    gradient: "from-category-bar-tint to-category-bar-bg",
    dot: "bg-category-bar-text",
    color: "hsl(var(--category-bar-text))",
  },
  "Walking around": {
    icon: "Footprints",
    bg: "bg-category-walking-bg",
    text: "text-category-walking-text",
    gradient: "from-category-walking-tint to-category-walking-bg",
    dot: "bg-category-walking-text",
    color: "hsl(var(--category-walking-text))",
  },
  Excursion: {
    icon: "Compass",
    bg: "bg-category-excursion-bg",
    text: "text-category-excursion-text",
    gradient: "from-category-excursion-tint to-category-excursion-bg",
    dot: "bg-category-excursion-text",
    color: "hsl(var(--category-excursion-text))",
  },
  Accommodation: {
    icon: "Bed",
    bg: "bg-category-accommodation-bg",
    text: "text-category-accommodation-text",
    gradient: "from-category-accommodation-tint to-category-accommodation-bg",
    dot: "bg-category-accommodation-text",
    color: "hsl(var(--category-accommodation-text))",
  },
  Transport: {
    icon: "TrainFront",
    bg: "bg-category-transport-bg",
    text: "text-category-transport-text",
    gradient: "from-category-transport-tint to-category-transport-bg",
    dot: "bg-category-transport-text",
    color: "hsl(var(--category-transport-text))",
  },
  Shopping: {
    icon: "ShoppingBag",
    bg: "bg-category-shopping-bg",
    text: "text-category-shopping-text",
    gradient: "from-category-shopping-tint to-category-shopping-bg",
    dot: "bg-category-shopping-text",
    color: "hsl(var(--category-shopping-text))",
  },
  Park: {
    icon: "TreePine",
    bg: "bg-category-park-bg",
    text: "text-category-park-text",
    gradient: "from-category-park-tint to-category-park-bg",
    dot: "bg-category-park-text",
    color: "hsl(var(--category-park-text))",
  },
  Parking: {
    icon: "CircleParking",
    bg: "bg-category-parking-bg",
    text: "text-category-parking-text",
    gradient: "from-category-parking-tint to-category-parking-bg",
    dot: "bg-category-parking-text",
    color: "hsl(var(--category-parking-text))",
  },
  Nature: {
    icon: "Mountain",
    bg: "bg-category-nature-bg",
    text: "text-category-nature-text",
    gradient: "from-category-nature-tint to-category-nature-bg",
    dot: "bg-category-nature-text",
    color: "hsl(var(--category-nature-text))",
  },
  Beach: {
    icon: "Umbrella",
    bg: "bg-category-beach-bg",
    text: "text-category-beach-text",
    gradient: "from-category-beach-tint to-category-beach-bg",
    dot: "bg-category-beach-text",
    color: "hsl(var(--category-beach-text))",
  },
  Viewpoint: {
    icon: "Eye",
    bg: "bg-category-viewpoint-bg",
    text: "text-category-viewpoint-text",
    gradient: "from-category-viewpoint-tint to-category-viewpoint-bg",
    dot: "bg-category-viewpoint-text",
    color: "hsl(var(--category-viewpoint-text))",
  },
  Event: {
    icon: "PartyPopper",
    bg: "bg-category-event-bg",
    text: "text-category-event-text",
    gradient: "from-category-event-tint to-category-event-bg",
    dot: "bg-category-event-text",
    color: "hsl(var(--category-event-text))",
  },
  Church: {
    icon: "Church",
    bg: "bg-category-church-bg",
    text: "text-category-church-text",
    gradient: "from-category-church-tint to-category-church-bg",
    dot: "bg-category-church-text",
    color: "hsl(var(--category-church-text))",
  },
  City: {
    icon: "Building2",
    bg: "bg-category-city-bg",
    text: "text-category-city-text",
    gradient: "from-category-city-tint to-category-city-bg",
    dot: "bg-category-city-text",
    color: "hsl(var(--category-city-text))",
  },
  Hiking: {
    icon: "MountainSnow",
    bg: "bg-category-hiking-bg",
    text: "text-category-hiking-text",
    gradient: "from-category-hiking-tint to-category-hiking-bg",
    dot: "bg-category-hiking-text",
    color: "hsl(var(--category-hiking-text))",
  },
  "Historic site": {
    icon: "Castle",
    bg: "bg-category-historic-bg",
    text: "text-category-historic-text",
    gradient: "from-category-historic-tint to-category-historic-bg",
    dot: "bg-category-historic-text",
    color: "hsl(var(--category-historic-text))",
  },
  Market: {
    icon: "Store",
    bg: "bg-category-market-bg",
    text: "text-category-market-text",
    gradient: "from-category-market-tint to-category-market-bg",
    dot: "bg-category-market-text",
    color: "hsl(var(--category-market-text))",
  },
  Nightlife: {
    icon: "Music",
    bg: "bg-category-nightlife-bg",
    text: "text-category-nightlife-text",
    gradient: "from-category-nightlife-tint to-category-nightlife-bg",
    dot: "bg-category-nightlife-text",
    color: "hsl(var(--category-nightlife-text))",
  },
  "Spa / Wellness": {
    icon: "Sparkles",
    bg: "bg-category-spa-bg",
    text: "text-category-spa-text",
    gradient: "from-category-spa-tint to-category-spa-bg",
    dot: "bg-category-spa-text",
    color: "hsl(var(--category-spa-text))",
  },
  Other: {
    icon: "MapPin",
    bg: "bg-category-other-bg",
    text: "text-category-other-text",
    gradient: "from-category-other-tint to-category-other-bg",
    dot: "bg-category-other-text",
    color: "hsl(var(--category-other-text))",
  },
};
