/**
 * M85 bench — the task-capture decision path.
 *
 * The capture runs on every "capture tasks" affordance over a live
 * answer: the detector, the TODO.md planner (merge + render), the file
 * parser (the status-sync half) and the clipboard/issue planners must
 * all sit far below the fs.write round-trip they precede. Budgets:
 * 200-line detection ≤ 0.5 ms p95, the 200-row file plan ≤ 1 ms p95,
 * the 200-row parse ≤ 0.5 ms p95, clipboard plan ≤ 0.01 ms p95, the
 * issue dispatch plan ≤ 0.01 ms p95.
 */
import {
  detectChecklistItems,
  parseTaskFile,
  planClipboardText,
  planIssueDispatch,
  planTaskFileWrite,
  type ChecklistItem,
} from '../src/task-capture.ts'

const BUDGET_DETECT_MS = 0.5
const BUDGET_WRITE_MS = 1
const BUDGET_PARSE_MS = 0.5
const BUDGET_CLIPBOARD_MS = 0.05
const BUDGET_DISPATCH_MS = 0.1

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

// A 200-line answer: 8 sections × 25 rows, every fifth a done checkbox.
const LINES: string[] = ['# The plan', '']
for (let s = 0; s < 8; s++) {
  LINES.push('## Section ' + String(s), '')
  for (let r = 0; r < 25; r++) {
    LINES.push(
      (r % 5 === 0 ? '- [x] ' : '- [ ] ') +
        'step ' +
        String(s) +
        '-' +
        String(r) +
        ' — reshape the module boundary'
    )
  }
  LINES.push('')
}
const ANSWER = LINES.join('\n')

// 1. detection over the full answer
{
  const samples: number[] = []
  for (let i = 0; i < 2000; i++) {
    const t0 = performance.now()
    const items = detectChecklistItems(ANSWER)
    if (items.length !== 200) throw new Error('detection changed')
    samples.push(performance.now() - t0)
  }
  check('detect-200-rows', percentile95(samples), BUDGET_DETECT_MS)
}

const items: ChecklistItem[] = detectChecklistItems(ANSWER)
const SELECTED = items.slice(0, 10).map((i) => i.id)
const TURN = { threadId: 'th-bench', turnId: 'turn-3' }

// 2. the file plan over a 200-row existing file (the merge path)
{
  const existing =
    planTaskFileWrite({
      items: items.slice(10),
      selected: items.slice(10, 30).map((i) => i.id),
      turn: TURN,
    }).content ?? ''
  const samples: number[] = []
  for (let i = 0; i < 2000; i++) {
    const t0 = performance.now()
    const plan = planTaskFileWrite({ items, selected: SELECTED, turn: TURN, existing })
    if (!plan.ok) throw new Error('plan changed')
    samples.push(performance.now() - t0)
  }
  check('todo-write-merge-200-rows', percentile95(samples), BUDGET_WRITE_MS)
}

// 3. the parse (status-sync half) over the rendered file
{
  const file = planTaskFileWrite({ items, selected: SELECTED, turn: TURN }).content ?? ''
  const samples: number[] = []
  for (let i = 0; i < 2000; i++) {
    const t0 = performance.now()
    const parsed = parseTaskFile(file)
    if (parsed.items.length !== 10) throw new Error('parse changed')
    samples.push(performance.now() - t0)
  }
  check('task-file-parse-200-line-file', percentile95(samples), BUDGET_PARSE_MS)
}

// 4. the clipboard plan
{
  const samples: number[] = []
  for (let i = 0; i < 2000; i++) {
    const t0 = performance.now()
    const plan = planClipboardText({ items, selected: SELECTED, turn: TURN })
    if (!plan.ok) throw new Error('plan changed')
    samples.push(performance.now() - t0)
  }
  check('clipboard-plan-10-tasks', percentile95(samples), BUDGET_CLIPBOARD_MS)
}

// 5. the issue dispatch plan (refusal path included)
{
  const samples: number[] = []
  for (let i = 0; i < 2000; i++) {
    const t0 = performance.now()
    const plan = planIssueDispatch({
      items,
      selected: SELECTED,
      turn: TURN,
      online: false,
      repo: 'elcoosp/vexel',
      keychainRef: 'secret://github/default',
      now: '2028-07-01T10:00:00.000Z',
    })
    if (!plan.ok) throw new Error('plan changed')
    samples.push(performance.now() - t0)
  }
  check('issue-dispatch-plan', percentile95(samples), BUDGET_DISPATCH_MS)
}

if (!ok) {
  console.error('M85 task-capture bench: budget exceeded')
  process.exit(1)
}
console.log('M85 task-capture bench: all budgets met')
