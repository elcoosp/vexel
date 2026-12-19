# ADR 0126 — The information architecture: one registry, disclosure tiers, the redirect-aware deep link

- **Status:** Accepted (M183)
- **Date:** 2026-12-19
- **Milestones:** [M183](../../milestones/M183.md) — Information architecture: unify surfaces, progressive disclosure
- **Deciders:** agent execution per ROADMAP §4.1

## Context

M183 asks to "rationalize popup, options, in-page dock and panels into a
coherent IA with progressive disclosure and a power-user mode", with
"no orphaned settings" and "power mode available" as the acceptance bar.
Before this decision the options page was one flat run of 23 schema
sections plus 10 static tool sections (profiles, doctor, AI managers,
drift, metrics, site access, policy, audit, capability matrix,
diagnostics) appended in accumulation order: nothing named where a
surface lives, nothing prevented a new settings section or tool section
from appearing without a home, and the only deep link was the M63
`#setting=<path>` anchor — which died silently for any setting that had
left the schema (M10 removed `repair.scanIntervalMs` together with the
polling it tuned).

## Decision

1. **The IA is one pure registry, not scattered markup.**
   `packages/extension/src/ia/registry.ts` owns `IA_GROUPS` (8 groups ×
   tier core/advanced/power × sections × surfaces), `IA_SURFACES` and the
   orphan checks (`findUnmappedSections`, `findDuplicateGroupSections`,
   `findDeadGroupSections`, `findDeadSurfaces`). The unit suite pins both
   orphan directions against the real `SECTION_ORDER`/`SETTINGS_FIELDS`
   and the real options.html, so a section without a group — or a group
   without a section — fails CI, not a user audit.
2. **Progressive disclosure is the tier, applied by the mount.** `core`
   groups render expanded; `advanced` groups render collapsed behind an
   `aria-expanded` toggle; `power` groups (`maintenance`: debug logging,
   doctor, diagnostics) render only under the new `advanced.powerMode`
   setting (default off). The options page keeps its framework-free HTML:
   `ia/options-ia.ts` is the idempotent mount that builds the nav rail
   from the registry, moves the freshly rendered schema sections and the
   static tool sections into their owning group, and re-runs safely on
   every M4 live-subscription re-render.
3. **One redirect-aware anchor resolver.** `resolveIaAnchor` handles
   `#setting=`, `#group=` and `#surface=` with an injected existence
   context; `IA_REDIRECTS` is the migration table (today one honest row:
   `repair.scanIntervalMs` → the context group, reason
   `removed-in-m10-observer-hub`). Unknown anchors answer `unknown` and
   are no-ops — no fabricated targets. The popup's "Open settings" entry
   composes its href through the same resolver
   (`ia/entry-points.ts`), so the entry point cannot drift from the
   registry.
4. **Power mode is a real setting and a guarded keyboard layer.**
   `advanced.powerMode` rides the M4 schema (validated, managed-overlay
   aware, documented in the generated `docs/settings.md`) and flips
   `data-power`/`data-density="dense"` plus the keyboard layer: `/`
   focuses search, `[`/`]` move between groups, `Alt+P` toggles the mode,
   `Escape` clears. The decision table is pure
   (`ia/keyboard.ts`) with the M37 editable/IME guards; only Escape
   passes through editable targets and nothing fires mid-composition.
5. **The proposal ships as generated docs.** `docs/ia.md` is generated
   from the registry (`scripts/generate-ia-docs.ts`) and byte-pinned by
   the docs-match test — the M4 settings.md discipline. The usability
   protocol (task list, n ≥ 10 sessions) stays in the milestone's task
   row: the agent cannot run human sessions, and this ADR does not claim
   them.

## Consequences

- Adding a settings section or an options tool section without
  registering it fails the unit suite — the "no orphaned settings" bar is
  now a CI property instead of a review promise.
- Group ids, surface ids and the redirect reasons are stable API for deep
  links: renaming them is a migration (`IA_REDIRECTS`), not a rename.
- The in-page dock and panel entry points are inventoried by the same
  registry vocabulary as they are unified (M184 side panel workspace,
  M185 omnibox), but this ADR deliberately does not move them: the
  options page + popup entry points are the ones this milestone owns.
- `since: '0.4.0'` on the new field follows the repo-wide convention that
  the literal is bumped only by a release cut; the version drift is
  tracked by the release rows (M12/M64), not by this milestone.
