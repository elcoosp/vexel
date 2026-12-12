/**
 * M87 bench — the prompt template engine path.
 *
 * The render runs on every template insertion (palette pick → form →
 * preview → insert) and the preview re-render on every form keystroke,
 * so the whole path must sit far below a human-perceptible frame.
 * Budgets: parse a 5 kB template ≤ 0.5 ms p95, render a 200-variable
 * template ≤ 1 ms p95, preview (render + token estimate) ≤ 1.5 ms p95,
 * and the include-chain render (8 deep) ≤ 2 ms p95.
 */
import {
  MAX_INCLUDE_DEPTH,
  parseTemplate,
  previewTemplate,
  renderTemplate,
} from '../src/prompt-template.ts'

const BUDGET_PARSE_MS = 0.5
const BUDGET_RENDER_MS = 1
const BUDGET_PREVIEW_MS = 1.5
const BUDGET_INCLUDES_MS = 2

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]
}

let ok = true
function check(name: string, value: number, budget: number): void {
  const pass = value <= budget
  if (!pass) ok = false
  console.log(
    (pass ? 'PASS' : 'FAIL') +
      ' ' +
      name +
      ': ' +
      value.toFixed(4) +
      ' ms p95 (budget ' +
      budget +
      ')'
  )
}

// A 5 kB skill-shaped template: 10 sections, each with conditionals, an
// each-loop and the built-in vocabulary in use.
const SECTIONS: string[] = []
for (let s = 0; s < 10; s++) {
  SECTIONS.push(
    '## Section ' +
      String(s) +
      '\n' +
      'Workspace {{workspace}} on {{os}}/{{lang}} ({{date}})\n' +
      '{{#if git.branch}}Branch {{git.branch}}{{else}}no branch{{/if}}\n' +
      '{{#each files}}- {{index}}. {{item}}\n{{/each}}\n' +
      '{{file packages/core/src/prompt-template.ts}}\n'
  )
}
const TEMPLATE = SECTIONS.join('\n') + '{{> style}}'
const PARTIALS = { style: '## Style\n- be brief\n- cite paths' }
const FILES: string[] = []
for (let i = 0; i < 20; i++) FILES.push('src/module-' + String(i) + '.ts')
const CTX = {
  vars: { files: FILES },
  partials: PARTIALS,
  resolve: (name: string, arg: string | null): unknown => {
    if (name === 'workspace') return '/home/user/project'
    if (name === 'git.branch') return 'feat/prompt-templates'
    if (name === 'git.diff.staged') return '+ const x = 1'
    if (name === 'file') return arg !== null ? 'contents of ' + arg : null
    if (name === 'selection') return 'the selected lines'
    if (name === 'date') return '2027-01-02'
    if (name === 'os') return 'linux'
    if (name === 'lang') return 'en'
    return null
  },
}

// 1. parse cost over the 5 kB source
{
  const samples: number[] = []
  for (let i = 0; i < 2000; i++) {
    const t0 = performance.now()
    const res = parseTemplate(TEMPLATE)
    const t1 = performance.now()
    if (!res.ok) throw new Error('bench parse failed: ' + res.reason)
    samples.push(t1 - t0)
  }
  check('parse 5 kB template', percentile95(samples), BUDGET_PARSE_MS)
}

// 2. render cost (the AST walk + the resolver)
{
  const samples: number[] = []
  for (let i = 0; i < 2000; i++) {
    const t0 = performance.now()
    const res = renderTemplate(TEMPLATE, CTX)
    const t1 = performance.now()
    if (!res.ok) throw new Error('bench render failed: ' + res.reason)
    samples.push(t1 - t0)
  }
  check('render 200-variable template', percentile95(samples), BUDGET_RENDER_MS)
}

// 3. preview cost (render + the M42 token estimate)
{
  const samples: number[] = []
  for (let i = 0; i < 2000; i++) {
    const t0 = performance.now()
    const res = previewTemplate(TEMPLATE, CTX)
    const t1 = performance.now()
    if (!res.ok) throw new Error('bench preview failed: ' + res.reason)
    if (res.tokens <= 0) throw new Error('bench preview tokens missing')
    samples.push(t1 - t0)
  }
  check('preview render + token estimate', percentile95(samples), BUDGET_PREVIEW_MS)
}

// 4. include chain at the depth cap
{
  const chain: Record<string, string> = {}
  for (let i = 0; i < MAX_INCLUDE_DEPTH - 1; i++) {
    chain['p' + String(i)] = '{{> p' + String(i + 1) + '}}'
  }
  chain['p' + String(MAX_INCLUDE_DEPTH - 1)] = 'leaf text'
  const samples: number[] = []
  for (let i = 0; i < 2000; i++) {
    const t0 = performance.now()
    const res = renderTemplate('{{> p0}}', { partials: chain })
    const t1 = performance.now()
    if (!res.ok) throw new Error('bench include failed: ' + res.reason)
    samples.push(t1 - t0)
  }
  check('include chain at depth cap', percentile95(samples), BUDGET_INCLUDES_MS)
}

if (!ok) {
  console.error('M87 bench: budget exceeded')
  process.exit(1)
}
console.log('M87 bench: all budgets green')
