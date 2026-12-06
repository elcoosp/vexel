# ADR 0018 — Framework-free Shadow-DOM primitives and a self-owned position engine (M30)

- **Status:** Accepted
- **Milestone:** M30 (milestones/M30.md), 2027 Q3 window
- **Deciders:** UI track

## Context

M30 calls for a small, accessible, framework-free component set — Button,
IconButton, Menu, Listbox, Popover, Dialog, Tooltip, Toast, Tabs, Input,
Switch, Chip — as custom elements with token-based styling, plus a
"positioning engine (flip/shift/size) with collision detection against
viewport and Google's sticky regions." The milestone's risk note suggests
reusing the Popover API, `<dialog>` and CSS anchor positioning "natively
when available".

Constraints that shaped the decision:

- The content bundle ships to three engines (Chromium, Edge, Firefox MV3);
  Firefox has no CSS anchor positioning, and `<dialog>`'s top-layer cannot
  host Google-page-adjacent overlays with our z-index budget.
- The palette positions against a live Google composer (width-coupled,
  sticky-bar-aware) and repositions on every scroll/resize frame.
- The test pyramid runs the same component code in happy-dom and linkedom
  plus real Chromium/Firefox; behavior must be deterministic and testable
  headlessly.
- Vexel is private-by-construction and budget-driven: no new runtime
  dependency was acceptable for UI primitives.

## Decision

1. **Framework-free custom elements on a shared base.** `VxElement`
   (packages/ui/src/components/base.ts) owns reactive props
   (attribute ⇄ property with typed coercion and reflection), composed
   cancelable CustomEvents, and shadow-root construction with the shared
   M29 tokens stylesheet (`adoptVexelTheme` — one parse per document,
   `<style>` fallback where constructable sheets are unavailable). Each
   primitive renders its REAL native interactive element (button/input)
   with `part=` surfaces; hosts restyle through parts and `--vx-*`
   variables only.
2. **Self-owned position engine** (`position.ts`): pure rect math with
   flip → shift → size → sticky-avoidance phases. Sticky regions
   (`avoidRects`) participate in the flip-fit check, which is what the
   palette actually needs (a panel flips above Google's sticky composer
   rather than nudging into it). DOM glue (`positionFloating`) is a thin
   adapter; the math is unit-tested headlessly with no DOM at all.
3. **No runtime dependency.** The full twelve-primitive library builds to
   **7.5 kB gz** (gallery bundle, all primitives — a strict superset of any
   first-screen subset), far under the plan's 12 kB budget. `sideEffects:
   false` keeps tree-shaking honest.
4. **Realm-repair in the base class.** linkedom fires connectedCallback
   only for the root of an inserted subtree; `VxElement` repairs
   descendants after its own connect (idempotent in every realm).

## Consequences

- Keyboard/ARIA patterns (menu, listbox, dialog trap/restore, tabs) have
  exactly one owner; M31's focus manager, live-region service and
  reduced-motion switch extend the same seam.
- axe-core (dev-only, MPL-2.0) gates the gallery and the popup in the
  browser suite: 0 serious/critical is a required check.
- We accept maintenance of the engine and patterns instead of a dependency;
  the pure-function core keeps that surface small and testable.
- Native `<dialog>`/anchor positioning remain escape hatches per
  placement if budgets ever demand them; the engine's contract
  (`computePosition`) is pure and replaceable.
