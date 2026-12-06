/**
 * M26 (milestones/M26.md) — V8 coverage aggregation for the fuzzer.
 *
 * The session runner enables coverage by running under `NODE_V8_COVERAGE`
 * (the nightly workflow and the CLI set it). `takeSnapshot()` flushes the
 * current V8 coverage to that directory (Node's `v8.takeCoverage()`), and
 * `readNewKeys()` reduces every dump to the set of covered
 * `scriptId:start:end` blocks belonging to the target's source fragment —
 * the "coverage-guided" half of the harness: inputs that cover blocks no
 * previous input covered are added to the corpus.
 *
 * When coverage is unavailable (unit tests run without `NODE_V8_COVERAGE`)
 * the session falls back to deterministic hash-bucket novelty so corpus
 * growth stays meaningful and reproducible either way.
 */
import fs from 'node:fs'
import path from 'node:path'
import v8 from 'node:v8'

export interface CoverageHit {
  /** `url:scriptId:start:end` — unique per covered executable block. */
  readonly key: string
}

export function coverageEnabled(): boolean {
  return process.env['NODE_V8_COVERAGE'] !== undefined
}

/** Flush current V8 coverage into the NODE_V8_COVERAGE directory. No-op when disabled. */
export function takeSnapshot(): void {
  if (coverageEnabled()) v8.takeCoverage()
}

interface V8Range {
  readonly startOffset: number
  readonly endOffset: number
  readonly count: number
}

interface V8Function {
  readonly ranges: readonly V8Range[]
}

interface V8ScriptCoverage {
  readonly scriptId: string
  readonly url: string
  readonly functions: readonly V8Function[]
}

/** Read every coverage dump in `dir`, keep covered blocks under `urlFragment`, prune dumps. */
export function readNewKeys(dir: string, urlFragment: string, seen: Set<string>): Set<string> {
  const fresh = new Set<string>()
  let entries: string[]
  try {
    entries = fs.readdirSync(dir)
  } catch {
    return fresh
  }
  for (const entry of entries) {
    if (!entry.endsWith('.json')) continue
    const file = path.join(dir, entry)
    let parsed: unknown
    try {
      parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { result?: V8ScriptCoverage[] }
    } catch {
      // Corrupt dump: skip and remove so it is not re-read forever.
      fs.rmSync(file, { force: true })
      continue
    }
    fs.rmSync(file, { force: true })
    const result = (parsed as { result?: V8ScriptCoverage[] }).result ?? []
    for (const script of result) {
      if (!script.url.includes(urlFragment)) continue
      for (const fn of script.functions) {
        for (const range of fn.ranges) {
          if (range.count <= 0) continue
          const key = script.scriptId + ':' + range.startOffset + ':' + range.endOffset
          if (!seen.has(key)) fresh.add(key)
        }
      }
    }
  }
  return fresh
}
