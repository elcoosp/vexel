# ADR 0044 — Compare answers: normalized-paragraph alignment over one bounded LCS, sides from the M60/M108 seams, zero new transport (M122)

- Status: accepted (M122, milestones/M122.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: 2029 Q2 (M122 window); recorded in the repo at the M122 milestone PR

## Context

M122 asks the repository to "Compare two answers (regenerations, branches or threads) with text and code diffs and a merge-to-notes workflow." Three decisions shape it: how paragraphs align (the acceptance criterion "Alignment correct on fixtures."), where the two sides come from without growing the wire, and what the code diff runs on so "Diff of 1k-line code responsive" holds on the page's main thread.

## Decisions

1. **Semantic alignment = LCS anchors over normalized paragraphs + token-similarity pairing between anchors.** An exact-match LCS alone never pairs a rewording (every reworded paragraph collapses to only-a/only-b noise); a plain zip loses insertions. The implemented two-phase algorithm anchors the normalized-equal paragraphs (whitespace collapsed — reflow never breaks the alignment) and pairs the gap paragraphs order-preserving by token-set Dice overlap (threshold 0.5 — same topic, different wording). A changed paragraph's texts are BY DEFINITION unique points per side, so "Highlight unique points per side." falls out of the same rows. The line diff trims the common prefix/suffix and runs a bounded Int32Array LCS; past 4M cells it degrades to whole-side rows instead of hanging. Zero dependencies (the M1 zero-dep core rule; a diff library would also ship the extension chunk over the M11 25 kB gz budget).

2. **The sides ride the EXISTING seams — no new transport, no new storage.** This thread's answers project from the adapter's M49 response model through the same M60 turn-source mapping the citations panel and the copy model feed; threads project from the M108 library (`library.query` summaries for the picker, `library.thread` for exactly the two picked bodies, cached per open). The panel is a registered feature (`compare`, kill switch `features.compare`, default on) listening for the rail header's `vexel-compare-open` — the citations panel's event pattern. It stores nothing (no inventory entry), fetches nothing (no network primitive), and the "merge-to-notes workflow" lands as the clipboard Markdown export the user pastes anywhere — no new notes schema in this milestone (deferred to the memory-notes track, M111).

3. **The code diff renders through the M52 pure tokenizer in the panel; the pure layer stays DOM-free.** Code blocks pair by language (any overlap — a fully rewritten same-language block is still the changed twin) with per-pair `diffLines` rows; the panel's renderer walks `tokenizeCode` (the export dialog's trusted seam) and an unknown language degrades to plain text. The 1k-line budgets are measured and enforced by `compare-answers.bench.ts` (hunk 0.49 ms p95, no-common 8.1 ms p95 measured vs 10/40 ms budgets — both far under the 100 ms INP envelope).

## Measured evidence (Linux, Node 24, `node packages/extension/bench/compare-answers.bench.ts`)

| Measurement | Result | Budget |
|---|---|---|
| diffLines, 1000-line TS blocks differing in one hunk | 0.49 ms p95 | ≤ 10 ms |
| diffLines, 1000-line blocks with no common lines | 8.15 ms p95 | ≤ 40 ms |
| buildCompareReport, 60-paragraph answers + 3 code blocks | 0.89 ms p95 | ≤ 15 ms |
| exportCompareMarkdown over that report | 0.18 ms p95 | ≤ 5 ms |

## Consequences

- The extension gains a comparison surface with NO new wire routes, NO new storage keys and NO new dependencies — the compare panel reuses the M49/M60/M108 seams only.
- Cross-language code blocks (one side labeled, the other not) stay unpaired and render as one-sided diffs — honest, never a misleading merged diff.
- M123's branch tree reuses the same library-seam discipline (tree over captures, actions through `library.act`), keeping the THREAD track's storage footprint at the M108 envelope.
