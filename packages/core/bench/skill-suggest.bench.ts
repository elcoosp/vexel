/**
 * M91 bench — the skill suggestion path.
 *
 * The suggester runs on every composer keystroke (debounced by the
 * feature), so the whole pass must sit far below a frame: the hot loop
 * scores the full installed catalog against the draft text. Budgets:
 * suggestSkills over a 100-skill catalog ≤ 1 ms p95, matchAutoRules over
 * the 32-rule ceiling ≤ 0.5 ms p95, and one rule file parse ≤ 0.5 ms p95.
 */
import {
  matchAutoRules,
  parseSkillRule,
  suggestSkills,
  type SkillRule,
  type SkillSuggestEntry,
} from '../src/skill-suggest.ts'

const BUDGET_SUGGEST_MS = 1
const BUDGET_RULES_MS = 0.5
const BUDGET_PARSE_MS = 0.5

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]
}

let ok = true
function check(name: string, value: number, budget: number): void {
  const pass = value <= budget
  if (!pass) ok = false
  console.log(
    (pass ? '  ok  ' : '  FAIL') +
      ' ' +
      name +
      ': ' +
      value.toFixed(3) +
      ' ms p95 (budget ' +
      budget +
      ' ms)'
  )
}

// The 100-skill synthetic catalog: distinct ids, overlapping vocabulary.
const ENTRIES: SkillSuggestEntry[] = []
for (let i = 0; i < 100; i++) {
  ENTRIES.push({
    id: 'skill-' + String(i).padStart(3, '0'),
    name: 'Skill ' + String(i),
    description:
      'Handles ' +
      ['testing', 'styling', 'network', 'security', 'documentation'][i % 5] +
      ' tasks number ' +
      String(i) +
      ' with minimal fixes.',
    triggers: i % 10 === 0 ? ['/trigger-' + String(i)] : undefined,
    tags: [['testing', 'vitest'], ['css', 'layout'], ['http'], ['secrets'], ['markdown']][i % 5],
  })
}

const RULE_SOURCES: string[] = []
for (let i = 0; i < 32; i++) {
  RULE_SOURCES.push(
    [
      '---',
      'skill: skill-' + String(i % 100).padStart(3, '0'),
      'auto: ' + (i % 8 === 0 ? 'true' : 'false'),
      'paths:',
      '  - "packages/pkg-' + String(i) + '/**"',
      'keywords:',
      '  - ' + ['testing', 'styling', 'network', 'security', 'documentation'][i % 5],
      '---',
      'bench rule ' + String(i),
    ].join('\n')
  )
}
const RULES: SkillRule[] = []
for (const src of RULE_SOURCES) {
  const parsed = parseSkillRule(src, 'bench-rule')
  if (parsed.ok) RULES.push(parsed.rule)
}
if (RULES.length !== 32) {
  console.log('  FAIL fixture: expected 32 parsed rules, got ' + String(RULES.length))
  ok = false
}

const TEXT =
  'the vitest suite fails with assertion errors and the css layout drifts on the network security documentation run /trigger-000'

// --- suggestSkills over the full catalog -----------------------------------

const suggestSamples: number[] = []
for (let i = 0; i < 400; i++) {
  const start = performance.now()
  const out = suggestSkills(
    ENTRIES,
    { text: TEXT, paths: ['packages/pkg-3/mod.ts'] },
    { rules: RULES, now: 1 }
  )
  suggestSamples.push(performance.now() - start)
  if (i === 0 && out.length === 0) {
    console.log('  FAIL fixture: the warm run suggested nothing')
    ok = false
  }
}
check('suggestSkills (100 skills, 32 rules)', percentile95(suggestSamples), BUDGET_SUGGEST_MS)

// --- matchAutoRules over the rule ceiling ----------------------------------

const matchSamples: number[] = []
for (let i = 0; i < 400; i++) {
  const start = performance.now()
  matchAutoRules(RULES, { text: TEXT, paths: ['packages/pkg-3/mod.ts'] })
  matchSamples.push(performance.now() - start)
}
check('matchAutoRules (32 rules)', percentile95(matchSamples), BUDGET_RULES_MS)

// --- one rule parse ---------------------------------------------------------

const parseSamples: number[] = []
for (let i = 0; i < 400; i++) {
  const start = performance.now()
  parseSkillRule(RULE_SOURCES[i % 32], 'bench-rule')
  parseSamples.push(performance.now() - start)
}
check('parseSkillRule', percentile95(parseSamples), BUDGET_PARSE_MS)

console.log(ok ? 'M91 bench: all budgets hold' : 'M91 bench: BUDGET FAILED')
if (!ok) process.exit(1)
