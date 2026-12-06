/**
 * M26 (milestones/M26.md) — public seam of the custom fuzz harness.
 *
 * "Coverage-guided fuzz (jazzer.js or custom) for protocol validators and
 *  tarball extraction" — this is the custom implementation: a seeded,
 *  V8-coverage-guided fuzzer with a minimized-corpus regression loop.
 *
 * Entry points:
 * - `runFuzzSession` — the in-process runner (unit tests, workers);
 * - `getFuzzTarget` / `listFuzzTargets` — the target registry;
 * - `packages/testkit/src/fuzz/fuzz-cli.ts` — the nightly CLI parent
 *   (30-minute budget, watchdog, artifacts);
 * - `packages/testkit/corpus/` — the corpus, replayed by `pnpm test:unit`.
 */
export { createRng, fnv1a, type FuzzRng } from './prng.ts'
export {
  crashClassKey,
  DEFAULT_DICT,
  minimizeCrasher,
  mutateBytes,
  type CrashOracle,
} from './mutate.ts'
export { coverageEnabled, readNewKeys, takeSnapshot } from './coverage.ts'
export {
  craftUstarEntry,
  getFuzzTarget,
  listFuzzTargets,
  type FuzzOutcome,
  type FuzzTarget,
} from './targets.ts'
export {
  corpusDirs,
  ensureCorpusDirs,
  loadCorpusEntries,
  writeCorpusEntry,
  type CorpusEntry,
  type CorpusKind,
} from './corpus.ts'
export {
  runFuzzSession,
  type FuzzCrashRecord,
  type FuzzSessionOptions,
  type FuzzSessionSummary,
} from './session.ts'
