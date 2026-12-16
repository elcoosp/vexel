/**
 * M182 (milestones/M182.md) bench — the design-language seams' own cost.
 *
 * The sprite build runs once per document mount and the icon audit runs
 * wherever consistency is checked (tests, future settings/doctor
 * surfaces); the microcopy lint rides every catalog review sweep. All
 * are pure data walks — the budgets pin them as noise so the review
 * tooling never becomes something to ration. M182.md acceptance
 * criterion pinned here (quoted verbatim):
 *   "Consistent iconography across surfaces." — the sprite audit IS that
 *   consistency check; "Microcopy reviewed in all locales." — the lint is
 *   the review tooling, budgeted so a 24-locale sweep stays instant.
 *
 * Budgets carry measured-run headroom (perf-budgets.json bumpPolicy):
 * sprite build (17 symbols) <= 0.5 ms p95, sprite audit <= 0.5 ms p95,
 * the lint over a 500-entry review sweep <= 2 ms p95.
 */
import { performance } from 'node:perf_hooks'
import { parseHTML } from 'linkedom'
import type { MicrocopyEntry } from '../src/index.ts'

// linkedom globals BEFORE the module import — the components.bench.ts
// shape (the builders construct elements against this realm).
const dom = parseHTML('<html><head></head><body><main></main></body></html>')
;(globalThis as Record<string, unknown>).document = dom.document

const { ICON_NAMES, auditIconSprite, createIcon, iconSprite, iconUse, lintMicrocopy } =
  await import('../src/index.ts')

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))
  return sorted[idx]!
}

// Warmup: module init + JIT before sampling.
for (let i = 0; i < 100; i++) {
  iconSprite()
  auditIconSprite()
}

let ok = true

// 1. The sprite build — 17 <symbol> elements from the catalog.
const spriteSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = performance.now()
  const sprite = iconSprite()
  spriteSamples.push(performance.now() - t0)
  if (sprite.querySelectorAll('symbol').length !== ICON_NAMES.length) {
    throw new Error('sprite sanity failed')
  }
}
const spriteP95 = percentile(
  spriteSamples.slice().sort((a, b) => a - b),
  95
)
console.log(
  `icon sprite build (${ICON_NAMES.length} symbols): p95 ${spriteP95.toFixed(4)} ms (budget 0.5)`
)
if (spriteP95 > 0.5) {
  console.error('FAIL: icon sprite build over budget')
  ok = false
}

// 2. The consistency audit — the "Consistent iconography across surfaces" check.
const auditSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = performance.now()
  const audit = auditIconSprite()
  auditSamples.push(performance.now() - t0)
  if (!audit.ok) throw new Error('audit sanity failed: ' + JSON.stringify(audit.issues))
}
const auditP95 = percentile(
  auditSamples.slice().sort((a, b) => a - b),
  95
)
console.log(`icon sprite audit: p95 ${auditP95.toFixed(4)} ms (budget 0.5)`)
if (auditP95 > 0.5) {
  console.error('FAIL: icon sprite audit over budget')
  ok = false
}

// 3. The builder + use paths (the per-call cost features see).
const buildSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const name = ICON_NAMES[i % ICON_NAMES.length]!
  const t0 = performance.now()
  createIcon(name)
  iconUse(name)
  buildSamples.push(performance.now() - t0)
}
const buildP95 = percentile(
  buildSamples.slice().sort((a, b) => a - b),
  95
)
console.log(`icon create+use round: p95 ${buildP95.toFixed(4)} ms (budget 0.2)`)
if (buildP95 > 0.2) {
  console.error('FAIL: icon create+use round over budget')
  ok = false
}

// 4. The microcopy lint over a 24-locale review sweep (500 entries).
const KINDS = ['button', 'label', 'title', 'helper'] as const
const sweep: MicrocopyEntry[] = []
for (let i = 0; i < 500; i++) {
  sweep.push({
    id: `sweep.entry.${i}`,
    text: i % 5 === 0 ? 'Utilize the index.' : 'Save to workspace',
    kind: KINDS[i % KINDS.length],
    locale: ['en', 'de', 'ja', 'ar'][i % 4],
  })
}
const lintSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const t0 = performance.now()
  const violations = lintMicrocopy(sweep)
  lintSamples.push(performance.now() - t0)
  if (violations.length === 0) throw new Error('lint sanity failed')
}
const lintP95 = percentile(
  lintSamples.slice().sort((a, b) => a - b),
  95
)
console.log(`microcopy lint (500-entry sweep): p95 ${lintP95.toFixed(4)} ms (budget 2)`)
if (lintP95 > 2) {
  console.error('FAIL: microcopy lint over budget')
  ok = false
}

if (!ok) process.exit(1)
console.log('design-language bench OK')
