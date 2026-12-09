/**
 * M53 bench — the code block toolbar.
 *
 * The toolbar attaches per repaired card (the repair stream's hot path)
 * and rebuilds its copy variants on every click; the per-language prefs
 * patch runs on each toggle. Budgets keep each under a frame-adjacent
 * cost: variant building over a 12 kB block, the prefs patch, and a full
 * linkedom attach (the shadow-root render) — all pure or DOM-stubbed,
 * no Worker, no clipboard.
 */
import { parseHTML } from 'linkedom'
import { buildCopyVariants } from '../src/features/code-toolbar/variants.ts'
import { patchPrefs, prefsForLanguage } from '../src/features/code-toolbar/prefs.ts'
import { attachCodeToolbarCore } from '../src/features/code-toolbar/toolbar-core.ts'

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(samples.length * 0.95))]
}

const BUDGET_VARIANTS_MS = 0.5
const BUDGET_PREFS_MS = 0.05
const BUDGET_ATTACH_MS = 2

let ok = true

// 1. the variant builders over a 12 kB block (per click)
const lines: string[] = []
for (let i = 0; i < 300; i += 1) {
  lines.push('const v' + String(i) + ' = items[' + String(i) + '].map(fit); // row ' + String(i))
}
const source = lines.join('\n')
const variantSamples: number[] = []
for (let i = 0; i < 300; i++) {
  const t0 = process.hrtime.bigint()
  // raw + fence + path-header (no formatted variant without a distinct text)
  const variants = buildCopyVariants({ source, lang: 'typescript', path: 'src/a.ts' })
  if (variants.length !== 3) throw new Error('variant regression')
  variantSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const variantP95 = percentile95(variantSamples)
console.log(
  '  buildCopyVariants (12 kB) p95: ' +
    variantP95.toFixed(4) +
    ' ms (budget ' +
    String(BUDGET_VARIANTS_MS) +
    ' ms)'
)
if (variantP95 > BUDGET_VARIANTS_MS) ok = false

// 2. the per-language prefs patch (per toggle)
const prefSamples: number[] = []
let map = {}
for (let i = 0; i < 2000; i++) {
  const t0 = process.hrtime.bigint()
  map = patchPrefs(map, 'python', { wrap: i % 2 === 0 })
  if (!prefsForLanguage(map, 'python')) throw new Error('prefs regression')
  prefSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const prefP95 = percentile95(prefSamples)
console.log(
  '  patchPrefs p95: ' + prefP95.toFixed(5) + ' ms (budget ' + String(BUDGET_PREFS_MS) + ' ms)'
)
if (prefP95 > BUDGET_PREFS_MS) ok = false

// 3. the shadow-root attach (per repaired card)
const attachSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const { document: doc } = parseHTML('<!doctype html><html><head></head><body></body></html>')
  const card = doc.createElement('div')
  const pre = doc.createElement('pre')
  const code = doc.createElement('code')
  code.textContent = source
  pre.appendChild(code)
  card.appendChild(pre)
  doc.body.appendChild(card)
  const t0 = process.hrtime.bigint()
  attachCodeToolbarCore(card, {
    lang: 'python',
    path: 'src/a.py',
    getSource: () => source,
    loadPrefs: () => ({}),
    savePrefs: () => undefined,
    labels: {
      actions: 'Code block actions',
      copyRaw: 'Copy',
      copyFence: 'Copy as Markdown',
      copyPath: 'Copy with path',
      wrap: 'Wrap lines',
      collapse: 'Collapse',
      lineNumbers: 'Line numbers',
      saveSnippet: 'Save snippet',
    },
  })
  const host = card.querySelector('[data-vexel-code-toolbar="1"]')
  if (!host || !host.shadowRoot) throw new Error('attach regression')
  attachSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const attachP95 = percentile95(attachSamples)
console.log(
  '  attachCodeToolbar (shadow render) p95: ' +
    attachP95.toFixed(3) +
    ' ms (budget ' +
    String(BUDGET_ATTACH_MS) +
    ' ms)'
)
if (attachP95 > BUDGET_ATTACH_MS) ok = false

if (!ok) {
  console.error('code-toolbar bench: BUDGET FAILURE')
  process.exit(1)
}
console.log('code-toolbar bench: ok')
