/**
 * M183 (milestones/M183.md) bench — the IA seams are on the navigation
 * acceptance budget: the nav rail and deep links must feel instant, so
 * anchor resolution, the orphan scan and the keyboard decision table run
 * well under a frame. The orphan scan is also the CI-side "no orphaned
 * settings" gate input.
 */
import { performance } from 'node:perf_hooks'
import {
  findUnmappedSections,
  iaAnchorContext,
  IA_GROUPS,
  iaGroupForSurface,
  resolveIaAnchor,
  visibleGroupIds,
} from '../src/ia/registry.ts'
import { resolveOptionsKey } from '../src/ia/keyboard.ts'
import { SECTION_ORDER, SETTINGS_FIELDS } from '../src/settings/schema.ts'

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))
  return sorted[idx]
}

const ctx = iaAnchorContext(SETTINGS_FIELDS)

// Sanity before timing (a wrong registry would bench nothing).
if (findUnmappedSections(SECTION_ORDER).length !== 0) {
  console.error('FAIL: orphaned settings in the registry')
  process.exit(1)
}
if (visibleGroupIds(false).includes('maintenance')) {
  console.error('FAIL: power group visible without power mode')
  process.exit(1)
}
if (iaGroupForSurface('doctor-section')?.id !== 'maintenance') {
  console.error('FAIL: doctor surface routing broken')
  process.exit(1)
}

// 1. Anchor resolution over the full anchor set (settings, groups,
//    surfaces, the M10 redirect and unknown garbage).
const anchors: string[] = []
for (const field of SETTINGS_FIELDS) anchors.push('#setting=' + field.path)
for (const group of IA_GROUPS) {
  anchors.push('#group=' + group.id)
  for (const surface of group.surfaces) anchors.push('#surface=' + surface)
}
anchors.push('#setting=repair.scanIntervalMs', '#group=not-a-group', '#weird=1')
const resolutionTimings: number[] = []
for (let i = 0; i < 3000; i++) {
  for (const anchor of anchors) {
    const t0 = performance.now()
    resolveIaAnchor(anchor, ctx)
    resolutionTimings.push(performance.now() - t0)
  }
}
resolutionTimings.sort((a, b) => a - b)
const resolveP95 = percentile(resolutionTimings, 95)
console.log(
  `ia anchor resolution (${anchors.length} anchors): p95 ${resolveP95.toFixed(4)} ms (budget 0.05)`
)
if (resolveP95 > 0.05) {
  console.error('FAIL: ia anchor resolution over budget')
  process.exit(1)
}

// 2. The full orphan scan (every schema section through the groups) — the
//    acceptance gate runs on every boot of the docs generator.
const orphanTimings: number[] = []
for (let i = 0; i < 2000; i++) {
  const t0 = performance.now()
  findUnmappedSections(SECTION_ORDER)
  orphanTimings.push(performance.now() - t0)
}
orphanTimings.sort((a, b) => a - b)
const orphanP95 = percentile(orphanTimings, 95)
console.log(
  `ia orphan scan (${SECTION_ORDER.length} sections): p95 ${orphanP95.toFixed(4)} ms (budget 0.05)`
)
if (orphanP95 > 0.05) {
  console.error('FAIL: ia orphan scan over budget')
  process.exit(1)
}

// 3. The keyboard decision table (the power-mode layer).
const events = [
  { key: '/', altKey: false, ctrlKey: false, metaKey: false, isComposing: false },
  { key: ']', altKey: false, ctrlKey: false, metaKey: false, isComposing: false },
  { key: 'p', altKey: true, ctrlKey: false, metaKey: false, isComposing: false },
  { key: 'Escape', altKey: false, ctrlKey: false, metaKey: false, isComposing: false },
  { key: 'a', altKey: false, ctrlKey: false, metaKey: false, isComposing: true },
]
const keyTimings: number[] = []
for (let i = 0; i < 10000; i++) {
  for (const ev of events) {
    const t0 = performance.now()
    resolveOptionsKey(ev, { editable: false, composing: false })
    keyTimings.push(performance.now() - t0)
  }
}
keyTimings.sort((a, b) => a - b)
const keyP95 = percentile(keyTimings, 95)
console.log(`ia keyboard decision: p95 ${keyP95.toFixed(4)} ms (budget 0.01)`)
if (keyP95 > 0.01) {
  console.error('FAIL: ia keyboard decision over budget')
  process.exit(1)
}

console.log('ia bench: all budgets within limits')
