/**
 * M89 bench — the editor chain (create → lint → preview → save gate).
 *
 * The editor runs the whole chain on EVERY keystroke (live preview, live
 * lint), so each step must stay imperceptible: assemble the draft
 * ≤ 0.2 ms p95, the parse (lint) ≤ 0.5 ms p95 (the M88 parse budget —
 * the editor shows the SAME validator's result), the preview render
 * (M87 engine over the body with sample values) ≤ 1 ms p95, and the
 * save-gate plan ≤ 0.5 ms p95.
 */
import {
  assembleSkillMarkdown,
  draftFromForm,
  parseSkillEditorDraft,
  planSkillPreview,
  planSkillSave,
} from '../src/skill-editor.ts'

const BUDGET_ASSEMBLE_MS = 0.2
const BUDGET_LINT_MS = 0.5
const BUDGET_PREVIEW_MS = 1
const BUDGET_SAVE_MS = 0.5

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

const DRAFT = draftFromForm(
  {
    name: 'bench-skill',
    description: 'A full v2 skill for the editor benchmark loop.',
    version: '1.2.0',
    tags: 'review, git',
    triggers: '/bench-skill',
    requires: 'fs.read',
    license: 'MIT',
    references: 'references/rubric.md',
  },
  'Review the code. Follow references/rubric.md and report findings by severity.',
  [
    { id: 'tone', kind: 'choice', required: true, options: ['terse', 'detailed'] },
    { id: 'focus', kind: 'text', default: 'the public API' },
  ]
)

const RAW = assembleSkillMarkdown(DRAFT)
const SAMPLES = { tone: 'detailed', focus: 'the public API' }

// 1. assemble (the form → SKILL.md direction, run per keystroke)
{
  const samples: number[] = []
  for (let i = 0; i < 2000; i++) {
    const t0 = performance.now()
    const raw = assembleSkillMarkdown(DRAFT)
    const t1 = performance.now()
    if (!raw.startsWith('---\nname: bench-skill')) throw new Error('bench assemble drifted')
    samples.push(t1 - t0)
  }
  check('assemble draft to SKILL.md', percentile95(samples), BUDGET_ASSEMBLE_MS)
}

// 2. lint (the inline feedback — the same parse the fixtures pin)
{
  const samples: number[] = []
  for (let i = 0; i < 2000; i++) {
    const t0 = performance.now()
    const parsed = parseSkillEditorDraft(RAW, 'bench-skill')
    const t1 = performance.now()
    if (!parsed.ok) throw new Error('bench lint failed: ' + JSON.stringify(parsed.violations))
    samples.push(t1 - t0)
  }
  check('parse + validate (inline lint)', percentile95(samples), BUDGET_LINT_MS)
}

// 3. preview (M87 render over the body with the sample values + tokens)
{
  const samples: number[] = []
  for (let i = 0; i < 2000; i++) {
    const t0 = performance.now()
    const plan = planSkillPreview(RAW, SAMPLES, 'bench-skill')
    const t1 = performance.now()
    if (!plan.ok) throw new Error('bench preview failed: ' + plan.reason)
    if (plan.tokens <= 0) throw new Error('bench preview lost the token meter')
    samples.push(t1 - t0)
  }
  check('preview render + token meter', percentile95(samples), BUDGET_PREVIEW_MS)
}

// 4. the save gate
{
  const samples: number[] = []
  for (let i = 0; i < 2000; i++) {
    const t0 = performance.now()
    const plan = planSkillSave(RAW, { force: false })
    const t1 = performance.now()
    if (!plan.ok) throw new Error('bench save gate refused a valid skill')
    samples.push(t1 - t0)
  }
  check('save gate plan', percentile95(samples), BUDGET_SAVE_MS)
}

if (!ok) {
  console.error('M89 bench: budget exceeded')
  process.exit(1)
}
