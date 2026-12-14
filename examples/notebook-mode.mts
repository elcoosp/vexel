/**
 * M133 example — notebook mode without a browser.
 * Drives the same seam the cell UI and the runner engines share:
 * detect the runtime from a fence language → plan the run (grants,
 * dependency policy, caps) → apply the output contract (cap + sanitize)
 * → persist the session manifest (record, reset).
 * Run: node examples/notebook-mode.mts
 */
import {
  capNotebookOutput,
  createNotebookSession,
  detectNotebookRuntime,
  planNotebookRun,
  recordNotebookRun,
  resetNotebookSession,
  sanitizeNotebookSvg,
  serializeNotebookSession,
} from '../packages/core/src/notebook.ts'

console.log('== M133 notebook mode ==')

// 1. Runtime detection: the fence info string picks the sandbox.
for (const lang of ['js', 'python', 'bash', 'rust', null]) {
  console.log('[1]', JSON.stringify(lang), '→', detectNotebookRuntime(lang))
}

// 2. The plan gate: a Python cell with a preapproved import runs.
const py = {
  id: 'cell-1',
  language: 'python',
  code: 'import math\nfrom statistics import median\nprint(median([2, 4, 4, 4, 5]))',
}
const planned = planNotebookRun({ cell: py, grants: [] })
if (!planned.ok) throw new Error('unexpected refusal: ' + planned.refused)
console.log(
  '[2] plan:',
  planned.plan.runtime,
  'timeout',
  String(planned.plan.timeoutMs) + 'ms',
  'network',
  String(planned.plan.network),
  'domAccess',
  String(planned.plan.domAccess),
  'grants',
  JSON.stringify(planned.plan.requiredGrants),
  'imports',
  JSON.stringify(planned.plan.imports)
)

// 3. Dependency policy: a network install refuses before any execution.
const pip = planNotebookRun({
  cell: { id: 'cell-2', language: 'python', code: "import micropip\nmicropip.install('requests')" },
  grants: [],
})
console.log('[3] micropip refusal:', pip.ok ? 'NOT REFUSED' : pip.refused + ' (' + pip.source + ')')

// 4. Shell cells need the exec grant and plan the M77 no-network profile.
const sh = planNotebookRun({ cell: { id: 'cell-3', language: 'bash', code: 'ls' }, grants: [] })
console.log('[4] shell without grant:', sh.ok ? 'NOT REFUSED' : sh.refused)
const shPlanned = planNotebookRun({
  cell: { id: 'cell-3', language: 'bash', code: 'ls' },
  grants: ['exec'],
})
if (!shPlanned.ok) throw new Error('unexpected refusal: ' + shPlanned.refused)
console.log('[4] shell with grant: profile', shPlanned.plan.sandboxProfile)

// 5. The output contract: cap a hostile stream, sanitize a chart.
const lines: string[] = []
for (let i = 0; i < 40; i += 1) lines.push('line ' + String(i))
const capped = capNotebookOutput([{ kind: 'stdout', text: lines.join('\n') }], { maxLines: 10 })
console.log('[5] capped stdout (omitted ' + String(capped.omittedLines) + '):')
console.log('    ' + (capped.blocks[0]?.text ?? '').replaceAll('\n', '\n    '))

const hostile =
  '<svg><script>alert(1)</script><rect onload="alert(1)" x="0" y="0" width="4" height="4"></rect></svg>'
const clean = sanitizeNotebookSvg(hostile)
if (!clean.ok) throw new Error('unexpected sanitizer refusal: ' + clean.reason)
console.log('[5] sanitized svg:', clean.svg)

// 6. Session persistence: record runs, then reset.
const NOW = 1_700_000_000_000
let session = createNotebookSession('thread-1', NOW)
const record = recordNotebookRun(session, 'cell-1', 'python', 'ok', NOW + 1)
if (!record.ok) throw new Error('record refused: ' + record.refused)
session = record.manifest
const parsed = JSON.parse(serializeNotebookSession(session))
console.log('[6] manifest schema:', parsed.schema, 'runs:', String(session.runs))
const reset = resetNotebookSession(session, NOW + 60)
console.log(
  '[6] after reset: cells',
  String(reset.cells.length),
  'runs',
  String(reset.runs),
  'resetAt',
  String(reset.resetAt)
)
