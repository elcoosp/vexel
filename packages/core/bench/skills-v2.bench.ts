/**
 * M88 bench — the Skills v2 spec path.
 *
 * The validator runs on every skill listing refresh (`skills lint` and
 * the bridge/companion loads) and the migration planner on every
 * `skills migrate` dry-run, so both must stay far below a listing
 * round-trip. Budgets: parse+validate a SKILL.md ≤ 0.5 ms p95, the
 * legacy-field mapping ≤ 0.05 ms p95, and the 200-entry migration plan
 * ≤ 1 ms p95.
 */
import {
  mapLegacySkillFields,
  parseSkillV2,
  planSkillsV2Migration,
  type LegacySkillEntry,
} from '../src/skills-v2.ts'

const BUDGET_PARSE_MS = 0.5
const BUDGET_COMPAT_MS = 0.05
const BUDGET_MIGRATION_MS = 1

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

const SKILL = [
  '---',
  'name: bench-skill',
  'description: A full v2 skill for the spec benchmark loop.',
  'version: 1.0.0',
  'tags:',
  '  - review',
  '  - git',
  'triggers:',
  '  - /bench-skill',
  'license: MIT',
  'requires:',
  '  - fs.read',
  'references:',
  '  - references/rubric.md',
  'inputs:',
  '  - id: tone',
  '    kind: choice',
  '    required: true',
  '    options:',
  '      - terse',
  '      - detailed',
  '  - id: focus',
  '    kind: text',
  '    default: the public API',
  '---',
  'Review the code. Follow references/rubric.md (loaded lazily).',
].join('\n')

// 1. parse + validate the full skill
{
  const samples: number[] = []
  for (let i = 0; i < 2000; i++) {
    const t0 = performance.now()
    const res = parseSkillV2(SKILL, 'bench-skill')
    const t1 = performance.now()
    if (!res.ok) throw new Error('bench parse failed: ' + JSON.stringify(res.violations))
    if (res.compat) throw new Error('bench parse lost the v2 fields')
    samples.push(t1 - t0)
  }
  check('parse + validate full SKILL.md', percentile95(samples), BUDGET_PARSE_MS)
}

// 2. the compatibility mapping over a Claude-style record
{
  const record = {
    name: 'claude-style',
    description: 'A third-party skill.',
    'allowed-tools': 'Bash(git diff:*), Read',
    metadata: 'source: community',
  }
  const samples: number[] = []
  for (let i = 0; i < 2000; i++) {
    const t0 = performance.now()
    const mapped = mapLegacySkillFields(record)
    const t1 = performance.now()
    if (mapped.absorbed.length !== 2) throw new Error('bench compat mapping lost fields')
    samples.push(t1 - t0)
  }
  check('Claude-style compat mapping', percentile95(samples), BUDGET_COMPAT_MS)
}

// 3. the migration plan over a 200-entry legacy listing
{
  const entries: LegacySkillEntry[] = []
  for (let i = 0; i < 200; i++) {
    entries.push({
      path: 'skill-' + String(i) + '.md',
      kind: 'flat-file',
      name: 'skill-' + String(i),
    })
  }
  const samples: number[] = []
  for (let i = 0; i < 2000; i++) {
    const t0 = performance.now()
    const plan = planSkillsV2Migration(entries)
    const t1 = performance.now()
    if (!plan.ok) throw new Error('bench migration plan failed')
    if (plan.moves.length !== 200) throw new Error('bench migration plan lost moves')
    samples.push(t1 - t0)
  }
  check('migration plan over 200 entries', percentile95(samples), BUDGET_MIGRATION_MS)
}

if (!ok) {
  console.error('M88 bench: budget exceeded')
  process.exit(1)
}
console.log('M88 bench: all budgets green')
