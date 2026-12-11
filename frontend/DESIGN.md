# Design System — shtabtravel

This document is the single reference for UI/UX decisions in shtabtravel. It describes the _what_ and _why_ of visual choices, and points to source files for the _how_. No color codes, font sizes, or pixel values live here — those live in code. This file tells you where to find them and when to use which.

## Visual Identity

### Core Philosophy

The interface must feel effortless, anticipatory, and alive.

Not static. Not mechanical. Every interaction should feel like a natural continuation of the user’s intent — with subtle motion, clear guidance, and zero friction.

**This is not a dashboard. This is a living planning surface.**

### Aesthetic

A warm, minimal travel journal with refined motion and crafted details.

- Modern and clean at first glance
- Rich and tactile on interaction
- Never static, never cluttered

The UI should feel like:

- A premium product (Apple-level polish)
- With personality (travel journal warmth)
- And intelligence (predictive, helpful behavior)

### Key Principles

#### 1. Expressive Simplicity

Simplicity does not mean plain. Avoid generic UI patterns (basic tables, rigid cards, default lists). Every component should feel designed, not assembled.

Use:

- Layered layouts instead of flat containers
- Soft transitions instead of hard state changes
- Visual grouping instead of boxed segmentation

**If something looks like a default component, it’s wrong.**

#### 2. Motion as Guidance (Not Decoration)

Animation is functional, not decorative. It should:

- Guide attention
- Explain state changes
- Reduce cognitive load

Examples:

- Items smoothly reposition instead of jumping
- Selections expand gently instead of switching abruptly
- Routes draw progressively on the map

Motion should feel: fast but not sharp, smooth but not floaty, subtle but noticeable.

#### 3. Anticipation > Control

The UI suggests the next action instead of waiting for input. Reduce visible options — surface the right option.

Examples:

- After adding a place — suggest assigning it to a day inline
- When viewing a day — show nearby saved places immediately
- When building a route — auto-calculate and display results

The system should feel one step ahead — but never intrusive.

#### 4. Fluid Interaction Model

Avoid hard boundaries between sections (places / itinerary / map). Everything should feel connected.

Use:

- Inline editing where possible; reserve modals for confirmations and destructive actions (see [Dialog vs. Sheet](#dialog-vs-sheet))
- Drag, reorder, and adjust directly
- Hover and focus states that reveal depth

The user should feel like they are shaping the plan, not navigating screens.

#### 5. Clear Hierarchy Through Feel, Not Frames

Prefer spacing, scale, and contrast over heavy borders and containers. Structure comes from:

- Spacing
- Scale
- Motion
- Contrast

At any moment: one thing is primary, everything else supports it. **If everything competes, the design failed.**

#### 6. Tactile but Controlled

Texture is subtle and intentional. Never noisy or decorative for its own sake.

Use sparingly:

- Soft grain overlays
- Stamp-like states (e.g., Booked, Planned)
- Light dividers instead of borders

The UI should feel crafted, not styled.

#### 7. Right-Sized Fields

Input field width is a cognitive signal — it tells the user how much data is expected. A time field should look like it holds a time. A confirmation code should look like it holds a code. A notes field should look like it holds a paragraph.

Rules:

- **Match width to data type.** Use `ch` units or constrained `max-w-` classes. A 5-character time input should not stretch 300px.
- **Make the entire bordered area interactive.** If a field has a visible border, clicking anywhere inside it must do something (focus, expand, trigger). Dead space inside a bordered input is a lie.
- **Pack related short fields into rows.** Time + Cost + Confirmation are all short-value fields — they can share a row instead of each taking 50% width.
- **Let long-content fields breathe.** Notes, URLs, and free-text fields should be full-width. The distinction between "reference data" and "content data" should be visible.

**If the field is wider than its longest realistic value, it's wrong.**

#### 8. Dense Where Needed, Minimal by Default

Default state: calm and focused. On interaction: rich and informative.

Use progressive disclosure:

- Details appear only when relevant
- Complexity is revealed, not shown upfront

#### 9. Speed = Perceived Intelligence

The interface must feel instant. Feedback is immediate:

- Optimistic updates
- Inline results
- No waiting states when avoidable

**Slow UI feels dumb. Fast UI feels like it understands the user.**

### Interaction Model

| State       | Behavior                                                                                             |
| ----------- | ---------------------------------------------------------------------------------------------------- |
| **Default** | Clean, minimal, and suggestive. System highlights the next logical action.                           |
| **Active**  | Context expands smoothly. Details appear inline, not in separate flows.                              |
| **Flow**    | Actions chain naturally: Add → Place → Assign → Route → Done. No forced tab switching. No dead ends. |

### What It Should Feel Like

- Like the UI is responding to you, not waiting
- Like everything is exactly where you expect it
- Like planning is happening in real time

### What It Should NOT Feel Like

- Static lists of cards
- Data tables with filters
- Rigid dashboards
- Click-heavy workflows
- Visually generic SaaS UI

### Product North Star

> _”Planning a trip should feel like arranging ideas in your head — fluid, visual, and effortless.”_

---

## Design Research Protocol

### “Improve” Means Fewer Clicks, Not Different Colors

When someone asks to improve a component, the answer is never “change the font” or “adjust the spacing.” Improvement is a user flow decision:

- **Understand what the user is trying to accomplish** with this component.
- **Map the current flow** — count the clicks, identify friction points, find unnecessary steps.
- **Study how polished apps solve the same problem** — Google Travel, Wanderlog, Airbnb, Apple Maps, Notion. Not to copy, but to understand the range of approaches.
- **Gather visual references** from Dribbble, Behance, and Mobbin for the specific component type.
- **Design for minimum friction** — smooth, native-feeling, minimum clicks.

The goal is always: the user's intent flows into action with zero obstacles.

### Research Before Design

The `design-research` skill (`.claude/skills/design-research/SKILL.md`) defines the full research protocol. For any non-trivial design work, the orchestrator runs this skill and passes a research brief to the designer agent before implementation begins.

**Skip research only for:** bug fixes, token corrections, accessibility fixes, and direct unambiguous instructions.

### Anti-Patterns Catalog

Documented anti-patterns live in `frontend/design-antipatterns/ANTIPATTERNS.md` with screenshots in `frontend/design-antipatterns/screenshots/`.

**The designer agent checks this catalog at two mandatory points:**

1. **Before designing** — to avoid repeating known mistakes.
2. **During Playwright verification** — to catch regressions in the live UI.

When a new anti-pattern is discovered during design work, it must be added to the catalog immediately with a screenshot and explanation.

See `frontend/design-antipatterns/ANTIPATTERNS.md` for the full catalog, severity guide, and entry template.

---

## Tokens: One Source

Every colour, extra font size and extra shadow is defined **once**, in `src/app/globals.css` (`:root`, plus `.dark` for dark values). Nothing else holds a value. Everything else refers to it by name.

| Layer                      | File                                          | Holds                                                                                       | Rule                                                                                                                                                                   |
| -------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Values                     | `src/app/globals.css` → `:root` / `.dark`     | `--name: H S% L%` colours, `--text-*` sizes, `--shadow-*` shadows                           | The only place a value is typed.                                                                                                                                       |
| Names                      | `tailwind.config.ts` via `tailwind.tokens.ts` | Nothing: it reads `:root` and creates the classes                                           | A colour token `--x` becomes `bg-x`, `text-x`, `border-x`… (with `/50` opacity); `--text-x` becomes `text-x`; `--shadow-x` becomes `shadow-x`. Never add colours here. |
| Use in JSX                 | any component                                 | Class names: `bg-card`, `text-2xs`, `shadow-up`                                             | No palette classes (`bg-slate-100`, `text-white`), no arbitrary values (`text-[11px]`, `bg-[#fff]`, `rounded-[5px]`).                                                  |
| Use where a class can't go | `src/lib/design-tokens.ts`                    | `tokenColor("route-1", 0.5)` → `hsl(var(--route-1) / 0.5)`; `resolveCssVars()` for MapLibre | Inline styles, SVG `style`, hand-built DOM, map layers.                                                                                                                |

**Add a token:** add `--my-token: H S% L%;` to `:root` (and `.dark` if it differs), with a comment saying where it is used. Restart `npm run dev`, then use `bg-my-token`. A new `--text-*` or `--shadow-*` token also goes in `FONT_SIZE_TOKENS` / `SHADOW_TOKENS` (`lib/design-tokens.ts`) so `cn()` merges it correctly; a test fails until it does. Don't start a colour token's name with `text-` or `shadow-`.

**Scope:** colours, font sizes and families, radii and shadows. Spacing and sizes (`p-[3px]`, `max-w-[120px]`) and opacity steps (`bg-primary/[0.04]`) may still be arbitrary.

**Guards (CI: `frontend-lint` and `frontend-test`):**

| Guard                                                                         | Catches                                                                                                                                                                                                                 |
| ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ESLint `design-tokens/no-hardcoded-values` (`eslint-rules/design-tokens.mjs`) | Hex/`rgb()`/`hsl(<number>)` literals, Tailwind palette and white/black classes, arbitrary colour/font/radius/shadow values, literal `fontSize`/`fontFamily`/`borderRadius` and named colours in styles                  |
| `tailwind.tokens.test.ts`                                                     | A class or `tokenColor()` name with no token (Tailwind drops typos silently); colour values in `globals.css` outside `:root`/`.dark`; `.dark` names missing from `:root`; Tailwind `content` not scanning all of `src/` |

**Dark mode** is not shipped: the category, avatar, contour, scrim and warning tokens have light values only, and the map's route halo is resolved once when the map loads. Give them `.dark` values before turning dark mode on.

**The one exception:** the Google logo (`components/icons/GoogleLogo.tsx`), whose colours are fixed by Google's brand rules. A literal that truly has to stay goes in its own file with an `eslint-disable` comment that says why.

### Where Other Things Live

| Concern                       | Source File                                              | Notes                                                                            |
| ----------------------------- | -------------------------------------------------------- | -------------------------------------------------------------------------------- |
| **Category class names**      | `src/lib/location-constants.ts` → `CATEGORY_META`        | Names the `category-*` token classes per category. No values.                    |
| **Font**                      | `src/app/layout.tsx`                                     | Inter via `next/font/google`.                                                    |
| **Border radius base**        | `globals.css` → `--radius`                               | Consumed via `rounded-lg/md/sm`.                                                 |
| **Breakpoints**               | `tailwind.config.ts` → `screens`                         | Custom: `sidebar: 1024px`. Rest: Tailwind defaults.                              |
| **Grid layouts**              | `tailwind.config.ts` → `gridTemplateColumns`             | `trip-places` and `trip-itinerary`.                                              |
| **Safe-area insets**          | `globals.css` `:root` + `tailwind.config.ts` → `spacing` | `pt-safe-t`, `pb-safe-b`, etc.                                                   |
| **Custom animations**         | `globals.css` `@layer utilities`                         | `page-flip`, `location-highlight`, `topoFloat`.                                  |
| **Shimmer animation**         | `tailwind.config.ts` → `keyframes` + `animation`         | Loading placeholder.                                                             |
| **Custom CSS classes**        | `globals.css` `@layer utilities`                         | `ticket-card`, `stamp-badge`, `grain-overlay`, `touch-target`, `scrollbar-hide`. |
| **Button variants**           | `src/components/ui/button.tsx`                           | CVA: default, destructive, outline, secondary, ghost, link.                      |
| **shadcn/ui components**      | `src/components/ui/`                                     | 11 components (see inventory below).                                             |
| **Hover capability variants** | `tailwind.config.ts` → `plugins`                         | `hover-none:` (touch) / `hover-hover:` (mouse).                                  |

---

## Color System

### Semantic Tokens

Colors are defined as HSL CSS variables in `globals.css` with light and dark mode variants. Every UI element should use semantic token classes (`bg-background`, `text-foreground`, `bg-card`, `border-border`, etc.), never raw hex/RGB.

**Core palette intent:**

| Token                                    | Role                | When to Use                                                          |
| ---------------------------------------- | ------------------- | -------------------------------------------------------------------- |
| `background`                             | Page canvas         | Page-level background only.                                          |
| `foreground`                             | Primary text        | Body text, headings.                                                 |
| `card` / `card-foreground`               | Elevated surfaces   | Cards, panels, popover bodies.                                       |
| `primary` / `primary-strong`             | CTA / main action   | Buttons, active states, primary links. Brown tone.                   |
| `brand` / `brand-muted` / `brand-strong` | Secondary accent    | Active tabs, focus rings, selected states, highlights. Forest green. |
| `secondary`                              | Low-emphasis action | Secondary buttons, toggle backgrounds.                               |
| `muted` / `muted-foreground`             | De-emphasized       | Disabled states, helper text, empty state text.                      |
| `accent`                                 | Tertiary highlight  | Badges, decorative accents. Warm tone.                               |
| `destructive`                            | Danger / error      | Delete buttons, error messages, validation.                          |
| `border`                                 | Dividers            | Dividers and card borders only. Too light (~1.3:1) for a control.    |
| `input`                                  | Control boundary    | Outlines of inputs and outline buttons: keep ≥3:1 (WCAG 1.4.11).     |
| `ring`                                   | Focus indicator     | Keyboard focus rings. Same hue as `brand`.                           |

**Never** use `primary` where `brand` is intended or vice versa. Primary (brown) is for CTAs and action elements. Brand (green) is for selection states, active indicators, and the app's identity color.

### Specialized Palettes

These are domain-specific and live alongside the core tokens in `globals.css`:

| Palette            | Purpose                                             | Tokens                                       |
| ------------------ | --------------------------------------------------- | -------------------------------------------- |
| **Time periods**   | Morning/afternoon/evening/night badges in itinerary | `time-{period}-{bg\|text\|border}`           |
| **Routes**         | Distinguish up to 5 routes on the map               | `route-{1-5}`                                |
| **Booking status** | Done vs. pending badges                             | `booking-{done\|pending}-{bg\|text\|border}` |
| **Categories**     | Chip, icon and photo placeholder per location type  | `category-{slug}-{bg\|text\|tint}`           |
| **Avatars**        | Trip member initials (`PartyMemberPicker`)          | `avatar-{1-8}-{bg\|text\|border}`            |
| **Trip covers**    | Contour lines (`TripGradient`)                      | `cover-{1-8}-{inner\|mid\|outer}`            |
| **Overlays**       | Dimmed backdrop and photo scrims, text on them      | `scrim`, `scrim-foreground`                  |
| **Shadows**        | Colour of every shadow (use with an alpha)          | `shade`                                      |
| **Warning**        | Inline warning text                                 | `warning`                                    |

### Category Colors

Each of the 23 categories has three tokens in `globals.css`. Change a category's colour there, nowhere else. `CATEGORY_META` (`location-constants.ts`) only names the classes.

| Token                  | Used for                                                          | `CATEGORY_META` field  |
| ---------------------- | ----------------------------------------------------------------- | ---------------------- |
| `category-{slug}-bg`   | Chip fill; end of the photo placeholder gradient                  | `bg`                   |
| `category-{slug}-text` | Chip label, icon, map pin, filter dot (≥4.5:1 on `-bg` and white) | `text`, `dot`, `color` |
| `category-{slug}-tint` | Start of the photo placeholder gradient                           | `gradient`             |

---

## Typography

**Font:** Inter (Google Fonts), loaded via `next/font` with `--font-sans` CSS variable.

**Scale:** Tailwind defaults (`text-xs` 12px through `text-2xl`), plus five steps defined in `globals.css` that the app already used as arbitrary values. Merging them (9 and 10 → one step, 13 → 12 or 14, 15 → 16) is on the design-system Roadmap:

| Class          | Size | Used for                                         |
| -------------- | ---- | ------------------------------------------------ |
| `text-4xs`     | 9px  | Avatar initials, tiny counters                   |
| `text-3xs`     | 10px | Uppercase badges, photo credits                  |
| `text-2xs`     | 11px | Secondary labels                                 |
| `text-xs-plus` | 13px | Filter pills, map popup title, calendar weekdays |
| `text-md`      | 15px | Trip and place card titles                       |

Never write `text-[Npx]`: if a size is missing, add a `--text-*` token. General conventions:

- Body text: `text-sm` on desktop, responsive up to `text-base` on mobile inputs (prevents iOS zoom on focus)
- Page headings: `text-lg` or `text-xl`, `font-semibold`
- Section labels: `text-sm font-medium text-muted-foreground`
- Card titles: `text-sm font-medium` or `text-base font-semibold`
- Tiny metadata: `text-xs text-muted-foreground`

**Line length:** No explicit `max-w-prose` is enforced globally, but card-based layout naturally constrains line length. For any full-width text blocks, aim for 65-75 characters per line.

---

## Component Inventory

### shadcn/ui Primitives (`src/components/ui/`)

| Component        | Customizations                                                                                                            |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `button`         | CVA variants: default, destructive, outline, secondary, ghost, link. Sizes: default, sm, lg, icon.                        |
| `card`           | CardHeader, CardContent subcomponents.                                                                                    |
| `dialog`         | Safe-area aware, `100dvh` dynamic viewport, animated overlay/content.                                                     |
| `sheet`          | Bottom-sheet drawer with `keepMounted` (for MapLibre), `scrollLocked` for gesture children.                               |
| `popover`        | Responsive width `w-[min(18rem,calc(100vw-2rem))]`.                                                                       |
| `input`          | Ring states, responsive text sizing.                                                                                      |
| `label`          | Radix label wrapper.                                                                                                      |
| `confirm-dialog` | Preset confirmation variant of dialog. `confirmLabel` (verb + object) is required; `pendingLabel` shows while it runs.    |
| `toaster`        | Toast region (`<Toaster />` in the root layout) and `ToastCard`. Show toasts only through `notify` from `@/lib/feedback`. |
| `date-picker`    | Calendar-based date selection.                                                                                            |
| `calendar`       | Calendar grid component.                                                                                                  |
| `progress`       | Linear bar with brand color, 500ms ease-out fill animation.                                                               |

### Custom Visual Classes (defined in `globals.css`)

| Class                              | What It Does                                                           | When to Use                                       |
| ---------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------- |
| `ticket-card`                      | Minimal elevated card: subtle shadow, clean rounded shape, hover lift. | Itinerary day cards in the timeline rail.         |
| `ticket-card[aria-current="date"]` | Active day: brand-muted background, elevated shadow, bottom accent.    | The currently selected day in `ItineraryDayRail`. |
| `stamp-badge`                      | Rotated circle badge with uppercase text and border.                   | Decorative labels (day numbers, status badges).   |
| `grain-overlay`                    | Film grain texture via SVG noise, `::before` pseudo.                   | Cards or surfaces that need analog texture.       |
| `touch-target`                     | Invisible 44x44 hit area via `::after` pseudo.                         | Any button visually smaller than 44px.            |
| `scrollbar-hide`                   | Hides scrollbars cross-browser.                                        | Horizontal scroll rails, overflow containers.     |
| `date-input-branded`               | Brand-colored accent for native date pickers.                          | `InlineDateInput` component.                      |

---

## Layout Patterns

### Responsive Strategy

- **Breakpoint:** The primary layout shift happens at `sidebar: 1024px` (aliased in Tailwind config).
- **Below sidebar:** Single column. Maps and detail panels become bottom sheets (`Sheet` component).
- **Above sidebar:** Two-column grid. Sidebar is a sticky column. Uses named grid templates (`grid-cols-trip-places`, `grid-cols-trip-itinerary`).

### Mobile-First Conventions

- Safe-area insets handled via CSS env variables + Tailwind utilities (`pt-safe-t`, `pb-safe-b`).
- Dialogs use `100dvh` (dynamic viewport height) to account for mobile browser chrome.
- Touch targets enforced at 44x44 via the `touch-target` utility class.
- Hover affordances gated behind `hover-hover:` variant. Touch devices show them always via `hover-none:`.

### Dialog vs. Sheet

| Use Case                              | Component                  | Why                                               |
| ------------------------------------- | -------------------------- | ------------------------------------------------- |
| Confirmation, simple form, alert      | `Dialog`                   | Centered overlay. Brief interaction.              |
| Map, scrollable list, multi-step form | `Sheet`                    | Bottom drawer. Supports gestures, scroll locking. |
| Detail panel with map child           | `Sheet` with `keepMounted` | MapLibre GL instances must not unmount.           |

### Confirmation policy

Ask for confirmation only when the action cannot be undone from the app or changes other people's access (delete trip, remove member, revoke invite, disable view-only link, date changes that delete days), and label the confirm button with the verb and object ("Delete trip", "Remove member"); every other change saves immediately and, if it removes something, offers Undo in a toast for 10 seconds.

Two confirms predate this policy and go away when Undo ships: delete place and remove stop from a day.

### Feedback: toasts

Call `notify` from `@/lib/feedback`. Never import `sonner` anywhere else (ESLint blocks it; only `lib/feedback/notify.ts` and `components/ui/toaster.tsx` may).

| Call                            | Use for                                                                                                                      | Stays |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ----- |
| `notify.success(msg)`           | A save the screen does not already show ("Trip deleted")                                                                     | 4 s   |
| `notify.error(msg, { retry? })` | An action failed and was rolled back. `retry` only if repeating is safe (select option, reorder, time period, generate days) | 10 s  |
| `notify.undo({ ... })`          | A removal that can be reversed (used by the undo work)                                                                       | 10 s  |

- Do not toast what the screen already shows (an added row, a toggled switch). Do not toast load failures: those use `ErrorBanner` with Try again.
- The timer pauses while the toast is hovered or has focus. Escape or the X closes it. Messages are one short sentence, in the words the screen uses (Places, Plan, View-only link, Invite link).
- Toast text can contain place names, so the region carries `ph-mask` and `ph-no-capture`. Keep them when changing `Toaster`.
- Colours come from the `toast`, `toast-foreground`, `toast-action` and `toast-destructive` tokens: an inverted surface so a toast never looks like page content.
- Layering: Sonner's region sits above dialogs (`z-50`), sheets and MapLibre popups (`z-index: 20`). `Dialog` and `Sheet` ignore clicks inside the toast region (`keepOpenForToasts`), so pressing Undo or Try again never closes the modal under it. The region stays readable to screen readers while a modal is open (it is a live region, which Radix's `hideOthers` skips).
- Position: bottom centre, above the safe-area inset, at most three toasts, shown expanded (no collapsed stack, which can show text from the toasts behind).
- The card sets `font-sans` itself, because Sonner's injected CSS uses the system font. Sonner's focusable list item gets the app focus ring (`globals.css`), and the timer pauses on hover or focus of either the card or that item.
- Error toasts are `role="alert"`; success and Undo toasts are `role="status"`. Error copy is a fixed, friendly sentence per action ("Couldn't switch plan"), never the server's message.

---

## Animation Conventions

Full animation philosophy is in `.claude/skills/animations-skill/SKILL.md`. This section pins down what applies to shtabtravel specifically.

### Decision Framework

Before adding any animation, answer: **how often will the user see this?**

| Frequency                                         | Rule                                           |
| ------------------------------------------------- | ---------------------------------------------- |
| 100+ times/day (keyboard shortcuts, tab switches) | No animation.                                  |
| Tens of times/day (hover states, list navigation) | Minimal: color/opacity transition only, 150ms. |
| Occasional (modals, drawers, toasts)              | Standard: 200-300ms, ease-out.                 |
| Rare/first-time (onboarding, empty states)        | Can add delight (stagger, spring).             |

### Standard Durations (established in codebase)

| Element                     | Duration | Easing                                             | Example                                                                                               |
| --------------------------- | -------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Hover/focus color changes   | `150ms`  | `ease` / `transition-colors`                       | Button hover, link underline.                                                                         |
| Page entrance               | `250ms`  | `ease-out`                                         | `animate-page-flip` (4px translateY + fade).                                                          |
| Progress bar fill           | `500ms`  | `ease-out`                                         | Route calculation progress.                                                                           |
| Location highlight pulse    | `2s`     | `ease-out`                                         | Map pin → card highlight.                                                                             |
| Shimmer loading             | `1.5s`   | `ease-in-out infinite`                             | Skeleton placeholders.                                                                                |
| Toast enter/exit and reflow | `200ms`  | `cubic-bezier(0.23, 1, 0.32, 1)` (strong ease-out) | Sonner's own 400 ms transition is overridden in `globals.css`; the card adds no animation of its own. |

### Rules

1. **Never `transition: all`.** Specify exact properties: `transition-colors`, `transition-transform`, `transition-opacity`.
2. **Never `scale(0)`.** Start from `scale(0.95)` with `opacity: 0`.
3. **Never `ease-in` on UI elements.** Use `ease-out` for enter, `ease-in-out` for on-screen movement.
4. **Respect `prefers-reduced-motion`.** The global safety net in `globals.css` flattens all durations. Individual animations should also have their own overrides for graceful degradation.
5. **Popovers scale from trigger.** Use `transform-origin: var(--radix-popover-content-transform-origin)`. Modals stay centered.
6. **Gate hover animations** behind `@media (hover: hover) and (pointer: fine)` or the Tailwind `hover-hover:` variant.

### Motion Library

`motion` (Framer Motion successor) is available for spring animations and gesture handling. Use it for:

- Drag interactions with momentum
- Interruptible animations
- Layout animations

Prefer CSS transitions for simple state changes. Use `motion` only when CSS can't handle the interaction (drag, spring physics, shared layout).

---

## Accessibility

### Non-Negotiable

- **Touch targets:** 44x44 minimum. Use `touch-target` class for visually small buttons.
- **Color contrast:** 4.5:1 for normal text, 3:1 for large text. The warm palette was chosen with this in mind.
- **Focus rings:** Visible on all interactive elements. Ring color = `brand` hue.
- **Keyboard navigation:** Tab order matches visual order. Map pins are `role="button" tabindex="0"` with `.map-pin-focusable:focus-visible` styling.
- **Reduced motion:** Global safety net + per-animation overrides. Never rely on animation to convey information.
- **No `userScalable: false`:** Viewport allows zoom up to 5x.
- **Form labels:** Every input has a `<label>` via Radix Label.

### Icon-Only Buttons

Must have `aria-label`. Use `lucide-react` icons exclusively — no emojis as UI icons, no mixing icon libraries.

---

## Do's and Don'ts

### Do

- Use token classes for every colour, font size and shadow (`bg-primary`, `text-2xs`, `shadow-up`); use `tokenColor()` where a class can't go. See "Tokens: One Source".
- Use `cn()` (from `lib/utils.ts`) for all className composition — it handles Tailwind merge.
- Apply `touch-target` to any interactive element smaller than 44px.
- Test both light and dark mode.
- Test at 375px, 768px, and 1024px+ widths.
- Use the `hover-none:` / `hover-hover:` variants for hover affordances.

### Don't

- Don't show the same icon twice (e.g., category icon circle + category badge icon in the same row).
- Don't use `z-index` without checking the existing scale. Current usage: MapLibre popups at `z-index: 20`, dialogs/sheets at `z-50`, the toast region above both (Sonner's own z-index).
- Don't animate keyboard-triggered actions.
- Don't type a colour, font size, radius or shadow value anywhere but `globals.css` `:root`. No palette classes (`bg-slate-100`, `text-white`), no arbitrary values (`text-[11px]`, `bg-[#fff]`). ESLint fails CI (`frontend-lint`) on them; run `npm run lint` before pushing.
- Don't add a token when an existing one fits. A new one goes in `globals.css` with a comment saying where it is used.
- Don't use `position: fixed` without accounting for safe-area insets.
- Don't bypass the `Sheet` component for mobile overlays — it handles scroll locking and gesture dismissal.

---

## Pre-Delivery Checklist

Before delivering any UI change:

- [ ] Checked `frontend/design-antipatterns/ANTIPATTERNS.md` — no documented anti-patterns repeated
- [ ] User flow analyzed — click count is minimal for the primary action
- [ ] Every colour, font size, radius and shadow comes from a token (`npm run lint` passes the `design-tokens` rule)
- [ ] Works in both light and dark mode (dark mode is not shipped yet; the category, avatar and cover palettes are light-only)
- [ ] Responsive at mobile (375px), tablet (768px), and desktop (1024px+)
- [ ] Touch targets are 44x44 minimum (use `touch-target` class)
- [ ] Hover states gated behind `hover-hover:` variant
- [ ] Animations respect `prefers-reduced-motion`
- [ ] Icon-only buttons have `aria-label`
- [ ] No duplicate icons in the same visual context
- [ ] No `transition: all` — exact properties specified
- [ ] `cn()` used for className composition
- [ ] Playwright visual verification passed (including anti-pattern check)
