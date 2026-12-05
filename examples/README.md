# Vexel examples

Runnable, dependency-free examples for the shared packages introduced by
ROADMAP M1 (`@vexel/core`) and M2 (`@vexel/protocol`). They run on Node 22.6+
(type stripping is enabled by default on Node 24) with no build step:

```bash
node examples/core-pack.mts
node examples/protocol-rpc.mts
```

- `core-pack.mts` — pack a fixture folder with the same planner the bridge
  `/pack-folder` endpoint and the zero-server FS-Access path use, plus
  collision-safe `fence` and SKILL.md `parseFrontmatter`.
- `protocol-rpc.mts` — define a message with the schema DSL, validate a
  payload, and dispatch it through the typed background router with sender
  verification, exactly as `background.ts` does in the extension.

- `bridge-security.mts` — boot the M0.1-hardened bridge on a random port and
  walk its security gate: unauthenticated `/health`, credential-enforced
  routes (401), Host allowlist (421), origin pinning (403), symlink
  confinement and the shared write-deny matrix from `@vexel/core`.
- `storage-facade.mts` — the M3 versioned storage facade on an in-memory
  port: legacy v0.3.x migration, atomic read-modify-write under the per-key
  lock, the byte budget refusing an oversized write with the typed
  `quota-exceeded` error, and the export/import bundle.
- `settings.mts` — the M4 typed settings system: defaults derived from the
  replaced constants, precise validation errors on an invalid import, the
  managed-policy overlay (`chrome.storage.managed`), the import diff
  preview, and live propagation to subscribers.
- `diagnostics.mts` — the M5 developer-telemetry stack: a leveled logger
  with an in-memory ring buffer that redacts paths/prompts at capture, the
  feature guard that auto-disables a crashing feature after 3 faults in
  60 s, and the sanitized diagnostics bundle the popup reviews before
  copying (canaries prove nothing survives).
- `feature-host.mts` — the M6 feature host on synthetic capabilities:
  topological boot order with declared deps, cycle detection at
  construction, the per-feature kill switch flipping live (dispose +
  re-init), the `?vexel=off` page-level master switch, and reverse-order
  disposal.
- `adapter-google-ai-mode.mts` — the M7 adapter's pure half under plain
  node: AI-Mode URL detection (`udm=50` / `atvm`), the provenance-carrying
  selector table (primary vs fallback anchors), and the
  primary/fallback/missing confidence contract features consume.
  The DOM-querying half runs in the extension; see `docs/adapters.md`.
- `turn-state.mts` — the M9 turn-state machine under plain node: a recorded
  chunk timeline replayed through `adapter.turnState()` (adaptive
  quiescence window), the authoritative completion stamp, the debug-level
  decision log, and the `turn:complete` event.
- `observer-hub.mts` — the M10 observer hub under plain node: one
  MutationObserver, per-frame dirty-root coalescing, the hint accelerator
  (a no-op with nothing pending), and the perf counters the lab reads.
