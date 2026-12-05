# ADR 0004: versioned storage facade (`defineStore`) with injected ports

| Field          | Value                                        |
| -------------- | -------------------------------------------- |
| Status         | Accepted                                     |
| Date           | 2026-12-05                                   |
| Milestone      | [M3](../../milestones/M3.md)                 |
| Audit findings | SEC-10, PRIV-02, BUG-21 (quota path)         |

## Context

By the end of M0.2, extension state lived in ten files that each talked to
`chrome.storage` directly with the callback API: locale override (i18n.ts),
onboarding flag, recents (palette-files.ts), the opt-in thread cache
(instant-preview.ts), the connected-folder display name (local-fs.ts) and the
bridge pairing token (background.ts). BUG-21 was exactly this shape of bug —
a cache key computed once at init writing new threads under an old key — and
the M0 audit's quota path (`runtime.lastError` unchecked) was another. Every
later milestone that needs state (M4 settings, M20 privacy inventory, M21
extension-origin fs host, M94 prompt history, M108 thread library, M197 data
longevity) inherits the same risks unless reads/writes go through one seam
with versions, migrations and quotas.

## Decision

1. **One pure facade** at `packages/extension/src/storage/store.ts`:
   `defineStore({key, version, validate, migrations, fallback, maxBytes,
   evict})` returns `get/set/update/watch` over injected ports. Every API
   returns a `StorageResult` — **quota exhaustion and corrupt data are typed
   error codes, never throws** (M3 acceptance criterion).
2. **Versioned envelopes** `{__vexelStore: 1, version, updatedAt, data}`. A
   stored raw value without an envelope is legacy "version 0" and is pulled
   forward through the store's migration chain on first read; the next write
   upgrades the shape in place. This is what upgrades a v0.3.x profile with
   zero data loss (locale, onboarding state, recents, thread cache — pinned
   by fixtures).
3. **Injected ports** (`StorageAreaPort`, `KeyLockRunner`) keep the facade
   free of `chrome.*` so the whole semantics suite (migrations, quotas, LRU
   byte accounting, debounced watch, export/import, RMW concurrency) runs on
   an in-memory port — the same pure-package pattern as `@vexel/core`
   (ADR 0002). `promisifyChromeArea` adapts the callback-shaped
   `chrome.storage.*` API and maps `runtime.lastError` quota failures to the
   typed error.
4. **Atomic read-modify-write** under a per-key exclusive lock. Production
   uses `navigator.locks` (Web Locks API — cross-tab by origin, matches the
   "two tabs" risk in the milestone's test plan) with an in-process chain as
   the fallback. Lock domains are injectable so the concurrency test can
   prove the no-lost-update guarantee.
5. **Five namespaces** (`settings`, `recents`, `cache`, `secrets-ref`,
   `session`) defined in `storage/namespaces.ts` with per-namespace byte
   budgets and the four existing keys migrated (`vexel:locale`,
   `vexel_onboarded_v1`, `vexel:recent-files`, `vexel:thread-cache:v7`). Key
   names are unchanged so the PRIV-01 inventory stays authoritative.
6. **`watch()` debounces** bursty `storage.onChanged` traffic and returns an
   unsubscribe; `exportBundle`/`importBundle` produce the JSON bundle M63
   will need.

## Deviation from the milestone text (recorded, not silently dropped)

M3.md defines the `settings` namespace as the **sync** area. The PRIV-01
inventory in PRIVACY.md documents the locale override and the onboarding
flag as device-**local** `chrome.storage.local` entries, and the enforced
inventory test fails on undocumented keys/areas. Moving user preferences to
`chrome.storage.sync` would silently start leaving the device — a privacy
posture change that M4 (settings system) should make deliberately, with an
updated inventory row. The namespaces module therefore wires `settings` to
the local area today and carries the deviation in code comments; the `sync`
area adapter exists and the switch is a two-line change once the inventory
row is updated.

## Consequences

- Consumers wired in this milestone: recents (palette-files.ts), the
  onboarding flag (onboarding.ts) and the opt-in thread cache
  (instant-preview.ts) — the remaining chrome.storage call sites (popup.ts,
  i18n.ts, background.ts token) migrate on the same facade in M4 without
  further schema work.
- Storage keys, shapes-in-envelope and budgets are pinned by
  `test/unit/storage-facade.test.ts`; page-origin storage stays banned by
  `test/unit/no-page-storage.test.ts` (zero allowlist, with the documented
  `local-fs.ts` handle seam pending M21).
- Rollback: the facade wraps existing keys, so reverting the three wired
  consumers to their raw call sites restores pre-M3 behavior without data
  migration (envelopes are read as legacy v0 by any future reader).
