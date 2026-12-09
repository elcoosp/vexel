# ADR 0042 — PII restore-in-answers: one shared thread map, a sealed ledger, and a DOM overlay that never permanently alters the host (M116)

- Status: accepted (M116, milestones/M116.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: 2029 Q2 (M116 window); recorded in the repo at the M116 milestone PR

## Context

M116 asks the repository to "Re-substitute placeholders with original values when rendering answers locally, so conversations stay readable while sent content stays redacted." The M115 map (ADR 0041) is deliberately memory-only, so M116 owns three new decisions: how the answer side SEES the map the composer side writes, how the map persists ("Secure local map stored per thread (encrypted) with TTL"), and how the overlay renders restored values without ever permanently altering the host page's DOM.

## Decisions

1. **One shared thread map, published through a module-level registry.** The M115 detector (`makeThreadPiiDetector`) gains an OPTIONAL `watch` hook fired after every fold; `initPromptLint` passes `publishPiiRestoreMap`, so the redaction that went out and the restore that comes back share ONE value-keyed map (ADR 0041's shape, untouched). The registry (`pii-restore.ts`) carries no behavior of its own — the copy model, the export collector and the overlay read through it, and the default policy state is DISABLED so every pre-M116 path is byte-identical until the user opts in.

2. **The ledger is ONE sealed envelope with TTL + cap — the M94 discipline, no new crypto.** Persistence rides the SAME ports the prompt history, thread library and embeddings use: `vaultEncrypt`/`vaultDecrypt` (AES-GCM 256, non-extractable key in IndexedDB, offscreen vault) over a new `vexel:pii-restore:v1` key inventoried in `docs/privacy/inventory.yml`. The ledger holds per-thread records (`{threadKey, map, updatedAt}`) with a configurable TTL (1–30 days, default 7 — the M20 cache default) capped newest-first at 50 threads. A null seal SKIPS the write (no plaintext fallback — ADR 0013's rule), a failed unseal answers an EMPTY ledger (fail closed), and the sealed envelope is validated on read (shape-checked records only). The unit suite pins "Original values never leave the device." byte-honestly: the ciphertext contains no plaintext fragment of a raw value.

3. **The overlay plans segments in pure code and renders them as Vexel-owned custom elements — and every teardown path restores the host byte-exact.** `planPiiOverlay` splits answer text into plain/restored segments (one regex pass over a string, never over live nodes); the wiring renders restored spans as `<vexel-pii-value>` (a custom element + `data-vexel-ui`, never a Google class or `jsname`) with a `role="note"` indicator, the raw-placeholder toggle (`piiRestore.showRawPlaceholders`) flips the span text to the `<KIND_N>` token, and the dispose path (kill switch, feature unload) restores each touched text node's ORIGINAL value from the tracked map and removes every inserted node and indicator style — "Overlay never alters Google's DOM text permanently." is a structural property, not a promise. Refreshes ride the M10 observer hub (the M60 rail's subscription — the ROADMAP's one-observer rule), and a failed pass degrades to the placeholders the site already renders (fail-open, the M114 bar).

4. **Copy/export honor the mode at the two TEXT SOURCES.** The M62 `turnToMarkdown` and the M52 `collectExportTurns` apply the registry policy (`keep-placeholders` verbatim — the default; `restore-values` re-substitutes) over prompts and block texts before rendering, so every copy action and every export format inherits the behavior from one seam. Unknown placeholders survive untouched in both modes (the map never fabricates a value).

## Measured evidence (Linux, Node 24, `pnpm bench` — pii-restore.bench.ts)

| Measurement | Result | Budget |
|---|---|---|
| planPiiOverlay, 3 kB answer, 20-entry warm map (8 restored spans) | 0.007 ms p95 | ≤ 1 ms |
| restore transform, 3 kB answer ('restore-values') | 0.007 ms p95 | ≤ 1 ms |
| ledger save (merge + TTL + cap over a 50-thread ledger) | 0.008 ms p95 | ≤ 1 ms |

## Consequences

- The M115 map's memory-only lifetime ends when the user opts in; the inventory gains exactly ONE key (`vexel:pii-restore:v1`), TTL'd, capped and wiped with the thread and by "Clear all Vexel data".
- The answer overlay is a registered feature (`pii-restore`, kill switch `piiRestore.enabled`, default off) with the same opt-in discipline as the M94/M108 stores.
- The copy/export seam is additive: a disabled policy is an identity transform, pinned byte-identical by the existing M62 golden fixtures.
- The stale-placeholder case (a `<KIND_N>` token whose record expired or was wiped) renders as plain text — never a fabricated value, never a broken overlay.
