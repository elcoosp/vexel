# ADR 0045 — Branch tree: derived from library captures, metadata rides the M108 fields, one background route (M123)

- Status: accepted (M123, milestones/M123.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: 2029 Q2 (M123 window); recorded in the repo at the M123 milestone PR

## Context

M123 asks the repository to "Visualize and navigate conversation forks and edits as a tree and restore earlier branches." Three decisions shape it: where the tree's data comes from at all (the milestone's own risk — "host exposes limited branch info"), where favorites/pruning/annotations persist, and how the panel gets the tree without pulling every capture's body to the page.

## Decisions

1. **The tree is DERIVED from the M108 library captures — never from live host state.** The milestone's risk mitigation ("rely on library captures") is generalized into the design: families group by `normalizeBranchUrl` (origin + path + the `udm`/`q` parameters kept in a fixed order; volatile session parameters and fragments dropped — stable across input order, fail-closed for non-http), and within a family a prompt trie decides the fork points (two captures sharing a prompt sequence diverge at the first differing prompt; single-child chains compress so the shared path shows once). "Works with virtualization." holds by construction: the tree is a pure function of the captures — no DOM, no adapter state — the same discipline the M59 index established for detached turns.

2. **The library IS the persistence: favorite = pin, prune = delete, annotate = rename — no new storage key, no new schema, no inventory change.** The M108 thread record already carries `pinned` (the favorite), and `library.act` already routes pin/delete/rename. A separate branch-notes store would have added a sealed envelope, a privacy-inventory entry and a migration for metadata the library fields express today. Roots and forks are projections, not records: the panel refuses favorite/prune/annotate on them (a fork point is not a thing the library stores), so every mutation keeps a real `threadId` for the `library.act` routes. Prune reuses the armed double-press (the clear-all pattern).

3. **One background route computes the tree; the wire carries the flat node projection, never turn bodies.** `branches.tree` runs the pure `buildBranchTree` over the unsealed captures in the background (capped at 200 threads — the M108 retention cap), gated on `library.enabled` like every library.* route; the response is the flat `BranchNode[]` with `parentId` joins, titles and bounded previews (the panel never pulls 200 bodies). The panel renders the M60 rail's ARIA-tree discipline (role=tree/treeitem, aria-level/aria-expanded, roving selection) and the keyboard model over `planBranchNavigation`; jump is a local navigation (open the capture's source page), never a fetch.

## Measured evidence (Linux, Node 24, `node packages/extension/bench/branch-tree.bench.ts`)

| Measurement | Result | Budget |
|---|---|---|
| buildBranchTree, 200 threads / 20 families (240 nodes) | 1.03 ms p95 | ≤ 25 ms |
| buildBranchTree, one 50-fork deep family | 0.24 ms p95 | ≤ 10 ms |
| planBranchNavigation, 310 sequential steps | ≤ 2 ms total | ≤ 2 ms |

## Consequences

- The THREAD track's storage footprint stays at the M108 envelope — M123 adds NO storage key, NO inventory entry and NO schema migration; the tree is recomputed per open (sub-millisecond at the retention cap, measured above).
- Captures from the same conversation URL always land in one family even when the host mangles session parameters (the URL seam's fixed-order projection), and captures without a URL fall back to the first-prompt family — an imperfect but honest grouping the milestone's risk note accepts.
- Later consumers of the conversation history (M125 carry-over, M123+ branching UI) can reuse `buildBranchTree`'s trie/family projection instead of re-deriving fork detection.
