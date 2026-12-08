# Vexel Keyboard Model (M31)

> Source of truth for keyboard operability. M31 acceptance: "Every surface
> fully operable by keyboard only." Every row is pinned by a test — the
> test path is named per row. Primitives' pattern behavior lives in
> `packages/ui/test/components/` (collections + overlays); surface wiring is
> pinned in `packages/extension/test/dom/`.

## Shared primitives (packages/ui)

| Control | Keys | Behavior | Test |
|---|---|---|---|
| `vx-menu` / `vx-menu-item` | `↓` `↑` `Home` `End` | Roving tabindex among enabled items; wraps | `collections.test.ts › menu` |
| `vx-menu` | `Enter` `Space` | Activates the focused item → `vx-select` | `collections.test.ts › menu` |
| `vx-menu` | `Esc` | Emits `vx-close` | `collections.test.ts › menu` |
| `vx-listbox` / `vx-option` | `↓` `↑` `Home` `End` | Roving tabindex over options | `collections.test.ts › listbox` |
| `vx-listbox` | `Enter` `Space` | Selects active option → `vx-change` (`multiple` toggles) | `collections.test.ts › listbox` |
| `vx-tabs` / `vx-tab` | `←` `→` `Home` `End` | Roving tabindex, automatic activation | `collections.test.ts › tabs` |
| `vx-dialog` (modal) | `Tab` `Shift+Tab` | Focus trapped inside the dialog, cycles | `overlays.test.ts › dialog` |
| `vx-dialog` | `Esc` | `vx-cancel` (cancelable) → `vx-close` | `overlays.test.ts › dialog` |
| `vx-dialog` | open / close | Initial focus = first focusable; focus restored to trigger | `overlays.test.ts › dialog` |
| `vx-switch` | `Space` `Enter` | Toggles via the native button (`role=switch`) | `controls.test.ts › switch` |
| `vx-button`, `vx-icon-button`, `vx-chip` | `Space` `Enter` | Native button semantics; every icon-only control has an accessible name (`label` property) | `controls.test.ts` |
| `vx-popover` | `Esc` | Closes with `reason: escape` | `overlays.test.ts › popover` |
| `vx-tooltip` | focus in/out | Shows on trigger focus with `aria-describedby` wiring | `overlays.test.ts › tooltip` |
| `vx-input` | all text keys | Native `<input>` inside; `Enter`/`Escape`/`Tab`/`Alt+N` handled by hosts | `controls.test.ts › input` |

## Palette (`/` skills, `@` files)

Focus starts in the search input. `Tab` moves through tabs → header
actions → rows (roving tabindex on `vx-option`). Arrows/`Home`/`End` move
the row selection (`document`-level handler drives `activeIndex` +
`aria-selected`); `Enter` inserts the selected row; `Esc` dismisses (BUG-19
suppression honored); `Alt+1…4` inserts a recent folder in the files mode.
The palette keeps Google's composer focused — the document-level handler
runs in the capture phase only while the menu is open.

## Code-save drawer

The path input takes focus on open (basename preselected). `Enter` commits
the save; `Esc` closes the drawer; `↓`/`↑` walk the autocomplete entries;
`Tab`/`→` accepts the highlighted suggestion; `Alt+1…4` picks a recent
folder; `Backspace` at a path segment start removes the whole segment.
Saving announces "Saving…" through the M31 live-region service and the
result through the toast (`role=status`, M18/BUG-04 contract).

## Onboarding tour

The tour is a `vx-dialog` modal: focus enters at the first control (Skip),
`Tab`/`Shift+Tab` cycle inside, `Esc` finishes the tour (persist + restore
focus to the composer). Demo chips are toggle buttons; the tour's actions
are real buttons.

## Notification centre (M33)

Notifications stack bottom-right on the M30 toast primitives; hovering or
focusing the region pauses every pending timer, leaving resumes them.
`Alt+N` toggles the last-50 history drawer (`role=dialog`, "Notifications"
accessible name); `Esc` closes it. Inside Vexel-owned editable surfaces
(the code-save path input) `Alt+N` keeps its host meaning (recent folders)
and does not toggle the drawer — the capture handler defers to the
`[data-vexel-ui]` editable target. Action buttons on a pill (Undo, Retry)
activate with `Enter`/`Space` like any button and dismiss the notification
when they run. `notify.test.ts › the history drawer` pins the shortcut path.

## Thread rail (turn navigation, M60)

The rail is the thread outline over the M49 response model: prompts, H2/H3
sections and code blocks with filenames, grouped per turn. It is an ARIA
tree — the container carries `role=tree` ("Thread outline"), rows are
`role=treeitem` with `aria-level` (1 = the turn's prompt/answer entry, 2 =
its sections inside a `role=group`), and the current entry is
`aria-selected`. The header holds the search input (filters the tree,
`Esc` clears, `Enter` jumps to the first match), the Export… action (M61
dialog) and the Collapse outline toggle.

Keys: `Tab` into the rail first hits the **Skip turn navigation** link
(M31) which jumps focus back to the composer. Inside the tree, `↑`/`↓`
walk the visible entries (roving tabindex), `Home`/`End` jump to the
ends, `→`/`←` expand/collapse a turn group (APG tree pattern; the chevron
does the same on click), `Enter` jumps to the turn (detached turns jump
to their root — the M59 index restores content on approach), and `n`/`p`
run next/prev prompt while `c`/`C` run next/prev code block through the
pure navigation table (`thread-model.ts › resolveRailNavigation`).

## Copy actions (M62)

Every turn head and code row in the rail carries a **Copy** affordance
(visually hidden until the row is hovered or the button itself is focused,
so keyboard users get it too). Activating it opens a `role=menu` surface
("Copy actions") with one `role=menuitem` per action — Copy turn / Copy
answer / Copy prompt / Copy code / Copy as context. `↓`/`↑` walk the items
(focus moves, wrapping at the ends), `Enter`/`Space` run the focused item,
and `Esc` closes the menu; an outside click closes it too
(`copy-actions.dom.test.ts › Escape closes`, `m62-rail-copy.dom.test.ts ›
every turn head carries the hover affordance`).

Global shortcuts (the M37 registry, remappable in settings → Shortcuts):
`Alt+Shift+C` copies the current turn as clean Markdown and `Alt+Shift+X`
copies it as a prompt-ready context block — the active rail turn when one
is selected, else the last turn. Both fire only outside editables (the
BUG-07 guard) and announce the result through the M33 toast with the size
in KB (`m62-rail-copy.dom.test.ts › Alt+Shift+C copies the last turn`).

## Motion

`prefers-reduced-motion: reduce` disables every spring/tween (the waapi
helper jumps to end states; primitive stylesheets ship `@media
(prefers-reduced-motion: reduce)` overrides). `docs/keyboard-model.md` is
the owner of that contract; `waapi-reduced-motion.test.ts` pins it.
