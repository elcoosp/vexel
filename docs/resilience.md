# Resilience: degradation matrix, auto-reconnect and self-healing stores (M186)

M186 ("Offline-first resilience and self-healing") defines how Vexel behaves
when a dependency fails, and makes the recovery automatic where it can be.
The primitives are shared and pure (`@vexel/core`), the wire-up lives in the
background service worker, and every failure mode has a failing-first test.

## The degradation matrix

`DEGRADATION_MATRIX` in `packages/core/src/resilience.ts` is the single
source of truth for what a user can still do when a dependency fails. One
row per failure mode, one cell per capability:

| Failure | What it means | Example capability impact |
|---|---|---|
| `bridge-unreachable` | the companion is not running | `apply` blocked; `paste`/`repair`/`export` full |
| `bridge-legacy` | an outdated companion answered | `apply` partial (legacy write path); the rest full |
| `network-offline` | the page/network is gone | `attach` blocked (web clipper, live capture); local work full |
| `storage-quota` | extension storage is full | retention evicts; writes fail soft |
| `storage-corrupt` | a store fails its schema check | self-heal from backup; search degrades to unindexed |
| `adapter-drift` | the host page changed | repair/paste fall back to conservative heuristics |
| `catalog-chunk-failed` | a locale chunk did not load | UI strings ride the inline `en` fallback |

Rules the matrix enforces:

- `status` is never `blocked` — the product must always be able to say what
  is wrong (the M38 doctor renders the finding with its fix action).
- `behavior` strings are technical English for logs, reports and the
  diagnostics bundle. They are never injected as UI copy (the M5 capture
  discipline); localized status copy lives in the catalogs.

Consumers: `degradationPlan(failure)` and `capabilityLevel(failure, capability)`.
The doctor (M38), the popup health mirror (M5) and the diagnostics bundle
(M5) answer from this one table so the status UX stays consistent across
surfaces.

## Auto-reconnect with backoff and state resync

`createBackoffSchedule` (core, `packages/core/src/backoff.ts`) is the delay
function: `base * factor^(n-1)` capped at `maxMs`, with bounded jitter
(`rng`-injected, so tests and the fuzz corpus are deterministic).

`createReconnectController` (core, `packages/core/src/resilience.ts`) is the
state machine over an injected probe and timer:

```
idle --start--> probing --ok (no failures)--> recovered (steady monitor)
                   |                            ^  |
                   fail                         |  fail (new outage)
                   v                            |  v
                waiting --backoff--> probing --ok (after failures)--> resync -> recovered
                   |
                   +-- maxAttempts failures --> given-up (start() resets)
```

- A throwing probe or listener is a contained failure, never an uncaught
  error (the "no uncaught errors in failure runs" acceptance).
- On recovery after failures, `onResync` runs exactly once — the dependent
  state that went stale during the outage is refreshed before steady
  monitoring resumes.

The production wire-up is `packages/extension/src/background/resilience-net.ts`:
`installBridgeResilienceMonitor()` probes the companion's `/v1/health`
(loopback, same seam as the doctor) with the legacy `/health` fallback,
resyncs the typed `bridge.health` round-trip once per recovery and publishes
the snapshot under the `vexel:resilience-status` storage key (PRIV-01
inventory) so the doctor, the popup mirror and the diagnostics bundle read
one status source.

## Self-healing stores

`defineResilientStore` (`packages/extension/src/storage/resilient-store.ts`)
wraps the M3 versioned facade with a mirror backup:

- Every successful read or write mirrors the raw envelope under
  `<key>:vexel-backup`.
- A corrupt or unreadable primary read (`schema-mismatch`,
  `storage-unavailable`) restores the backup **through the same migration
  chain** (the raw backup is copied onto the primary key and re-read by the
  inner store), then answers normally — the pinned acceptance "corrupted
  store recovers without data loss when backups exist".
- Without a usable backup the typed fallback answers and `healVerdict()`
  reports `fallback-active`; with a restore it reports
  `recovered-from-backup`.

## Failure injection tests

- `packages/core/test/resilience.test.ts` — matrix completeness (every
  failure mode has tested behavior), backoff math, controller transitions,
  throwing ports.
- `packages/extension/test/unit/resilient-store.test.ts` — corruption
  injection, backup restore, legacy-version backup migration, unreadable
  area, watch passthrough.
- `packages/extension/test/unit/bridge-resilience-monitor.test.ts` —
  snapshot publication, one-shot resync, hostile storage/probe/resync ports.
- `packages/extension/test/unit/resilience-status.test.ts` — the read side:
  corrupt snapshot shapes and a hostile storage area read as `null`, the
  shared surface mapping, and a round-trip of a record the monitor really
  published. The surface tests pin the consumption end: the doctor
  (packages/extension/test/unit/doctor.test.ts, `bridge.reconnect` check
  with a hostile port), the popup line and the diagnostics bundle
  (packages/extension/test/unit/diagnostics-bundle.test.ts, the snapshot
  rides the canary-clean bundle).

Run the walk-through without a browser: `node examples/resilience.mts`.
Benchmarks: `node packages/core/bench/resilience.bench.ts` (part of `pnpm bench`).
