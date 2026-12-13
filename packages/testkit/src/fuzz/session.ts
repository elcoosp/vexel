/**
 * M26 (milestones/M26.md) — the fuzz session runner.
 *
 * Deterministic, coverage-guided fuzzing loop for a single target:
 *
 * - inputs come from the seed corpus (mutated 80% of the time) or are
 *   generated fresh by the target;
 * - every run is classified `accepted` / `typed-rejected` / crash; a crash
 *   is minimized (delta debugging) and recorded under `artifactsDir` with
 *   `input.bin`, `meta.json` and a runnable `repro.mjs`;
 * - when `NODE_V8_COVERAGE` is enabled, `v8.takeCoverage()` flushes per-run
 *   block coverage and inputs covering unseen blocks of the target's source
 *   are persisted as corpus seeds; without coverage (unit tests) a
 *   deterministic hash-bucket novelty fallback keeps the corpus growing;
 * - `minutes` bounds wall-clock (the nightly budget), `maxInputs` bounds
 *   work (unit-test speed). Same seed ⇒ same ledger, always.
 */
import fs from 'node:fs'
import path from 'node:path'

import { coverageEnabled, readNewKeys, takeSnapshot } from './coverage.ts'
import { crashClassKey, DEFAULT_DICT, minimizeCrasher, mutateBytes } from './mutate.ts'
import { createRng, fnv1a } from './prng.ts'
import { getFuzzTarget, type FuzzTarget, type FuzzOutcome } from './targets.ts'
import { writeCorpusEntry } from './corpus.ts'

export interface FuzzCrashRecord {
  readonly classKey: string
  readonly errorName: string
  readonly message: string
  readonly firstStackLine: string
  readonly count: number
  readonly minimizedBytes: number
  readonly artifactDir: string
}

export interface FuzzSessionSummary {
  readonly target: string
  readonly seed: number
  readonly runs: number
  readonly accepted: number
  readonly typedRejected: number
  /** Inputs persisted as corpus seeds during the session. */
  readonly interesting: number
  /** Distinct crash classes (deduplicated by message + minimized shape). */
  readonly crashes: readonly FuzzCrashRecord[]
  readonly stoppedByTime: boolean
  readonly coverageGuided: boolean
}

export interface FuzzSessionOptions {
  target: string | FuzzTarget
  seed: number
  maxInputs: number
  /** Wall-clock budget in minutes; 0 disables the time stop. */
  minutes: number
  corpusDir: string
  artifactsDir: string
  /** Progress sink for the parent watchdog (one JSON line per run). */
  progressFile?: string
  maxInputBytes?: number
}

interface CrashState {
  readonly key: string
  readonly record: MutableCrashRecord
}

/** FuzzCrashRecord with a mutable counter for in-session deduplication. */
type MutableCrashRecord = {
  -readonly [K in keyof FuzzCrashRecord]: FuzzCrashRecord[K]
}

function writeArtifact(
  artifactsDir: string,
  targetName: string,
  classKey: string,
  input: Uint8Array,
  errorName: string,
  message: string,
  stack: string,
  seed: number,
  runIndex: number,
  kind: 'crash' | 'hang'
): string {
  const dir = path.join(artifactsDir, targetName, classKey)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'input.bin'), Buffer.from(input))
  const meta = {
    target: targetName,
    kind,
    seed,
    runIndex,
    errorName,
    message,
    stack,
    inputLength: input.length,
  }
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 2) + '\n')
  const repro = [
    '// M26 crash artifact — replay: `node ' + path.join(dir, 'repro.mjs') + '`',
    "import { getFuzzTarget } from '" + path.resolve(import.meta.dirname, 'targets.ts') + "'",
    "import fs from 'node:fs'",
    'const target = getFuzzTarget(' + JSON.stringify(targetName) + ')',
    'const input = fs.readFileSync(' + JSON.stringify(path.join(dir, 'input.bin') + '') + ')',
    'const result = target.run(new Uint8Array(input.buffer, input.byteOffset, input.length))',
    "console.log('no crash — outcome:', result.outcome, result.detail ?? '')",
  ].join('\n')
  fs.writeFileSync(path.join(dir, 'repro.mjs'), repro + '\n')
  return dir
}

function recordProgress(
  progressFile: string | undefined,
  runIndex: number,
  inputHash: string,
  startedAt: number
): void {
  if (progressFile === undefined) return
  const line = JSON.stringify({ runIndex, inputHash, startedAt, at: Date.now() }) + '\n'
  try {
    fs.appendFileSync(progressFile, line)
  } catch (err) {
    // The watchdog progress file is best-effort; never fail the session on it.
    console.error('[fuzz] progress sink failed: ' + String(err))
  }
}

export function runFuzzSession(options: FuzzSessionOptions): FuzzSessionSummary {
  const target = getFuzzTarget(options.target)
  const rng = createRng(options.seed)
  const maxInputBytes = options.maxInputBytes ?? 16384
  const corpusTargetDir = path.join(options.corpusDir, target.name)
  const startedAt = Date.now()
  const deadline =
    options.minutes > 0 ? startedAt + options.minutes * 60_000 : Number.POSITIVE_INFINITY

  // Corpus pool: repo seeds (if any) + the target's built-in seeds.
  const pool: Uint8Array[] = []
  try {
    const seedsDir = path.join(corpusTargetDir, 'seeds')
    for (const file of fs.readdirSync(seedsDir)) {
      if (!file.endsWith('.json')) continue
      const parsed = JSON.parse(fs.readFileSync(path.join(seedsDir, file), 'utf8')) as {
        input: string
      }
      pool.push(Uint8Array.from(Buffer.from(parsed.input, 'hex')))
    }
  } catch {
    // Empty corpus — the built-in seeds below are the starting pool.
  }
  for (const seed of target.seedInputs) pool.push(seed)

  const dict = [...DEFAULT_DICT]
  const seenBuckets = new Set<string>()
  const seenCoverage = new Set<string>()
  const crashes = new Map<string, CrashState>()
  let accepted = 0
  let typedRejected = 0
  let interesting = 0
  let runs = 0
  let stoppedByTime = false
  const coverageGuided = coverageEnabled()

  for (let i = 0; i < options.maxInputs; i++) {
    if (Date.now() > deadline) {
      stoppedByTime = true
      break
    }
    const input =
      pool.length > 0 && rng.chance(0.8)
        ? mutateBytes(rng, rng.pick(pool), dict)
        : target.freshInput(rng)
    const bounded = input.length > maxInputBytes ? input.subarray(0, maxInputBytes) : input
    const inputHash = fnv1a(bounded)
    recordProgress(options.progressFile, i, inputHash, startedAt)
    runs++

    let outcome: FuzzOutcome
    try {
      outcome = target.run(bounded).outcome
    } catch (err) {
      // Contract violation → crash class: minimize, dedupe, record artifact.
      // M101 F-2: the oracle tests the MINIMIZER'S CANDIDATE, not a pinned
      // copy of the original input — a closure over `bounded` makes every
      // candidate "crash", reducing each artifact to a 0-byte non-reproducer.
      const isCrash = (candidate: Uint8Array): boolean => {
        try {
          target.run(candidate)
          return false
        } catch {
          return true
        }
      }
      const minimized = minimizeCrasher(bounded, isCrash)
      const errorName = err instanceof Error ? err.name : 'NonError'
      const message = err instanceof Error ? err.message : String(err)
      const stack = err instanceof Error ? (err.stack ?? '') : ''
      const key = crashClassKey(errorName, message, minimized)
      const existing = crashes.get(key)
      if (existing === undefined) {
        const artifactDir = writeArtifact(
          options.artifactsDir,
          target.name,
          key,
          minimized,
          errorName,
          message,
          stack,
          options.seed,
          i,
          'crash'
        )
        crashes.set(key, {
          key,
          record: {
            classKey: key,
            errorName,
            message,
            firstStackLine: stack.split('\n')[1] ?? '',
            count: 1,
            minimizedBytes: minimized.length,
            artifactDir,
          },
        })
      } else {
        existing.record.count++
      }
      continue
    }

    if (outcome === 'accepted') accepted++
    else typedRejected++

    // Corpus growth: coverage-guided when available, hash-bucket novelty otherwise.
    let novel = false
    if (coverageGuided) {
      takeSnapshot()
      const fresh = readNewKeys(
        process.env['NODE_V8_COVERAGE'] as string,
        target.coverageUrlFragment,
        seenCoverage
      )
      novel = fresh.size > 0
      for (const key of fresh) seenCoverage.add(key)
    } else {
      const bucket = (inputHash + ':' + outcome).slice(0, 10)
      if (!seenBuckets.has(bucket)) {
        seenBuckets.add(bucket)
        novel = true
      }
    }
    if (novel && pool.length < 512) {
      writeCorpusEntry(
        options.corpusDir,
        target.name,
        'seed',
        'session-' + i + '-' + inputHash,
        bounded,
        outcome,
        { origin: 'session', seed: options.seed }
      )
      pool.push(bounded)
      interesting++
    }
  }

  return {
    target: target.name,
    seed: options.seed,
    runs,
    accepted,
    typedRejected,
    interesting,
    crashes: [...crashes.values()].map((s) => s.record),
    stoppedByTime,
    coverageGuided,
  }
}
