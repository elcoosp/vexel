# ADR 0007: AI-Mode-gated loader, per-feature lazy chunks and the inline `en` fallback catalog

| Field          | Value                                        |
| -------------- | -------------------------------------------- |
| Status         | Accepted                                     |
| Date           | 2026-12-05                                   |
| Milestone      | [M11](../../milestones/M11.md)               |
| Audit findings | PERF-01, PERF-08                             |

## Context

Pre-M11 the content entry was a single 538.9 kB bundle (188 kB gzip,
measured) injected at `document_start` on every matched Google page,
including plain web search: all nine compiled locale catalogs, `franc-min`,
`marked` and `motion` shipped in every payload, and every feature booted
eagerly through `features/registry.ts` static imports. README claimed
18.93 kB. M11 budgets: loader ≤ 3 kB, initial AI-Mode payload ≤ 60 kB gz,
per-feature chunk ≤ 25 kB gz, 0 nodes/0 listeners on non-AI-Mode pages.

## Decision

1. **`content.ts` is a classic-script loader with zero static imports.**
   The manifest registers `content.js` as a classic script; a classic
   script cannot execute a static `import` statement, so Rollup factoring
   even one shared helper into a chunk crashes the loader at
   `document_start` (observed with the shared `ai-mode-url` predicate in
   the first build). The loader therefore inlines its own copy of the
   AI-Mode URL rule (`udm=50` / `atvm=1` on `/search`) and NOTHING else.
   The canonical predicate stays in `features/ai-mode-url.ts`; both
   implementations are pinned by the same test cases
   (`loader-activation.test.ts`, `google-ai-mode-adapter.test.ts`), so
   drift fails a suite.
2. **Activation gate = URL only, evaluated at `document_start`.** The
   loader imports `boot.js` via `import(chrome.runtime.getURL('boot.js'))`
   — an absolute extension-origin URL — and stays dormant otherwise
   (0 nodes, 0 listeners). The structural probe remains INSIDE the boot
   path: the M7 adapter's `detect()` still drives the feature `when`
   predicates and the health ledger. Consequence: an AI Mode page whose URL
   carries neither `udm=50` nor `atvm=1` stays dormant — the M188 drift
   machinery is the designated future owner of structural re-activation.
   This converts the M7 "non-AI-Mode Google pages stay untouched" feature
   gate into a payload guarantee: features that were "inert" on plain
   search (paste, virtualization, recents) now load nothing at all.
3. **Per-feature chunks behind the M6 sync contract.**
   `features/registry.ts` loads every feature module through `import()`
   (one Rollup chunk per feature, shared modules factored out). `init`
   still returns a dispose SYNCHRONOUSLY: the chunk resolves in the
   background, the real init runs then, and a dispose called before the
   chunk resolved cancels the pending init (M2's dispose-everything
   contract holds in both orderings). A failed or throwing chunk load is
   logged through the M5 logger; the guard's `degraded()` set stays
   synchronous and cannot record async failures — a documented tradeoff,
   revisited when the bridge v2 work hardens the guard API. Preload hints
   for the composer-critical chunks (palette, repair) fire from `boot.ts`
   before the host boot, overlapping the fetch with settings/locale work.
4. **The `en` catalog is the inline fallback; every other catalog is a
   chunk.** lingui 6 catalogs are hash-keyed and the `t` macros compile to
   hash ids at build time, so M11.md's "tiny `en` fallback inline" is
   delivered as the full `en` catalog statically loaded in `i18n.ts`
   (~9 kB gz — a source-keyed partial map can never match a macro-compiled
   hash id). The other eight catalogs load through `import.meta.glob` on
   demand; `ensureLocale(locale)` memoizes the load and re-activates.
5. **`motion` is replaced by `features/waapi.ts`** — a ~200-line WAAPI
   helper implementing exactly the shapes the features used (tween
   `duration`, cubic-bezier `ease`, analytic spring with underdamped/
   critically damped/overdamped cases, opacity/x/y/scale/width/height/
   rotate, `.finished`, cancel-on-replace). `franc-min` is replaced by a
   targeted locale-independent heuristic (non-Latin script → prose; Latin
   → vowel-share band) because the repair walker calls it synchronously on
   the streaming hot path. `marked` stays a dependency but loads lazily,
   memoized, on first preview render.
6. **Budgets are enforced by `scripts/check-size-budgets.mjs`** (gzip via
   `node:zlib`), not by the `size-limit` npm package: the gate is
   deterministic, adds no supply-chain surface (the M22 direction), and the
   same run regenerates `docs/bundle-budgets.md` (the documented on-demand
   chunk inventory) and rewrites the README build-output block from the
   real dist. CI runs it as the `pnpm size` step.

## Measured result (this ADR's numbers, `pnpm size`)

| File         | Gzip    | Pre-M11             |
| ------------ | ------- | ------------------- |
| content.js   | ~0.3 kB | 188 kB (single bundle, every matched page) |
| boot.js      | ~24 kB  | —                   |
| feature chunks | 1.9–13 kB each | —      |
| locale catalogs | lazy (en inline) | all 9 eager |
| franc-min    | removed | ~40 kB eager        |
| marked       | lazy    | ~15 kB gz eager     |
| motion       | removed | ~90 kB raw eager    |

## Consequences

- Non-AI-Mode Google pages: 0.3 kB gz injected, 0 nodes, 0 listeners.
- AI-Mode initial payload: loader + boot ≈ 25 kB gz (budget 60 kB).
- Time-to-interactive: the loader gate costs ≤ 0.05 ms p95 and the boot
  critical path (adapter + host construction) ≤ 5 ms p95 — both pinned by
  `bench/loader.bench.ts`; feature chunks resolve on idle after first
  paint instead of blocking `document_start`.
- Firefox: dynamic `import()` from a classic content script is the
  M11.md-named risk; the Chromium path is exercised by the Playwright e2e.
  The rollback path is a revert of the loader split (no stored-data
  impact, no migration).
