# ADR 0059 — The data-portability archive format: `vexel.data-export/v1` (M197)

- Status: accepted (M197, milestones/M197.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: M197 window; recorded in the repo at the M197 milestone PR

## Context

M197 asks for a complete user-data export "in documented formats", an import with validation and conflict handling, and a migration test matrix from every released schema. The format decision is expensive to reverse: every future section (and every third-party tool that wants to read a Vexel export) rides it. The repo's storage layer (ADR 0004) already versions per-key envelopes; what was missing is one portable, checksummed, human-inspectable container over all of them.

## Decision

1. **One JSON container, one version.** The archive is `{format: "vexel.data-export", version: 1, generator, exportedAt, sections, checksum}`. Sections carry their own schema id (`vexel.<name>/v1`), so a section can evolve independently of the container. Unknown section schemas are skipped on import, never applied — a newer Vexel's export stays readable by an older one without lying about fidelity.

2. **Canonical JSON is the checksum basis.** Object keys sorted recursively; SHA-256 over the archive without the checksum field. Canonical bytes make the checksum byte-stable across runs, and any flip fails `verifyDataExport` closed — corruption is reported, never silently truncated. `salvageDataExport` quarantines broken sections and keeps the sound ones (the M197 "corruption detection and repair tools" task).

3. **JSON only — no zip, no binary.** The archive stays diffable, greppable and streamable (`exportChunks`-style concatenation stays possible later). The heaviest realistic store (the 16 MiB thread-library budget) is well inside what canonical JSON handles (bench: 1.35 MiB archive round-trips in ~40 ms p95).

4. **What is NOT exportable is part of the contract.** The encrypted caches (`vexel:thread-cache:v7`, `vexel:skill-index:v1`), the bridge token reference, session state, the derived counters (`vexel:usage-insights:v1`, `vexel:mcp-invocations:v1`) and the consumed-once carry-over hand-off (`vexel:carryover:v1`) are excluded by policy (M20 privacy discipline), and the generated `docs/data-longevity.md` documents the exclusion. Sealed stores (prompt history, thread library, snippets, embeddings, rewrite feedback, memory notes, personalization rules, workflow runs) export their PLAINTEXT through the offscreen vault port — the gatherer never invents a storage key and never touches the ciphertext-only inventory shape.

5. **The migration matrix is a shipped harness, not a one-off test.** `packages/testkit/src/data-longevity/` runs the REAL `defineStore` chains over historical fixtures for every released schema version (the M3 legacy raw shapes, the thread-cache v1/v2 eras, the settings v4→v5 backfill) — the matrix grows a fixture per schema release instead of being rewritten.

## Consequences

- Third-party readers get one documented format (`docs/data-longevity.md`, generated from `SECTION_SCHEMAS` and pinned docs-match-code).
- The M111 memory notes joined the registry as a section when they landed, as did the rest of the persisted user state (personalization rules, context packs, session modes, workflow runs, imported deep-link workflows, security-lint suppressions, the skill-suggest mute record, tutorial progress) — no format change; the derived counters and the carry-over hand-off joined the documented exclusions instead.
- The extension gatherer reports skipped sections alongside the archive, so the user previews exactly what an export covers before sharing it (M197: "Bundles are reviewed by the user before sharing"). The completeness pin: every `VexelStores` leaf must be claimed as a section or a documented skip — no silent data loss.
