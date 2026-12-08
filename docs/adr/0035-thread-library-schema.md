# ADR 0035 — Thread library: schema v1 over the M61 export turns, one sealed envelope, structural dedupe (M108)

- Status: accepted (M108, milestones/M108.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: 2029 Q1 (M108 window); recorded in the repo at the M108 milestone PR

## Context

M108 asks the repository to "Create an opt-in local library of conversations in extension-origin storage with import from the page, JSON round-trip, dedupe, tags and collections." The stored shape is expensive to reverse: it becomes the migration surface M109 (library search), M110 (auto titles), M111 (memory notes) and M122/M123 (compare, branching) all build on, and the privacy posture (what reaches chrome.storage) is the kind of decision that must never be relaxed after the fact.

## Decisions

1. **Schema v1 rides the M61 export turns, not a parallel shape.** `LibraryThreadV1` stores `ExportTurn[]` — the exact document the export dialog already builds (`collectExportSource` → `buildExportDocument`) — plus library metadata (title, source/model, tags, collection, pin/archive, hash, size). Capture IS an export build; import from the page reuses the M61 `vexel.export/v1` validator (`parseExportJson`, fail-closed). There is no second turn model to keep in sync, and every export improvement lands in the library for free.

2. **One sealed envelope at rest (the M94/M20 discipline).** The whole thread list is AES-GCM ciphertext through the offscreen vault; `vexel:thread-library:v1` never holds plaintext (the storage def refuses non-envelope values, so a regression cannot silently write plaintext). Plaintext exists only in memory and on the extension-internal rpc wire. The key is the non-extractable CryptoKey in extension IndexedDB; Forget-everything wipes the key and the envelope.

3. **Dedupe is structural: content hash over turns, ids excluded.** The fnv1a64 hash covers prompts, block kinds/texts/languages/levels/hrefs and attachment names — never turn ids — so a re-captured thread (fresh ids from a rebuilt response model) still dedupes onto its stored twin. `planCaptureThreads` answers a duplicate verdict instead of writing a second row; `always-add` exists for the import path, which wants idempotent re-imports of a full bundle to count, not skip.

4. **Import is fail-closed; export is exact.** `parseLibraryJson` refuses a foreign schema or ONE corrupt row (never a partially-trusted import); the round-trip `serializeLibraryJson` → `parseLibraryJson` is byte-identical over every field (pinned by the unit suite). Import restores the bundle's library metadata (tags/collection/pin/archive/title) onto the captured rows by content hash.

5. **Retention keeps user intent, not just recency.** Pinned threads always survive the configured cap; archived rank below live threads but above deletion (deletion is explicit). The byte budget refuses pathological stores with the typed `quota-exceeded` error instead of silently evicting user data — the library is user content, not a cache.

## Measured evidence (Linux, Node 24, `pnpm bench`)

| Measurement | Result | Budget |
|---|---|---|
| planCaptureThreads, 200-turn thread | 0.51 ms p95 | < 1000 ms p95 (acceptance 2; the background wire runs it off the page's main thread) |
| planCaptureThreads dedupe vs 500 threads | 0.51 ms p95 | ≤ 50 ms p95 |
| queryLibrary over 500 threads | 0.17 ms p95 | ≤ 10 ms p95 |
| serializeLibraryJson, 200 threads | 0.02 ms p95 | ≤ 100 ms p95 |

## Consequences

- M109 (library search) and M110 (auto titles) consume `LibraryThreadV1` and `threadSummary` — the list wire carries summaries only, so list performance does not depend on thread size.
- Auto-capture is a second opt-in (`library.autoCapture`) on top of `library.enabled`; the streaming→complete edge rides the M10 observer hub (no timers), keeping the no-polling invariant.
- A future schema v2 migrates forward through the M3 facade's version chain; the sealed-envelope shape makes the ciphertext format itself version-agnostic.
