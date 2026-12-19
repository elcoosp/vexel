# Information architecture

Generated from `packages/extension/src/ia/registry.ts` (M183). Regenerate with `node scripts/generate-ia-docs.ts` — the docs-match test in `packages/extension/test/unit/ia-registry.test.ts` fails on drift.

The options page renders from the IA registry: every schema section and every options tool section lives in exactly one disclosure group ("No orphaned settings."), `core` groups render expanded, `advanced` groups collapse behind a disclosure toggle, and `power` groups appear only with the `advanced.powerMode` setting ("Power mode available.").

## Groups

| Group | Tier | Settings sections | Surfaces |
|---|---|---|---|
| `essentials` | core | general, input, shortcuts | `profiles-section` |
| `context` | core | context, repair, virtualization, history, library, budget | — |
| `privacy` | core | privacy, secrets, lint, piiRestore, imageIntake | — |
| `intelligence` | advanced | ai, embeddings, voice, audio | `ai-section` |
| `connectivity` | advanced | driftPatch, features, automation, bridge | `drift-section`, `site-access-section`, `capability-matrix-section` |
| `companion` | advanced | — | `policy-section`, `audit-section` |
| `transparency` | advanced | — | `metrics-section` |
| `maintenance` | power | advanced | `doctor-section`, `diagnostics-section` |

## Surfaces

| Surface | Kind |
|---|---|
| `profiles-section` | options-tool |
| `doctor-section` | options-tool |
| `ai-section` | options-tool |
| `drift-section` | options-tool |
| `metrics-section` | options-tool |
| `site-access-section` | options-tool |
| `policy-section` | options-tool |
| `audit-section` | options-tool |
| `capability-matrix-section` | options-tool |
| `diagnostics-section` | options-tool |

## Deep links and redirects

Anchors resolve through `resolveIaAnchor`: `#setting=<path>` for one settings row, `#group=<id>` for a group, `#surface=<id>` for a tool section. Moved or removed settings redirect to their current home ("Migration of settings locations with redirects."):

| Legacy anchor | Resolves to | Reason |
|---|---|---|
| `#setting=repair.scanIntervalMs` | `#group=context` | removed-in-m10-observer-hub |

## Power-user mode

`advanced.powerMode` (default off) reveals the `power` groups, switches the page to its dense layout (`data-density="dense"`) and activates the keyboard layer: `/` focuses search, `[` and `]` move between groups, `Alt+P` toggles power mode, `Escape` clears the search. Editable and IME-composing targets are guarded (the M37 BUG-07 discipline).

## Side panel workspace (M184)

The side panel (`side-panel.html` — the MV3 `side_panel` default path AND the fallback tab) renders from `packages/extension/src/side-panel/registry.ts`. Cross-tab state sync rides ONE versioned `chrome.storage.session` envelope; without a session area the controller degrades to echo-only ("Graceful fallback where unsupported."). The keyboard layer: `[` and `]` (or the arrow keys) move between views, `1`–`6` jump to a view, `Escape` is a no-op announcement — editable and IME-composing targets are guarded (the BUG-07 discipline).

| View | Data source |
|---|---|
| `files` | storage `vexel:recent-files` |
| `packs` | storage `vexel:context-packs:v1` |
| `library` | storage `vexel:thread-library:v1` |
| `tasks` | wire `fs.read` → `TODO.md` |
| `checkpoints` | wire `checkpoint.list` |
| `audit` | wire `audit.tail` |

Keyboard combos published by `resolveWorkspaceKey` (the surface renders this table): `[`, `]`, `1..6`, `Escape`.
