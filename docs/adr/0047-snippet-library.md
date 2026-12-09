# ADR 0047 — Snippet library: one sealed envelope, `/snippet` rides the skills rows, all-or-nothing variables (M127)

- Status: accepted (M127, milestones/M127.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: 2029 Q3 (M127 window); recorded in the repo at the M127 milestone PR

## Context

M127 asks the repository to "Save code blocks and prompt fragments into a tagged library and insert them via `/snippet` with variables." Four decisions shape it: where snippets persist (a new storage key or a projection of an existing one), how the palette gets snippet rows without touching the M34 machine's golden contract, what "variable placeholders via the template engine" means given the M87 template engine does not exist in the repository yet, and how "Save from toolbar/thread" reaches the store without duplicating write paths.

## Decisions

1. **The snippet library is its own sealed store — one `vexel:snippets:v1` envelope, the M108 discipline.** Snippets are not library threads (a snippet has no turns) and not skills (no receipt/quarantine lifecycle), so reusing either shape would corrupt both contracts. The store is ONE AES-GCM envelope (`{enc:{iv,ct},updatedAt}`, the M94/M108 sealed-envelope rule): plaintext snippets exist only in memory and on the extension-internal rpc wire, and the key is inventoried (`docs/privacy/inventory.yml`), capped (200 entries × 64 kB content) and byte-budgeted. The kill switch is `features.snippets` (default ON — unlike M108's auto-capture, nothing is ever written without an explicit save click, which puts this feature in the citations/compare/branches group), and the background re-checks it on every `snippets.*` route — the M6 wire-gate discipline.

2. **The palette's `/snippet` namespace rides the EXISTING skills rows — zero machine changes.** The M34 machine is golden-script-pinned with a ≥ 90% coverage gate and a < 400-line module budget; adding a row kind or provider would break all three. Instead, the skills source merges one SkillItem per snippet (`./snippets-source.ts`), named `snippet: <title>` — typing `/snippet` filters the list to exactly these rows ("insert them via `/snippet`") — with the content carried locally (`smartContent`): the M34 activate table already inserts local-content rows byte-verbatim, which IS the "Insert preserves exact content." acceptance, for free. Preview comes from the row description (first lines + the variable names). A refused query (kill switch, old background) degrades to zero rows, never a skills failure.

3. **Variables are a self-contained `{{name}}` seam with an all-or-nothing expansion rule — the hand-off surface for the M87 engine.** The M87 prompt-template engine (workspace-aware variables) is NOT built yet, and it is not an M127 dependency; inventing a dependency would violate the plan. `snippetVariables`/`expandSnippet` define the narrow contract M87 can take over without a breaking change: plain-identifier `{{name}}` placeholders (anything else stays literal — fail-closed for prose full of braces), first-appearance order, and an expansion that REFUSES while any variable lacks a value — a partial payload is worse than none, and the unexpanded path returns the stored bytes verbatim (the same exactness the palette insert rides).

4. **Save-from-toolbar/thread are seams, not new write paths: the toolbar gets an injected dep, the panel saves through the M49 model, the background is the only writer.** `toolbar-core` gains an optional `saveSnippet(content, lang, path)` dep (absent → no button — benches and examples stay stub-only); the wired entry routes it through `snippets.save` with the exact `getSource()` bytes. The panel lists this thread's code blocks over the adapter's M49 response model (the same M122 seam) with one-click saves. Every save hashes the content (fnv1a64) and dedupes through the pure table — "Duplicates flagged." answers the EXISTING id, never a silent second row, unless the caller forces past the verdict. Sync is the versioned `vexel.snippets/v1` bundle over `snippets.export`/`snippets.import` (fail-closed parse; a workspace-folder mirror exports the same bundle through the M16/M21 write paths that already own filesystem access).

## Measured evidence (Linux, Node 24, `node packages/extension/bench/snippet-library.bench.ts`)

| Measurement | Result | Budget |
|---|---|---|
| searchSnippets, 200-entry store, common query | 0.25 ms p95 | ≤ 30 ms (the acceptance) |
| searchSnippets, empty query (recency ranking) | 0.14 ms p95 | ≤ 30 ms |
| planSaveSnippet over the full store (hash + caps) | 0.03 ms p95 | ≤ 1 ms |
| snippetSkillItems (palette projection) | 0.37 ms p95 | ≤ 5 ms |

## Consequences

- ONE new storage key, inventoried and generated into PRIVACY.md and the store listing in the same change; rollback is the M6 kill switch `features.snippets` plus the store's export/delete controls (the M20 "every key is erasable" rule).
- The palette's snippet rows appear one load after the M24 cache paint (the cache path carries no snippets) — the fresh answer lands in the same open; acceptable staleness documented here rather than growing the cache schema.
- M87 (template engine) can replace `expandSnippet`'s body wholesale: the panel and palette consume only the `{ ok, text, missing }` contract, and the M127 unit suite pins it.
