# Design Anti-Patterns Catalog

This catalog documents specific UI/UX anti-patterns encountered in shtabtravel. Each entry includes a screenshot of the bad implementation, what's wrong with it, and the correct approach.

## Purpose

The designer agent checks this catalog at two mandatory points:

1. **Before designing** — to avoid repeating known mistakes when proposing new designs or improvements.
2. **During Playwright verification** — to catch regressions against documented anti-patterns in the live UI.

If a new anti-pattern is discovered during any design work, it should be added here immediately.

---

## How to Add an Entry

1. Save the screenshot to `screenshots/` with a descriptive kebab-case name (e.g., `cramped-booking-card.png`, `double-icon-location-row.png`).
2. Add an entry below using this template:

```md
### [Short Description]

**Screenshot:** `screenshots/filename.png`
**Severity:** Critical / High / Medium / Low
**Component(s):** [Which component or page area]
**Date added:** YYYY-MM-DD

**What's wrong:**
[Describe the visible problem — what the user sees]

**Why it's wrong:**
[Which design principle it violates — reference DESIGN.md principles by number]

**Correct approach:**
[What should be done instead — be specific enough to guide implementation]
```

### Severity Guide

| Severity     | Meaning                                                                          |
| ------------ | -------------------------------------------------------------------------------- |
| **Critical** | Blocks user flow or causes confusion. Must fix before shipping.                  |
| **High**     | Noticeably degrades UX. Feels broken or unpolished.                              |
| **Medium**   | Suboptimal but functional. Violates design principles without blocking the user. |
| **Low**      | Cosmetic. Noticeable if you look for it, but doesn't affect usability.           |

---

## Anti-Pattern Categories

Entries are grouped by the type of problem they represent.

### Click-Heavy Workflows

_Patterns that require too many clicks/taps for simple actions. Violates Principle 3 (Anticipation > Control) and Principle 4 (Fluid Interaction Model)._

_(No entries yet)_

### Static / Lifeless UI

_Patterns that feel like generic SaaS components instead of a living planning surface. Violates Principle 1 (Expressive Simplicity) and the Core Philosophy._

_(No entries yet)_

### Information Overload

_Patterns that show too much at once instead of using progressive disclosure. Violates Principle 8 (Dense Where Needed, Minimal by Default)._

### AP-001: Add Location Form — Flat Field Dump

**Screenshot:** `screenshots/add-location-flat-form.png`
**Severity:** High
**Component(s):** `AddLocationForm` / Add Location dialog
**Date added:** 2026-04-28

**What's wrong:**
All fields are dumped onto the canvas at once with no visual grouping, hierarchy, or guided flow. Every field has equal visual weight — the user sees a wall of inputs with no clear path through them. The layout feels like a default form scaffold: label, input, label, input, repeated vertically. There is no progressive disclosure; optional/secondary fields (Google Maps URL, opening hours, personal notes) compete for attention equally with the essential fields (name, category). The two-column rows (Name + City, Category + Booking) feel arbitrary — they're grouped by layout convenience, not by semantic relationship.

**Why it's wrong:**

- Violates **Principle 1 (Expressive Simplicity)**: looks like a default component, not a designed one. No layering, no visual grouping, no sense of crafted form design.
- Violates **Principle 5 (Clear Hierarchy)**: everything competes. There's no primary action path vs. optional enrichment.
- Violates **Principle 8 (Dense Where Needed, Minimal by Default)**: all fields shown upfront with no progressive disclosure. The form should start calm and reveal complexity only when relevant.
- Violates **Core Philosophy**: the form feels static and mechanical, not anticipatory. It waits for the user to figure out what to fill, rather than guiding them through a natural sequence.

**Correct approach:**

- **Group fields semantically**, not by layout convenience. "What is this place?" (name, category, city) is one group. "Details" (address, hours, URL) is another. "Your plan" (notes, booking, schedule) is a third.
- **Use progressive disclosure.** Start with just the essentials (name + category). Reveal additional fields only when needed — via an "Add details" expander, contextual triggers, or a multi-step flow.
- **Create a visual pathway.** The user's eye should flow naturally from one section to the next. Use spacing, subtle dividers or section headers, and scale differences to create hierarchy.
- **Lead with the smart input.** If a Google link or place name is entered first, auto-fill as many downstream fields as possible — reducing the form to confirmation rather than data entry.
- **Reduce visual noise.** Not every field needs a label above it and a placeholder inside it. Consider inline labels, collapsible sections, or context-aware field visibility.

_(No more entries in this category yet)_

### Disconnected Flows

_Patterns where sections feel isolated instead of connected. Violates Principle 4 (Fluid Interaction Model)._

_(No entries yet)_

### Visual Hierarchy Failures

_Patterns where everything competes for attention. Violates Principle 5 (Clear Hierarchy Through Feel, Not Frames)._

### AP-002: Itinerary Location Expanded Card — Unstyled Data Dump

**Screenshot:** `screenshots/itinerary-location-expanded-card.png`
**Severity:** High
**Component(s):** `ItineraryLocationRow` expanded state, `BookingDetailsSection`
**Date added:** 2026-04-28

**What's wrong:**
Multiple compounding issues when a location row is expanded in the itinerary:

1. **Flat, boring expand.** The card opens with no sense of reveal or structure. The expanded content simply appears below the header row — no visual container, no section grouping, no transition that communicates "here are the details for this place." It feels like a debug dump, not a designed expansion.

2. **Notes displayed as raw text.** The personal note ("Emirates direct flight, 08:30am-13:15pm. Flight EK 089.") is rendered as a plain paragraph with no visual treatment — no background, no quote-style formatting, no icon or label. It looks like accidental text floating in space rather than a distinct "notes" section the user intentionally wrote.

3. **Booking section has no identity.** The booking data (time, guests, confirmation code, price, booked-by) is crammed into a single line inside a faint bordered box with no section header, no label, no visual cue that this is "Booking Information." A user glancing at this has to mentally parse what each piece of data means. The booking icon is tiny and the data items have no labels — just raw values ("8:30 AM 2 guests QACWP2 €1,750") separated by spaces. It reads like a log line, not structured information.

4. **Booking data lacks grouping.** Time, party size, confirmation code, and price are semantically different types of information but are displayed as a flat horizontal run of text. There are no visual separators, labeled pairs, or grouped sections to help the user parse them. "Booked by dylevicholeg" is on a second line with smaller text, creating an awkward two-level layout within an already cramped box.

5. **Layout misalignment.** The expanded card's outline/container is narrower on the right side than the location row header above it, creating a visual break in alignment. The expanded area doesn't feel like it belongs to the card — it looks like a separate, smaller element attached below.

**Why it's wrong:**

- Violates **Principle 1 (Expressive Simplicity)**: the expanded state looks like a default component, not designed. No layering, no visual grouping.
- Violates **Principle 5 (Clear Hierarchy)**: notes, booking, and address all compete equally. Nothing is primary in the expanded view.
- Violates **Principle 6 (Tactile but Controlled)**: no subtle texture or visual treatment to distinguish sections. Everything is flat text.
- Violates **Principle 8 (Dense Where Needed)**: booking data is dense in the wrong way — compressed into an unreadable line instead of structured for scannability.
- Violates **Core Philosophy**: the expansion feels mechanical (data appeared) instead of anticipatory (here's what you need to know about this place, organized for you).

**Correct approach:**

- **Structure the expansion into clear sections** with subtle headers or visual dividers: "Notes," "Booking," "Address." Each section should be instantly scannable.
- **Style notes distinctly.** Use a subtle background, left border accent, or quote-style treatment so notes feel like a user-authored annotation, not floating text.
- **Give booking its own identity.** Use a section header ("Booking"), and display data as labeled pairs (e.g., "Time: 8:30 AM", "Guests: 2", "Confirmation: QACWP2") or a structured mini-card layout. The booking status badge on the header row should connect visually to the detail below.
- **Fix alignment.** The expanded content container must match the full width of the header row. The expansion should feel like the card is growing, not like a smaller element is being appended.
- **Add a meaningful expand transition.** The reveal should feel smooth and intentional — the card grows to accommodate the details, guiding the user's eye into the newly visible content.

_(No more entries in this category yet)_

### AP-003: Booking Details Edit Panel — Bloated and Lifeless

**Screenshot:** `screenshots/booking-details-edit-bloated.png`
**Reference (better, not ideal):** `screenshots/booking-details-edit-reference.png`
**Severity:** High
**Component(s):** `BookingDetailsSection` inline editing mode
**Date added:** 2026-04-28

**What's wrong:**

1. **Unnecessarily large.** The editing panel takes up massive vertical space for what is essentially 6 fields. Every field has generous padding, full-width inputs, and tall rows — making the panel feel like a standalone page rather than an inline edit section within an itinerary card. It pushes the rest of the itinerary out of view.

2. **No visual density or compactness.** Travel booking details are reference data — confirmation codes, times, costs. Users glance at them, they don't study them. The layout should be compact and scannable, not sprawling. Compare: the reference screenshot achieves the same fields in roughly 60% of the vertical space.

3. **Flat, boring form appearance.** Every field follows the same pattern: icon + label above, full-width bordered input below. There's no visual rhythm, no variation in field treatment. The "Who booked" dropdown is the same height and style as the cost input which is the same as the confirmation code. It reads as a generic form, not a designed booking card.

4. **Guest chips lack personality.** The guest picker shows text chips ("Vika x", "dylevicholeg x") which are functional but lifeless. Compare the reference which uses avatar circles with a "+" add button — more compact, more visual, more human. The current implementation feels like a tag input, not a people picker.

5. **Notes and Link sections feel disconnected.** They sit below the booking section with the same visual weight, creating a long undifferentiated scroll. There's no visual separation between "booking data" and "additional info" — everything blends into one tall column.

6. **No sense of context.** The panel doesn't reinforce what location it belongs to. The location header scrolls away as the booking panel grows, so the user loses context of what they're editing. The reference screenshot keeps the location name prominent at the top with the status badge, maintaining context.

**Why it's wrong:**

- Violates **Principle 1 (Expressive Simplicity)**: looks like a generated form, not a designed component. No variation, no layering.
- Violates **Principle 5 (Clear Hierarchy)**: all fields have equal weight. Time and confirmation code (high-value) look identical to notes and link (supplementary).
- Violates **Principle 8 (Dense Where Needed)**: this is an edit panel inside a card inside a day inside an itinerary. Space is precious. The panel must be compact.
- Violates **Core Philosophy**: feels static and mechanical. A booking edit should feel like annotating a trip plan, not filling out a government form.

**Correct approach:**

- **Compact the layout.** Use tighter spacing, smaller input heights for reference data fields (confirmation code, cost). Two-column layout for paired fields (Time + Guests, Cost + Confirmation) at all widths, not just wide screens.
- **Use avatars for guests.** Small avatar circles (with initials or images) + add button. More human, more compact than text chips.
- **Create visual sections.** Booking fields grouped tightly at the top. Notes and Link in a visually distinct "additional info" section below with a subtle divider.
- **Keep it contextual.** The location name and booking status should remain visible while editing, either as a sticky header or as a prominent label within the panel.
- **Vary field treatments.** Not every field needs the same full-width bordered input. Confirmation codes could be monospace inline text with a copy button. Cost could be more compact with an inline currency prefix. Differentiate by data type.

### AP-004: Native Time Picker — Ugly Browser Dropdown + Premature Save

**Screenshot:** `screenshots/time-picker-native-ugly.png`
**Severity:** High
**Component(s):** `BookingDetailsSection` — time input
**Date added:** 2026-04-28

**What's wrong:**
The `<input type="time">` uses the browser's native time picker which renders as a jarring, unstyled two-column scroll dropdown (hours on the left, minutes on the right with bright blue selection). It doesn't match the app's design language at all. Worse, it triggers `onBlur` → `saveField()` every time the user changes the hour, before they've had a chance to set the minutes. So changing time from 08:30 to 14:45 fires a save for "14:30" first, then another for "14:45".

**Why it's wrong:**

- Violates **Principle 1 (Expressive Simplicity)**: native browser widget has zero visual alignment with the app.
- Violates **Principle 9 (Speed = Perceived Intelligence)**: premature saves feel like the UI is acting before the user is done. The UI appears to misunderstand user intent.
- Violates **Core Philosophy**: the interaction feels mechanical and uncontrolled.

**Correct approach:**

- Replace with a custom inline time input: two adjacent number segments for HH and MM, separated by a colon. 24-hour format.
- Save only on blur of the entire time widget (not on each segment change).
- Allow keyboard entry: type digits directly, arrow keys to increment/decrement.
- Keep it compact (h-8, matches other booking fields).

### AP-005: Guest Avatar Removal — Unnecessary Popover for Single Action

**Screenshot:** `screenshots/guest-avatar-remove-popover.png`
**Severity:** Medium
**Component(s):** `PartyMemberPicker` — avatar mode removal
**Date added:** 2026-04-28

**What's wrong:**
Clicking a guest avatar circle opens a small popover showing just the name and an X button. This is two clicks to remove (click avatar → click X) for a single destructive action. The popover adds nothing — the name is already visible via tooltip/title, and the X should be accessible directly.

**Why it's wrong:**

- Violates **Principle 3 (Anticipation > Control)**: the popover is an unnecessary intermediate step.
- Violates **Principle 4 (Fluid Interaction)**: extra click for a simple action breaks flow.

**Correct approach:**

- Show a small X badge overlaying the avatar on hover (top-right corner).
- Click the X to remove instantly (single action, no popover).
- The avatar itself can show the full name via title/tooltip — no popover needed.

### AP-006: Add Member Popover — Checkbox Toggle Closes/Reopens + Ugly Visuals

**Screenshot:** `screenshots/add-member-checkbox-popover.png`
**Severity:** High
**Component(s):** `PartyMemberPicker` — add member popover
**Date added:** 2026-04-28

**What's wrong:**

1. **Popover closes on checkbox toggle.** Checking a trip member triggers `onChange` which updates parent state, causing a re-render that closes and reopens the popover. This creates a jarring flash every time a member is toggled.
2. **Raw checkbox styling.** The checkboxes are unstyled browser defaults — they don't match the app's design system.
3. **Overall visual blandness.** The popover is a plain white rectangle with text list items. No visual warmth, no member identity (no avatars, no color coding).

**Why it's wrong:**

- Violates **Principle 1 (Expressive Simplicity)**: looks like a debug panel, not a people picker.
- Violates **Principle 9 (Speed)**: the close/reopen flash feels broken, not intelligent.

**Correct approach:**

- Fix the popover close bug: use local state for selections and batch the `onChange` call, OR ensure the Popover stays open during toggling (the controlled `open` state must not be reset by parent re-renders).
- Replace raw checkboxes with styled toggle rows: member row with small avatar initials circle + name, highlighted background when selected, click anywhere on the row to toggle.
- Add visual identity: show avatar initials circles next to member names, matching the colors used in the main display.

### AP-007: Booking Fields — Oversized Inputs That Waste Space and Mislead

**Screenshot:** `screenshots/booking-fields-oversized.png`
**Severity:** High
**Component(s):** `BookingDetailsSection` — Time, Cost, Confirmation, Who booked fields
**Date added:** 2026-04-28

**What's wrong:**
Input fields stretch to fill their grid column regardless of expected data length. The Time input (5 characters: "08:30") occupies ~50% of the panel width. The Cost input (typically 4-7 digits) and Confirmation code (6-15 characters) each stretch across 50%. "Who booked" is a full-width dropdown for a single name. The result is massive empty space inside each field, making the form look generic and unfinished.

Worse, the Time field's clickable area is misleading: the border wraps the entire width, but only the tiny HH and MM segments respond to clicks. Clicking the dead space between the numbers and the clock icon does nothing — the user expects the whole bordered area to be interactive.

**Why it's wrong:**

- Violates **Principle 1 (Expressive Simplicity)**: fields look like auto-generated form scaffolding, not a designed component. A "right-sized" field communicates its expected data through its width — these communicate nothing.
- Violates **Principle 5 (Clear Hierarchy)**: all fields have the same oversized treatment regardless of data type. A 5-character time code and a free-form note both stretch full-width.
- Violates **Principle 8 (Dense Where Needed)**: this is an inline edit panel inside an itinerary card. Space is at a premium. Stretching "08:30" across 300+ pixels wastes it.
- Violates UX best practice: Baymard Institute research shows that field width is a strong cognitive signal — users infer expected input length from visible field size. Mismatched sizing increases abandonment and confusion.

**Correct approach:**

- **Right-size every field to its data type.** Time: ~6ch wide. Cost: ~10ch. Confirmation: ~14ch. Use the CSS `ch` unit or fixed max-widths.
- **Make the entire Time widget clickable.** Clicking anywhere in the bordered area should focus the nearest segment — the border implies interactivity.
- **Reflow the layout** to pack more fields per row. Time + Cost + Confirmation can fit on one row at desktop widths. "Who booked" can share a row with Guests.
- **Reference:** Google Calendar event time picker, Airbnb reservation details, TripIt booking cards — all use tight, data-matched field widths.

### Motion / Animation Issues

_Patterns with missing, jarring, or excessive animation. Violates Principle 2 (Motion as Guidance)._

_(No entries yet)_

### Mobile / Touch Issues

_Patterns that don't work well on touch devices — small targets, missing hover alternatives, scroll jank._

_(No entries yet)_

### Generic AI Aesthetics

_Patterns that look like default AI-generated UI: gradient text, glassmorphism, dark glows, identical card grids, hero metric dashboards._

_(No entries yet)_

---

## Quick Reference: Design Principles (from DESIGN.md)

For easy cross-referencing when writing entries:

1. **Expressive Simplicity** — If it looks like a default component, it's wrong
2. **Motion as Guidance** — Animation is functional, not decorative
3. **Anticipation > Control** — UI suggests the next action, doesn't wait
4. **Fluid Interaction Model** — No hard boundaries between sections
5. **Clear Hierarchy** — One thing is primary, everything else supports it
6. **Tactile but Controlled** — Subtle texture, never noisy
7. **Right-Sized Fields** — Field width signals expected data length; dead space inside a border is a lie
8. **Dense Where Needed** — Progressive disclosure, calm by default
9. **Speed = Perceived Intelligence** — Optimistic updates, instant feedback
