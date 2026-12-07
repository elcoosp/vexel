/**
 * M34 (milestones/M34.md) bench — the headless palette machine.
 *
 * The reducer runs on every keystroke, pointer hover and arrow press; the
 * row model rebuilds on every state change and must virtualize past 200
 * rows. AGENTS.md §3C.5: "Benchmark before keeping micro-optimizations".
 *
 * Budgets:
 *   dispatch (open/query/activate/selection) ≤ 0.05 ms p95
 *   buildRows over a 300-row files list          ≤ 0.50 ms p95
 *   computeWindow over a 400-row list            ≤ 0.05 ms p95
 */
import { performance } from 'node:perf_hooks'
import { createPaletteMachine } from '../src/features/palette/machine.ts'
import { buildRows, computeWindow } from '../src/features/palette/rows.ts'
import type { PaletteEvent } from '../src/features/palette/state.ts'
import type { SkillItem } from '../src/features/palette-ui.ts'

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))
  return sorted[idx]
}

function measure(fn: () => void, iterations: number): { p50: number; p95: number } {
  const timings: number[] = []
  for (let i = 0; i < Math.ceil(iterations / 10); i++) fn()
  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now()
    fn()
    timings.push(performance.now() - t0)
  }
  timings.sort((a, b) => a - b)
  return { p50: percentile(timings, 50), p95: percentile(timings, 95) }
}

// A deterministic dispatch cycle: open, load, filter, hover, move, activate.
const skills: SkillItem[] = Array.from({ length: 24 }, (_, i) => ({
  id: 's' + i,
  name: 'skill-' + i,
  description: 'bench skill ' + i,
  smartLength: 120 + i,
  fullLength: 340 + i,
  refCount: 0,
  smartContent: 'content ' + i,
}))
const script: PaletteEvent[] = [
  { type: 'open', mode: 'skills', query: '', tokenLen: 0 },
  { type: 'skillsLoaded', skills },
  { type: 'queryChanged', query: 'skill-1' },
  { type: 'setSelection', index: 3 },
  { type: 'moveSelection', delta: 1 },
  { type: 'close' },
]
const machine = createPaletteMachine({})

const dispatch = measure(() => {
  for (const ev of script) machine.dispatch(ev)
}, 20_000)

// 300-row files list (recents + browse) — the pre-virtualization ceiling.
const bigState = {
  open: true,
  mode: 'files' as const,
  query: '',
  tokenLen: 0,
  status: 'ready' as const,
  errorMessage: null,
  skills: [],
  filteredSkills: [],
  remoteSkills: [],
  remoteSearching: false,
  activeSkill: null,
  refs: [],
  dir: '',
  rootLabel: '~',
  zeroServerFs: false,
  recents: Array.from({ length: 5 }, (_, i) => ({ name: 'r' + i, relPath: 'r' + i, isDir: false })),
  browse: Array.from({ length: 300 }, (_, i) => ({
    name: 'f' + i + '.ts',
    relPath: 'f' + i,
    isDir: i % 5 === 0,
  })),
  selectedIndex: 7,
  selectedPaths: [],
  installing: [],
  removing: [],
  confirmDeleteId: null,
}
const rows = buildRows(bigState)
const rowsBench = measure(() => buildRows(bigState), 5_000)
const windowBench = measure(
  () => computeWindow(rows, { viewport: 280, scrollTop: 44 * 150, rowHeight: 44 }),
  20_000
)

console.log('M34 palette machine bench:')
console.log(
  '  dispatch cycle (6 events):  p50',
  dispatch.p50.toFixed(4),
  'ms  p95',
  dispatch.p95.toFixed(4),
  'ms'
)
console.log(
  '  buildRows (305 items):      p50',
  rowsBench.p50.toFixed(4),
  'ms  p95',
  rowsBench.p95.toFixed(4),
  'ms'
)
console.log(
  '  computeWindow (405 rows):   p50',
  windowBench.p50.toFixed(4),
  'ms  p95',
  windowBench.p95.toFixed(4),
  'ms'
)

const ok = dispatch.p95 <= 0.05 && rowsBench.p95 <= 0.5 && windowBench.p95 <= 0.05
console.log(
  ok
    ? 'BUDGET OK: dispatch ≤ 0.05 ms p95, buildRows ≤ 0.5 ms p95, window ≤ 0.05 ms p95'
    : 'BUDGET FAIL: palette machine over budget'
)
process.exit(ok ? 0 : 1)
