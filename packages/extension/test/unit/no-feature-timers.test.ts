/**
 * M10 (milestones/M10.md) — the `no-feature-timers` guard.
 *
 * M10.md acceptance criterion pinned here (quoted verbatim):
 *   - "No `setInterval` and no `PerformanceObserver` in feature code."
 *
 * The scan runs over `src/features/` — the feature modules. Platform
 * infrastructure that owns sanctioned scheduling lives elsewhere
 * (`logging/health.ts` owns the health-mirror flush; the hub itself is the
 * idle scheduler). A self-rescheduling safety-net `setTimeout` (the M10
 * risk mitigation: "every 10 s only while an unfinalized card exists") is
 * NOT `setInterval` and stays allowed.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const FEATURES_DIR = path.resolve(import.meta.dirname, '../../src/features')

const BANNED: Array<[RegExp, string]> = [
  [/\bsetInterval\s*\(/, 'setInterval (polling — the hub owns scheduling)'],
  [/new\s+PerformanceObserver/, 'PerformanceObserver (the resource-timing regex hack)'],
]

function walk(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name)
    if (statSync(p).isDirectory()) out.push(...walk(p))
    else if (p.endsWith('.ts')) out.push(p)
  }
  return out
}

/** Guard tests match code, not comments. */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((line) => line.replace(/(^|[^:'"`a-zA-Z])\/\/.*$/, '$1'))
    .join('\n')
}

describe('M10 — no-feature-timers guard', () => {
  it('no setInterval and no PerformanceObserver in feature code', () => {
    const offenders: string[] = []
    for (const file of walk(FEATURES_DIR)) {
      const src = stripComments(readFileSync(file, 'utf8'))
      for (const [pattern, what] of BANNED) {
        if (pattern.test(src)) offenders.push(`${path.basename(file)}: ${what}`)
      }
    }
    expect(offenders, offenders.join('\n')).toEqual([])
  })
})
