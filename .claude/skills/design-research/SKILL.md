# Design Research Skill

Research-first methodology for UI/UX design work on shtabtravel. This skill ensures that every design decision is grounded in real-world references, user flow analysis, and competitive awareness — not guesswork.

## When to Use

Load this skill **before dispatching to the designer agent** for any of these tasks:

- "Improve this component"
- "Redesign this section"
- "Make this better"
- "This doesn't feel right"
- Any non-trivial UI/UX change (not a simple color/spacing fix)

The orchestrator performs the external research (web searches, reference gathering) and passes findings to the designer agent as context.

---

## Core Philosophy

**"Improve" is never a visual tweak. It is a user flow decision.**

When a user asks to improve a component, they are not asking for:
- A different color
- A different font
- Slightly adjusted spacing
- An animation added on top

They are asking for:
- A better understanding of what the user is trying to accomplish
- Fewer steps to accomplish it
- A more intuitive flow that feels native
- Removal of friction, confusion, and unnecessary choices

**The goal is: smooth, native, minimum clicks.** Every design decision flows from understanding the user's intent and removing obstacles between intent and action.

---

## Research Protocol

The orchestrator runs these steps before dispatching to the designer. Results are included in the designer prompt as research context.

### Step 1: Anti-Pattern Check

**Read `frontend/design-antipatterns/ANTIPATTERNS.md` first.**

Check whether the component being changed has documented anti-patterns. If it does, the designer must avoid repeating them. Include relevant anti-pattern entries in the designer prompt.

### Step 2: Gather External References

Search design platforms for how similar UI elements are implemented in polished products. The goal is not to copy — it is to understand the range of approaches and identify what works.

**Where to search:**

| Platform | What to look for | Search strategy |
|----------|-----------------|-----------------|
| **Dribbble** | Visual patterns, interaction details, micro-animations | Search: `[component type] + travel app`, `[component type] + planning tool` |
| **Behance** | Full case studies with UX rationale | Search: `travel app UX`, `itinerary planner design`, `[component] UX case study` |
| **Mobbin** | Production app screenshots, real-world patterns | Search by component type (cards, forms, navigation, booking) |
| **Refero.design** | Curated web design references | Browse by component category |

**Search queries to run** (adapt to the specific component):
1. `[component type] travel app design` (e.g., "booking card travel app design")
2. `[component type] best UX patterns` (e.g., "inline editing best UX patterns")
3. `[similar app name] [feature]` (e.g., "Google Travel itinerary view")

### Step 3: Study Competitor Implementations

Look at how established travel/planning apps handle the same UI element:

| App | Why it matters | What to check |
|-----|---------------|---------------|
| **Google Travel** | Baseline for travel itinerary UX | Itinerary layout, place cards, day organization |
| **TripIt** | Business travel focus, efficiency-driven | Dense information display, trip timeline |
| **Wanderlog** | Closest competitor — collaborative trip planning | Day planning, location cards, map integration |
| **Airbnb** | Best-in-class travel UX, booking flow | Booking cards, photo display, review patterns |
| **Apple Maps** (guides) | Native feel, smooth interactions | Place cards, list management, inline actions |
| **Notion** | Flexible planning surface | Inline editing, drag/reorder, progressive disclosure |

**For each competitor, note:**
- How many clicks/taps does the equivalent action take?
- What information is shown by default vs. on interaction?
- How does the component handle different states (empty, loading, populated, error)?
- What feels good about their approach? What feels clunky?

### Step 4: Analyze the User Flow

Before touching visuals, map out the user's journey through the component:

1. **Entry point:** How does the user arrive at this component? What was their previous action?
2. **Primary task:** What is the user trying to accomplish right now?
3. **Happy path:** What is the minimum number of steps to complete the task?
4. **Current friction:** Where does the current implementation add unnecessary steps?
5. **Exit point:** Where does the user go after completing the task? Does the component support that transition?
6. **Edge cases:** Empty state, error state, partial data, first-time use.

**Count the clicks.** The current implementation vs. the proposed improvement. If the click count isn't lower (or the perceived effort isn't reduced), the "improvement" isn't one.

### Step 5: Synthesize Research into Design Context

Compile findings into a structured brief that gets passed to the designer:

```
## Design Research Brief

### Component: [name]
### Task: [what the user asked for]

### Anti-Patterns to Avoid
[Entries from ANTIPATTERNS.md relevant to this component]

### External References
- [Link/description 1]: [What's good about this approach]
- [Link/description 2]: [What's good about this approach]
- [Link/description 3]: [What's good about this approach]

### Competitor Analysis
- [App 1]: [How they handle this — clicks, layout, states]
- [App 2]: [How they handle this — clicks, layout, states]

### User Flow Analysis
- Current flow: [step count, friction points]
- Proposed improvement: [how to reduce friction]
- Click count: [current] -> [target]

### Design Direction
[1-2 sentence summary of the recommended approach based on research]
```

---

## What Good Research Looks Like

**Good:** "Wanderlog shows booking status as a small badge on the location card itself — no need to open a panel. Airbnb uses inline confirmation codes with copy-to-clipboard. Both approaches are 0-click for viewing status. Our current implementation requires opening an inspector panel (2 clicks). We should show status inline."

**Bad:** "I looked at some travel apps and they have nice UIs. I recommend making our cards look better."

Research must be specific, comparative, and actionable. Vague observations are not research.

---

## When to Skip Research

Full research is not needed for:

- Bug fixes ("this button is misaligned")
- Token/color corrections ("this should use `bg-primary` not `bg-brand`")
- Accessibility fixes ("add aria-label to this icon button")
- Direct instructions with no ambiguity ("make this text bold")

If the user's intent is clear, the change is mechanical, and no UX judgment is required — skip research and go directly to implementation.

---

## Passing Research to the Designer

The orchestrator includes the research brief in the designer agent prompt. Example:

```
Design Research Brief:
[... compiled findings ...]

Task: Improve the booking details section on itinerary location rows.
Based on the research above, redesign the component to reduce click count
and show booking status inline. Check antipatterns catalog before and
during Playwright verification.
```

The designer agent then uses this context alongside DESIGN.md and its own Phase 2 (Read the Design System) to make informed design decisions.
