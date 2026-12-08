# ADR 0034 — On-device AI capability layer: typed detection, consent-gated downloads, no-remote-code fallback (M105)

- Status: accepted (M105, milestones/M105.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: 2029 Q1 (M105 window); recorded in the repo at the M105 milestone PR

## Context

M105 asks the repository to "Create one capability layer over browser built-in AI APIs (Summarizer, Writer, Prompt) and a WebGPU/WASM fallback, with detection, opt-in model downloads, and clear resource controls." The built-in AI surfaces are experimental and inconsistent: two vocabulary generations (`available|downloadable|unavailable` vs the legacy `readily|after-download|no`), different exposure per browser (Chromium-only today, absent in Firefox/Safari), and no exposure in service workers. Every later P4 milestone (M106 embeddings, M110 auto-titles, M115 PII redaction, …) must degrade gracefully on all of that. The shape is expensive to reverse: it fixes the detection vocabulary, the consent model and the fallback transport every AI feature will ride.

## Decisions

1. **Detection normalizes; it never probes beyond a port.** `detectCapabilities` maps any raw availability value through `normalizeAvailability` into the milestone's exact typed result (`available|downloadable|unavailable`), per API, with the engine that would serve a run *right now* (`native` / `fallback` / `none`). Unknown or foreign values degrade to `unavailable` — a browser shipping a third vocabulary cannot break the matrix.

2. **Runs plan through one pure table; downloads never happen at run time.** `planAiRun` evaluates: opt-in gate (`ai.enabled`, default off, re-checked by the background handler) → input guard → resource governor (battery < 20 % not charging, `saveData`) → native available → bundled fallback (summarize task) → downloadable-only degrades to `consent-required` → `no-capability`. A downloadable model is NEVER fetched implicitly by a run — the model manager's explicit, consented download is the only download path, which makes "Downloads require explicit consent and show size" (acceptance 2) structural rather than behavioral.

3. **The fallback engine ships inside the extension package and never touches the network.** The engine body (`ai-engine.ts`, a deterministic extractive summarizer) and its Worker transport (`ai-engine-worker.ts`) are bundled assets started lazily and idle-unloaded by the governor; the unit suite enforces the egress acceptance criterion twice — a static scan of the engine sources against `AI_EGRESS_BLOCKED_PATTERNS` (`fetch(`, `XMLHttpRequest`, `WebSocket(`, `sendBeacon`, `EventSource(`) and a zero-fetch inference run under a recording `globalThis.fetch`. No transformers.js/WebLLM dependency is accepted in this milestone (ROADMAP §4.1 rule 7: no dependency without a size/licence/provenance note; §11.7 reserves model-choice trade-offs for the maintainer): the Worker seam stays, the engine body is swappable without moving the seam.

4. **Model records are metadata only, unencrypted, and honestly attributed.** `vexel:ai-models:v1` stores id, label, lifecycle state, byte size and the sha256 of bundled engines — never weights or user content. Native (browser-managed) models verify as `browser-managed`; bundles with a manifest hash compare hashes; bundles without one are verified by the extension package signature. The size line renders even when bytes are null (the browser-managed notice) so the `size-must-be-shown` gate is always satisfiable in the UI.

5. **The run executes where the surfaces exist, with one signal.** The native port probes globalThis defensively (service workers answer `unavailable`); the fallback runs in the bundled Worker. Timeout and cancellation ride one `AbortSignal` deadline created per run; a native failure or a silent worker answers the typed degraded outcome, never a throw (acceptance 1).

## Measured evidence (Linux, Node 24, `pnpm bench`)

| Measurement | Result | Budget |
|---|---|---|
| detectCapabilities, 4-API matrix | 0.001 ms p95 | — |
| planAiRun, native path | 0.0003 ms p95 | ≤ 0.05 ms p95 |
| planAiRun, degraded path | 0.0002 ms p95 | ≤ 0.05 ms p95 |
| decideGovernor | 0.0001 ms p95 | ≤ 0.01 ms p95 |
| Extractive engine, 10 kB summarize | 0.243 ms p95 | ≤ 5 ms p95 |

## Consequences

- Every AI feature (M106+, M110, M113, M115, M130, M131, M137) consumes the same `planAiRun` verdicts, the same consent gates and the same egress contract; a feature that bypasses the layer fails the static egress scan and the inventory review.
- The neural engine class (transformers.js/WebLLM behind the same Worker seam) remains a maintainer-gated dependency decision; the seam's request/reply contract (`EngineRequest`/`EngineReply`) is the integration surface, so swapping the body is a package-only change.
- The `ai.enabled` opt-in doubles as the kill switch for the `ai.run` route (the handler answers `DENIED`), matching the M94 history pattern; capabilities/models/modelAct stay ungated because they are metadata the manager needs to explain the feature.
