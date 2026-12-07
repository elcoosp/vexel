/**
 * M34 (milestones/M34.md) — acceptance criterion, enforced forever:
 *
 *   "File length of any palette module < 400 lines."
 *
 * The 1953-line `initCommandPalette` closure was the repo's PAT-01/PAT-07
 * poster child. This scan keeps the decomposition honest: every palette
 * module (the headless machine, providers, rows, inserter, view, effects,
 * dock and the thin wrapper) stays reviewable. The same docs-match-code
 * pattern as the no-feature-timers guard.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const FEATURES_DIR = path.resolve(import.meta.dirname, '../../src/features')
const MAX_LINES = 400

function paletteModules(): string[] {
  const dir = path.join(FEATURES_DIR, 'palette')
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name)
    if (statSync(p).isFile() && p.endsWith('.ts')) out.push(p)
  }
  // The legacy satellites split off in M0.3/M24 count as palette modules too.
  for (const name of ['palette.ts', 'palette-ui.ts', 'palette-trigger.ts', 'palette-files.ts']) {
    const p = path.join(FEATURES_DIR, name)
    if (statSync(p).isFile()) out.push(p)
  }
  return out.sort()
}

describe('M34 — palette module budget (< 400 lines each)', () => {
  it('every palette module stays under 400 lines', () => {
    const modules = paletteModules()
    expect(modules.length).toBeGreaterThanOrEqual(7)
    for (const p of modules) {
      const lines = readFileSync(p, 'utf8').split('\n').length
      expect(lines, path.relative(FEATURES_DIR, p)).toBeLessThan(MAX_LINES)
    }
  })
})
