# ADR 0091 — Memory notes: one sealed curated store, store-derived preamble, approval-gated suggestions (M111)

- Status: accepted (M111, milestones/M111.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: 2029 Q1 (M111 window); recorded in the repo at the M111 milestone PR

## Context

M111 asks for "a transparent memory of user preferences and project facts with global/workspace scopes, viewer/editor, and suggested additions the user must approve", with the acceptance lines "No memory item is used without being visible in the UI", "Preamble stays within budget" and "Wipe is complete". Three decisions are expensive to reverse: where curated facts live at rest (the privacy surface M125/M138 stand on), how the composer attachment relates to the editor (the visibility contract), and how suggestions enter the store (the trust boundary between "the machine noticed" and "the user decided").

## Decisions

1. **One sealed envelope at rest, the M108 discipline.** `vexel:memory-notes:v1` holds ONE AES-GCM ciphertext envelope of the whole note map (namespace budget 256 KiB — curated facts are small, the budget refuses pathological stores instead of silently evicting user data). Plaintext notes exist only in memory and on the extension-internal wire. The pure schema (source, scope, expiry, M42 token cost) lives in `@vexel/core` (core/memory-notes.ts) so the tests and the example pin the same shape the panel renders.

2. **The preamble is DERIVED from the store, never tracked separately.** `buildMemoryPreamble` packs greedily by recency under the M42 budget against the exact final text (header included) and answers included/dropped/expired ids — so "no memory item is used without being visible in the UI" is structural: the attach path and the editor panel read the SAME store object through the manager's single load, and a note that is not in the panel's list cannot be in the preamble. Expired notes drop at attach time (the stale-memory mitigation); the workspace scope filter keeps global facts plus the active workspace's.

3. **Suggestions never touch the store.** `planMemorySuggestions` is deterministic string analysis (preference-shaped sentences, word-Jaccard dedupe ≥ 0.8 against existing notes, evidence kept, capped) over text the user explicitly pastes; `approveSuggestion` is the ONLY path a suggestion takes into the store, and the approved note is a USER note (it is the user's fact now). The on-device line is honest: no model weights, no network primitives.

4. **The attach rides the M87 `vexel-template-insert` seam** (user-consented, never the send button) with the preamble as a literal source — the same seam project-instructions uses — and the editor UI is a view-only surface (plan + actions as props, the DOM-test discipline) with search, bulk remove, approve/dismiss, wipe and the preamble preview with its token line.

## Measured evidence (Linux, Node 24, packages/core/bench/memory-notes.bench.ts)

| Measurement | Result | Shape bound |
|---|---|---|
| Preamble pack, 1,000-note store | single-digit ms p95 | ≤ 25 ms |
| Suggestion scan, 400-sentence thread | sub-ms per call p95 | ≤ 25 ms |
| Full wipe, 1,000 notes | linear, sub-ms | — |

## Consequences

- M125 (thread carry-over) and M138 (personalization) read the same sealed store and the same scope rules; a scope vocabulary extension (per-directory facts) rides the schema's `scope`/`workspaceId` pair without a migration.
- The expiry purge is explicit (`purgeMemoryNotes({ expiredOnly: true })`) — the review prompt the plan's risk table names can call it without touching live notes.
