/**
 * M91 example — the context-aware skill suggestion chain end to end,
 * without a browser: the trigger/classifier scoring over an installed
 * catalog, the `.vexel/rules/*.md` auto-rule grammar (globs + conditions,
 * fail-closed parsing), the "auto rules apply exactly when conditions
 * match" conjunction, the explain reasons the chip renders, the one-click
 * mute that persists, and the local usage stats that rank (promote, never
 * manufacture).
 *
 * Run: node examples/skill-suggest.mts
 */

import {
  evaluateSuggestionPrecision,
  matchAutoRules,
  muteSuggestion,
  parseSkillMutes,
  parseSkillRule,
  recordSkillUse,
  serializeSkillMutes,
  suggestSkills,
  SKILL_SUGGEST_MIN_PRECISION,
  type SkillSuggestEntry,
} from '../packages/core/src/skill-suggest.ts'

const section = (title: string): void => console.log('\n== ' + title + ' ==')

// The installed catalog (what skills.list + the M88 frontmatter provide).
const CATALOG: readonly SkillSuggestEntry[] = [
  {
    id: 'test-doctor',
    name: 'Test Doctor',
    description: 'Diagnose failing test suites and assertion errors, then propose minimal fixes.',
    triggers: ['/test-doctor'],
    tags: ['testing', 'vitest', 'pytest', 'assertions', 'suite'],
  },
  {
    id: 'commit-forge',
    name: 'Commit Forge',
    description: 'Draft conventional commit messages from staged diffs.',
    triggers: ['/commit'],
    tags: ['git', 'commit'],
  },
  {
    id: 'web-debug',
    name: 'Web Debug',
    description: 'Reproduce failing HTTP calls and explain status codes.',
    triggers: ['/curl'],
    tags: ['http', 'network'],
  },
  {
    id: 'css-tune',
    name: 'CSS Tune',
    description: 'Fix CSS regressions and layout drift.',
    triggers: ['/style'],
    tags: ['css', 'styling', 'layout'],
  },
  {
    id: 'perf-probe',
    name: 'Perf Probe',
    description: 'Profile slow paths and propose performance fixes.',
    triggers: ['/perf'],
    tags: ['performance', 'profiling', 'startup'],
  },
]

// ---------------------------------------------------------------------------
// 1. "Trigger matching using skill `triggers` metadata and lightweight
//    classifiers." — a typed trigger is decisive; the classifier alone is
//    conservative.
section('1. triggers and classifiers')
for (const out of [
  suggestSkills(CATALOG, { text: 'run /test-doctor on the failing suite' }),
  suggestSkills(CATALOG, { text: 'vitest suite fails with assertion errors' }),
  suggestSkills(CATALOG, { text: 'hello there' }),
]) {
  console.log(
    out.length === 0
      ? '  (no suggestion — the conservative threshold)'
      : out
          .map(
            (s) =>
              '  ' +
              s.skillId +
              ' score ' +
              s.score.toFixed(2) +
              ' ← ' +
              s.reasons.map((r) => r.kind + ' (' + r.detail + ')').join(', ')
          )
          .join('\n')
  )
}

// ---------------------------------------------------------------------------
// 2. "Rule files `.vexel/rules/*.md` with globs and conditions." — the
//    fail-closed grammar and the conjunction matcher.
section('2. auto-rules')
const ruleSrc = [
  '---',
  'skill: css-tune',
  'description: frontend style work in the ui package',
  'auto: false',
  'paths:',
  '  - "packages/ui/**"',
  'keywords:',
  '  - css',
  '  - layout',
  '---',
  'Suggest the CSS Tune skill whenever the session touches stylesheet files.',
].join('\n')
const parsed = parseSkillRule(ruleSrc, 'frontend-css')
if (!parsed.ok) {
  console.log('  the fixture rule must parse:', parsed.violations)
  process.exit(1)
}
console.log(
  '  parsed rule:',
  parsed.rule.id,
  '→ skill',
  parsed.rule.skill,
  'auto:',
  parsed.rule.auto,
  'paths:',
  (parsed.rule.paths ?? []).join(', ')
)
const pathHit = matchAutoRules([parsed.rule], {
  text: 'css layout issue',
  paths: ['packages/ui/theme.css'],
})
const keywordMiss = matchAutoRules([parsed.rule], {
  text: 'unrelated',
  paths: ['packages/ui/theme.css'],
})
console.log(
  '  every condition holds  →',
  pathHit.length === 1 ? 'MATCH: ' + pathHit[0].detail : 'no match'
)
console.log(
  '  one condition fails    →',
  keywordMiss.length === 0 ? 'no match (exactly-when semantics)' : 'UNEXPECTED MATCH'
)
console.log(
  '  empty-text no-signal   →',
  matchAutoRules([parsed.rule], { text: '', paths: [] }).length === 0
    ? 'no match'
    : 'UNEXPECTED MATCH'
)

// ---------------------------------------------------------------------------
// 3. "Explain why a skill is suggested; one-click mute." — reasons render
//    on the chip; the mute round-trips through its persisted shape.
section('3. explain + mute')
const suggested = suggestSkills(CATALOG, { text: 'vitest suite fails with assertion errors' })
console.log('  chip would render:', suggested.map((s) => s.skillId).join(', '))
let mutes = muteSuggestion(
  { version: 1, skills: [], rules: [] },
  { kind: 'skill', id: 'test-doctor' }
)
const persisted = serializeSkillMutes(mutes)
const restored = parseSkillMutes(persisted)
console.log('  persisted mute record:', persisted)
console.log(
  '  after mute + reload   →',
  restored !== null && restored.skills.includes('test-doctor')
    ? 'test-doctor muted across sessions: ' +
        JSON.stringify(
          suggestSkills(
            CATALOG,
            { text: 'vitest suite fails with assertion errors' },
            { muted: restored.skills }
          ).map((s) => s.skillId)
        )
    : 'MUTE LOST'
)

// ---------------------------------------------------------------------------
// 4. "Local usage stats to rank." — usage re-ranks candidates it already
//    has signal for; zero signal stays at zero.
section('4. usage ranking')
const now = 1_000_000
let usage = recordSkillUse(
  recordSkillUse(recordSkillUse([], 'css-tune', now), 'css-tune', now + 1),
  'css-tune',
  now + 2
)
const neutral = 'fix css layout and profile the slow path'
const plain = suggestSkills(CATALOG, { text: neutral })
const ranked = suggestSkills(CATALOG, { text: neutral }, { usage, now: now + 2 })
console.log('  without history →', plain.map((s) => s.skillId).join(', '))
console.log('  with history    →', ranked.map((s) => s.skillId).join(', '))
console.log(
  '  zero-signal text stays empty →',
  suggestSkills(CATALOG, { text: 'hello there' }, { usage, now }).length === 0
)

// ---------------------------------------------------------------------------
// 5. "Suggestions precision ≥ 70% on the labeled set." — the bar the test
//    pins, computed over a labeled corpus.
section('5. labeled-set precision')
console.log(
  '  SKILL_SUGGEST_MIN_PRECISION =',
  String(SKILL_SUGGEST_MIN_PRECISION),
  '— the suite computes the corpus precision against this bar (see packages/core/test/skill-suggest.test.ts); the example corpus answers',
  evaluateSuggestionPrecision(
    [
      { context: { text: 'vitest suite fails with assertion errors' }, expected: ['test-doctor'] },
      {
        context: { text: 'draft a commit message for the staged diff' },
        expected: ['commit-forge'],
      },
      { context: { text: 'hello there' }, expected: [] },
    ],
    CATALOG
  ).precision.toFixed(2)
)
