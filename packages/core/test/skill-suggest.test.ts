/**
 * M91 — Context-aware skill suggestions and auto-rules (core half).
 *
 * milestones/M91.md scope, quoted verbatim:
 *   - "Trigger matching using skill `triggers` metadata and lightweight
 *     classifiers."
 *   - "Rule files `.vexel/rules/*.md` with globs and conditions."
 *   - "Explain why a skill is suggested; one-click mute."
 *   - "Local usage stats to rank."
 *
 * ROADMAP.md §5 P3 pins the milestone as "[M91] Context-aware skill
 * suggestions and auto-rules" and milestones/M91.md pins the acceptance
 * criteria quoted (verbatim) where each test enforces them:
 *   - "Suggestions precision ≥ 70% on the labeled set."
 *   - "Auto rules apply exactly when conditions match."
 *   - "Muting persists."
 */
import { describe, expect, it } from 'vitest'
import {
  SKILL_SUGGEST_MAX,
  SKILL_SUGGEST_MIN_PRECISION,
  SKILL_SUGGEST_THRESHOLD,
  SKILL_USAGE_MAX_BOOST,
  evaluateSuggestionPrecision,
  isSuggestionMuted,
  matchAutoRules,
  muteSuggestion,
  parseSkillMutes,
  parseSkillRule,
  recordSkillUse,
  serializeSkillMutes,
  suggestSkills,
  usageMultiplier,
  type LabeledSuggestCase,
  type SkillSuggestContext,
  type SkillSuggestEntry,
  type SkillRule,
} from '../src/skill-suggest.ts'

// ---------------------------------------------------------------------------
// The fixtures — one synthetic library the labeled set scores against.
// ---------------------------------------------------------------------------

const ENTRIES: readonly SkillSuggestEntry[] = [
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
    id: 'refactor-plan',
    name: 'Refactor Plan',
    description: 'Plan behavior-preserving refactorings across modules.',
    triggers: ['/refactor'],
    tags: ['refactoring'],
  },
  {
    id: 'css-tune',
    name: 'CSS Tune',
    description: 'Fix CSS regressions and layout drift.',
    triggers: ['/style'],
    tags: ['css', 'styling', 'layout'],
  },
  {
    id: 'security-scan',
    name: 'Security Scan',
    description: 'Scan diffs for leaked secrets and unsafe patterns.',
    triggers: ['/secrets'],
    tags: ['security', 'secrets'],
  },
  {
    id: 'doc-summar',
    name: 'Doc Summarizer',
    description: 'Summarize and restructure documentation files.',
    triggers: ['/docs'],
    tags: ['documentation', 'markdown', 'readme'],
  },
  {
    id: 'perf-probe',
    name: 'Perf Probe',
    description: 'Profile slow paths and propose performance fixes.',
    triggers: ['/perf'],
    tags: ['performance', 'profiling', 'startup'],
  },
]

const CSS_RULE_SRC = [
  '---',
  'skill: css-tune',
  'description: frontend style work in the ui package',
  'auto: false',
  'paths:',
  '  - "packages/ui/**"',
  '  - "*.css"',
  'keywords:',
  '  - css',
  '  - layout',
  '---',
  'Suggest the CSS Tune skill whenever the session touches stylesheet files.',
].join('\n')

const AUTO_TEST_RULE_SRC = [
  '---',
  'skill: test-doctor',
  'description: auto-attach on failing vitest output',
  'auto: true',
  'keywords:',
  '  - vitest',
  '  - fail',
  '---',
  'The workspace treats failing vitest output as a test-doctor session.',
].join('\n')

const PATH_ONLY_RULE_SRC = [
  '---',
  'skill: css-tune',
  'description: stylesheet files anywhere in the session',
  'paths:',
  '  - "packages/ui/**"',
  '  - "*.css"',
  '---',
  'A paths-only rule: fires on the file evidence alone.',
].join('\n')

function ctx(text: string, extra: Partial<SkillSuggestContext> = {}): SkillSuggestContext {
  return { text, ...extra }
}

// ---------------------------------------------------------------------------
// "Trigger matching using skill `triggers` metadata and lightweight
//  classifiers."
// ---------------------------------------------------------------------------

describe('trigger and classifier matching', () => {
  it('suggests a skill whose declared trigger the composer text contains', () => {
    const out = suggestSkills(ENTRIES, ctx('run /test-doctor on the failing suite'))
    expect(out.length).toBeGreaterThan(0)
    expect(out[0].skillId).toBe('test-doctor')
    expect(out[0].reasons.some((r) => r.kind === 'trigger')).toBe(true)
    // A trigger hit is decisive: the score clears the suggestion threshold.
    expect(out[0].score).toBeGreaterThanOrEqual(SKILL_SUGGEST_THRESHOLD)
  })

  it('matches a trigger only at a word boundary, never inside a longer word', () => {
    const out = suggestSkills(ENTRIES, ctx('the compressor-tuned widget broke'))
    expect(out.find((s) => s.skillId === 'css-tune')).toBeUndefined()
  })

  it('classifies intent keywords from the description and tags without a trigger', () => {
    const out = suggestSkills(ENTRIES, ctx('vitest run fails with three assertion errors'))
    expect(out.length).toBeGreaterThan(0)
    expect(out[0].skillId).toBe('test-doctor')
    expect(out[0].reasons.some((r) => r.kind === 'tag' || r.kind === 'keyword')).toBe(true)
  })

  it('suggests nothing for text with no skill signal', () => {
    expect(suggestSkills(ENTRIES, ctx('hello there'))).toEqual([])
  })

  it('caps the suggestion list and orders it deterministically', () => {
    const text = 'commit the vitest css docs perf http refactor security work now'
    const a = suggestSkills(ENTRIES, ctx(text))
    const b = suggestSkills(ENTRIES, ctx(text))
    expect(a).toEqual(b)
    expect(a.length).toBeLessThanOrEqual(SKILL_SUGGEST_MAX)
    const scores = a.map((s) => s.score)
    expect([...scores].sort((x, y) => y - x)).toEqual(scores)
  })
})

// ---------------------------------------------------------------------------
// "Rule files `.vexel/rules/*.md` with globs and conditions."
// ---------------------------------------------------------------------------

describe('rule file parsing', () => {
  it('parses a rule file with globs, keywords and the auto flag', () => {
    const parsed = parseSkillRule(CSS_RULE_SRC, 'frontend-css')
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.rule.id).toBe('frontend-css')
    expect(parsed.rule.skill).toBe('css-tune')
    expect(parsed.rule.auto).toBe(false)
    expect(parsed.rule.paths).toEqual(['packages/ui/**', '*.css'])
    expect(parsed.rule.keywords).toEqual(['css', 'layout'])
    expect(parsed.rule.note).toContain('Suggest the CSS Tune skill')
  })

  it('fails closed on a rule without a skill, with a bad skill id, or with unknown fields', () => {
    const missing = parseSkillRule(['---', 'description: x', '---', 'body'].join('\n'), 'r1')
    expect(missing.ok).toBe(false)
    const bad = parseSkillRule(['---', 'skill: "Bad Skill"', '---', ''].join('\n'), 'r2')
    expect(bad.ok).toBe(false)
    const unknown = parseSkillRule(
      ['---', 'skill: css-tune', 'sneaky: yes', '---', ''].join('\n'),
      'r3'
    )
    expect(unknown.ok).toBe(false)
    if (!unknown.ok) {
      expect(unknown.violations.some((v) => v.code === 'UNKNOWN_FIELD')).toBe(true)
    }
  })

  it('defaults auto to false — a rule never auto-inserts unless it is marked auto', () => {
    const parsed = parseSkillRule(
      ['---', 'skill: css-tune', 'keywords:', '  - css', '---', ''].join('\n'),
      'r4'
    )
    expect(parsed.ok).toBe(true)
    if (parsed.ok) expect(parsed.rule.auto).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// "Auto rules apply exactly when conditions match."
// ---------------------------------------------------------------------------

describe('rule matching', () => {
  const cssRule = parseSkillRule(CSS_RULE_SRC, 'frontend-css')
  const autoRule = parseSkillRule(AUTO_TEST_RULE_SRC, 'autotest')
  const pathOnlyRule = parseSkillRule(PATH_ONLY_RULE_SRC, 'path-only')
  const rules: readonly SkillRule[] = [
    cssRule.ok ? cssRule.rule : null,
    autoRule.ok ? autoRule.rule : null,
    pathOnlyRule.ok ? pathOnlyRule.rule : null,
  ].filter((r): r is SkillRule => r !== null)

  it('matches a rule when every declared condition holds', () => {
    // paths AND both keywords — the conjunction.
    const matched = matchAutoRules(
      rules,
      ctx('css layout issue', { paths: ['packages/ui/theme.css'] })
    )
    expect(matched.map((m) => m.rule.id)).toContain('frontend-css')
  })

  it('does not match when one declared condition fails', () => {
    // Path matches, keyword does not — the conjunction fails.
    const matched = matchAutoRules(rules, ctx('unrelated text', { paths: ['packages/ui/x.css'] }))
    expect(matched.find((m) => m.rule.id === 'frontend-css')).toBeUndefined()
  })

  it('applies a paths-only rule to an empty composer when the glob hits', () => {
    const matched = matchAutoRules(rules, ctx('', { paths: ['apps/web/over.css'] }))
    expect(matched.map((m) => m.rule.id)).toContain('path-only')
  })

  it('never fires a rule with no declared conditions', () => {
    const empty = parseSkillRule(
      ['---', 'skill: css-tune', '---', 'no conditions at all'].join('\n'),
      'empty-rule'
    )
    expect(empty.ok).toBe(true)
    if (!empty.ok) return
    expect(matchAutoRules([empty.rule], ctx('css layout', { paths: ['a.css'] }))).toEqual([])
  })

  it('carries the rule contribution into the suggestion with provenance', () => {
    const out = suggestSkills(ENTRIES, ctx('', { paths: ['packages/ui/theme.css'] }), {
      rules,
    })
    const hit = out.find((s) => s.skillId === 'css-tune')
    expect(hit).toBeDefined()
    expect(hit?.ruleId).toBe('path-only')
    expect(hit?.auto).toBe(false)
    expect(hit?.reasons.some((r) => r.kind === 'rule')).toBe(true)
  })

  it('auto-attaches only through a rule explicitly marked auto', () => {
    const out = suggestSkills(ENTRIES, ctx('vitest fails again'), { rules })
    const hit = out.find((s) => s.skillId === 'test-doctor')
    expect(hit).toBeDefined()
    expect(hit?.auto).toBe(true)
    // The non-auto rule never flips the auto flag.
    const plain = suggestSkills(ENTRIES, ctx('', { paths: ['packages/ui/theme.css'] }), { rules })
    expect(plain.find((s) => s.skillId === 'css-tune')?.auto).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// "Explain why a skill is suggested; one-click mute." / "Muting persists."
// ---------------------------------------------------------------------------

describe('muting', () => {
  it('excludes a muted skill from suggestions', () => {
    const out = suggestSkills(ENTRIES, ctx('run /test-doctor'), { muted: ['test-doctor'] })
    expect(out.find((s) => s.skillId === 'test-doctor')).toBeUndefined()
  })

  it('isSuggestionMuted answers for both skill and rule mutes', () => {
    const state = muteSuggestion(
      muteSuggestion({ version: 1, skills: [], rules: [] }, { kind: 'skill', id: 'css-tune' }),
      {
        kind: 'rule',
        id: 'frontend-css',
      }
    )
    expect(isSuggestionMuted(state, { kind: 'skill', id: 'css-tune' })).toBe(true)
    expect(isSuggestionMuted(state, { kind: 'rule', id: 'frontend-css' })).toBe(true)
    expect(isSuggestionMuted(state, { kind: 'skill', id: 'perf-probe' })).toBe(false)
  })

  it('round-trips the mute state through its serialized form', () => {
    let state = muteSuggestion(
      { version: 1, skills: [], rules: [] },
      { kind: 'skill', id: 'web-debug' }
    )
    state = muteSuggestion(state, { kind: 'rule', id: 'autotest' })
    const restored = parseSkillMutes(serializeSkillMutes(state))
    expect(restored).not.toBeNull()
    expect(restored?.skills).toEqual(['web-debug'])
    expect(restored?.rules).toEqual(['autotest'])
    // A muted rule stops contributing: the suggestion loses the rule reason
    // and the auto flag instead of disappearing entirely (the trigger signal
    // may still stand on its own).
    const autoRule = parseSkillRule(AUTO_TEST_RULE_SRC, 'autotest')
    if (!autoRule.ok) throw new Error('fixture rule must parse')
    const out = suggestSkills(ENTRIES, ctx('vitest fails again'), {
      rules: [autoRule.rule],
      mutedRules: ['autotest'],
    })
    const hit = out.find((s) => s.skillId === 'test-doctor')
    if (hit !== undefined) {
      expect(hit.auto).toBe(false)
      expect(hit.ruleId).toBeUndefined()
    }
  })

  it('rejects malformed serialized mute state instead of throwing', () => {
    expect(parseSkillMutes('not json')).toBeNull()
    expect(parseSkillMutes('{"version":99,"skills":"x","rules":[]}')).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// "Local usage stats to rank."
// ---------------------------------------------------------------------------

describe('usage ranking', () => {
  it('records use counts with the last-used timestamp', () => {
    const stats = recordSkillUse(recordSkillUse([], 'css-tune', 1000), 'css-tune', 2000)
    expect(stats).toEqual([{ skillId: 'css-tune', count: 2, lastUsedAt: 2000 }])
  })

  it('boosts a heavily used skill but never manufactures a suggestion from nothing', () => {
    const used = recordSkillUse(
      recordSkillUse(recordSkillUse([], 'css-tune', 0), 'css-tune', 1),
      'css-tune',
      2
    )
    const boost = usageMultiplier(used, 'css-tune', 2)
    expect(boost).toBeGreaterThan(1)
    expect(boost).toBeLessThanOrEqual(SKILL_USAGE_MAX_BOOST)
    // No signal → no suggestion, whatever the usage history says.
    expect(suggestSkills(ENTRIES, ctx('hello there'), { usage: used })).toEqual([])
  })

  it('decays with recency: a fresh use outranks an old one', () => {
    const now = 30 * 24 * 60 * 60 * 1000
    const fresh = recordSkillUse([], 'css-tune', now)
    const old = recordSkillUse([], 'css-tune', 0)
    expect(usageMultiplier(fresh, 'css-tune', now)).toBeGreaterThan(
      usageMultiplier(old, 'css-tune', now)
    )
  })

  it('usage can promote a match in rank without manufacturing signal', () => {
    const used = recordSkillUse(
      recordSkillUse(recordSkillUse([], 'css-tune', 0), 'css-tune', 1),
      'css-tune',
      2
    )
    // Both skills match; perf-probe edges css-tune on keywords alone.
    const text = 'fix css layout and profile the slow path'
    const without = suggestSkills(ENTRIES, ctx(text))
    expect(without[0].skillId).toBe('perf-probe')
    const withBoost = suggestSkills(ENTRIES, ctx(text), { usage: used, now: 2 })
    expect(withBoost[0].skillId).toBe('css-tune')
    const scoreOf = (out: ReturnType<typeof suggestSkills>): number =>
      out.find((s) => s.skillId === 'css-tune')?.score ?? 0
    expect(scoreOf(withBoost)).toBeGreaterThan(scoreOf(without))
  })
})

// ---------------------------------------------------------------------------
// "Suggestions precision ≥ 70% on the labeled set."
// ---------------------------------------------------------------------------

describe('labeled-set precision', () => {
  const LABELED: readonly LabeledSuggestCase[] = [
    { context: ctx('vitest run fails with three assertion errors'), expected: ['test-doctor'] },
    {
      context: ctx('TypeError: expected true to be false — pytest suite is red'),
      expected: ['test-doctor'],
    },
    { context: ctx('draft a commit message for the staged diff'), expected: ['commit-forge'] },
    {
      context: ctx('the git staged changes need a conventional commit'),
      expected: ['commit-forge'],
    },
    { context: ctx('curl to the API returns 502 from the network'), expected: ['web-debug'] },
    {
      context: ctx('HTTP request fails with status 404 on the network call'),
      expected: ['web-debug'],
    },
    {
      context: ctx('refactor the parser module without changing behavior'),
      expected: ['refactor-plan'],
    },
    { context: ctx('the css grid overflows on mobile layout'), expected: ['css-tune'] },
    {
      context: ctx('api key leaked into the diff — secrets scan please'),
      expected: ['security-scan'],
    },
    { context: ctx('restructure the README documentation sections'), expected: ['doc-summar'] },
    {
      context: ctx('page load is slow — profile the startup performance'),
      expected: ['perf-probe'],
    },
    { context: ctx('run /test-doctor'), expected: ['test-doctor'] },
    { context: ctx(''), expected: [] },
    { context: ctx('hello there, what can you do'), expected: [] },
    { context: ctx('fix the build please'), expected: [] },
    {
      context: ctx('', { paths: ['packages/ui/theme.css'] }),
      expected: ['css-tune'],
    },
  ]

  it('meets the 70% precision bar the milestone pins', () => {
    const cssRule = parseSkillRule(CSS_RULE_SRC, 'frontend-css')
    const pathOnly = parseSkillRule(PATH_ONLY_RULE_SRC, 'path-only')
    const rules = [cssRule.ok ? cssRule.rule : null, pathOnly.ok ? pathOnly.rule : null].filter(
      (r): r is SkillRule => r !== null
    )
    const verdict = evaluateSuggestionPrecision(LABELED, ENTRIES, { rules })
    expect(verdict.precision).toBeGreaterThanOrEqual(SKILL_SUGGEST_MIN_PRECISION)
    expect(verdict.cases).toHaveLength(LABELED.length)
  })

  it('reports per-case verdicts a review surface can render', () => {
    const verdict = evaluateSuggestionPrecision(LABELED, ENTRIES)
    for (const c of verdict.cases) {
      expect(c.suggested).toEqual(c.suggested.filter((s, i) => c.suggested.indexOf(s) === i))
    }
    expect(verdict.truePositives + verdict.falsePositives).toBeGreaterThan(0)
  })
})
