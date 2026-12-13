/**
 * core/skill-suggest — context-aware skill suggestions and auto-rules
 * (M91, pure half).
 *
 * M91 (milestones/M91.md) scope, quoted verbatim:
 *   - "Trigger matching using skill `triggers` metadata and lightweight
 *     classifiers."
 *   - "Rule files `.vexel/rules/*.md` with globs and conditions."
 *   - "Explain why a skill is suggested; one-click mute."
 *   - "Local usage stats to rank."
 *
 * Plan acceptance criteria pinned here (quoted verbatim):
 *   - "Suggestions precision ≥ 70% on the labeled set." — the scorer is
 *     deterministic and conservative (a trigger hit outweighs a rule,
 *     a rule outweighs two tag hits, two tag hits outweigh any number of
 *     loose keyword hits), and `evaluateSuggestionPrecision` computes the
 *     micro-precision the labeled set in the test pins against
 *     SKILL_SUGGEST_MIN_PRECISION.
 *   - "Auto rules apply exactly when conditions match." — a rule matches
 *     only when EVERY declared condition holds and at least one condition
 *     is declared; a condition-less rule can never fire. The auto-insert
 *     flag flows ONLY from a rule whose frontmatter says `auto: true`.
 *   - "Muting persists." — the mute state is a versioned, JSON
 *     round-trippable record; the pure half owns the shape and the
 *     round-trip, the extension persists it through the versioned storage
 *     facade (M3).
 *
 * Design decisions (ADR 0083): the rule file grammar is the M1
 * frontmatter subset (flat scalars and lists, fail-closed unknown fields)
 * — the same grammar the M88 skill spec rides, so one parser, one
 * validator vocabulary and one docs story cover both. Glob conditions ride
 * the M1 gitignore compiler (compileGitignore) — no new glob engine, the
 * same semantics as `.vexelignore` and workspace policy. Ranking follows
 * the M36 frecency discipline: local usage stats promote a candidate but
 * never manufacture one (a zero-signal skill stays at zero whatever its
 * history) and the boost is capped at SKILL_USAGE_MAX_BOOST.
 *
 * Pure string logic only: no `node:` imports, no DOM, no process — the
 * clock rides the call site (`now`), storage and fs stay with the shells.
 */

import { compileGitignore, type GitignoreMatcher } from './ignore.ts'
import { parseFrontmatter } from './frontmatter.ts'

// ---------------------------------------------------------------------------
// The tuning constants — the conservative thresholds the risk note pins
// ---------------------------------------------------------------------------

/** A suggestion must reach this score to surface ("conservative thresholds"). */
export const SKILL_SUGGEST_THRESHOLD = 0.5

/** The chip shows at most this many candidates. */
export const SKILL_SUGGEST_MAX = 3

/** The precision bar the labeled set must clear ("precision ≥ 70%"). */
export const SKILL_SUGGEST_MIN_PRECISION = 0.7

/** Weight composition (trigger > rule > two tags > keyword noise). */
const TRIGGER_SCORE = 1.0
const RULE_SCORE = 0.8
const TAG_HIT_SCORE = 0.3
const TAG_HIT_CAP = 0.6
const WORD_HIT_SCORE = 0.18
const WORD_HIT_CAP = 0.54

/** Usage decay: half-life in days and the boost ceiling (M36 discipline). */
export const SKILL_USAGE_HALF_LIFE_DAYS = 14
export const SKILL_USAGE_MAX_BOOST = 1.5
/** A boost below this is noise and never surfaces as a reason. */
const USAGE_REASON_MIN_BOOST = 1.05

/** Bounded rule files: the extension stops reading past these. */
export const SKILL_RULES_MAX = 32
export const SKILL_RULE_MAX_BYTES = 64 * 1024

/** The persisted mute record version ("Muting persists."). */
export const SKILL_MUTE_STATE_VERSION = 1

// ---------------------------------------------------------------------------
// The model — entries, context, reasons, suggestions
// ---------------------------------------------------------------------------

/** One installed skill as the suggester sees it (the M24 list metadata
 * plus the M88 frontmatter fields when they are known). Triggers and tags
 * are optional: a catalog without them still matches through the
 * name/description classifier. */
export interface SkillSuggestEntry {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly triggers?: readonly string[]
  readonly tags?: readonly string[]
}

/** The composer/workspace context the suggestions rank against. */
export interface SkillSuggestContext {
  /** The composer draft text (intent keywords, typed triggers). */
  readonly text: string
  /** Workspace-relative paths in the session context (attachments, @-files). */
  readonly paths?: readonly string[]
  /** The current git branch, when known. */
  readonly branch?: string
  /** Error output the session is discussing (classifier input). */
  readonly errorText?: string
}

export type SkillSuggestReasonKind = 'trigger' | 'keyword' | 'tag' | 'rule' | 'usage'

/** Why a skill surfaced — the explain surface renders these verbatim. */
export interface SkillSuggestReason {
  readonly kind: SkillSuggestReasonKind
  readonly detail: string
}

export interface SkillSuggestion {
  readonly skillId: string
  /** 0..~2.1 before the usage boost; ranked descending. */
  readonly score: number
  readonly reasons: readonly SkillSuggestReason[]
  /** True ONLY through a rule marked `auto: true`. */
  readonly auto: boolean
  /** The rule that matched, when one did. */
  readonly ruleId?: string
}

// ---------------------------------------------------------------------------
// The tokenizer — folded words, a shared stopword set, prefix-5 tolerance
// ---------------------------------------------------------------------------

/** Function words the classifier never scores (the M109 stopword shape). */
const STOPWORDS: ReadonlySet<string> = new Set([
  'the',
  'and',
  'for',
  'with',
  'that',
  'this',
  'from',
  'into',
  'your',
  'our',
  'are',
  'was',
  'were',
  'has',
  'have',
  'had',
  'not',
  'but',
  'all',
  'can',
  'you',
  'out',
  'use',
  'when',
  'what',
  'who',
  'how',
  'why',
  'its',
  'his',
  'her',
  'she',
  'him',
  'they',
  'them',
  'their',
  'there',
  'here',
  'than',
  'then',
  'too',
  'also',
  'very',
  'just',
  'please',
  'need',
  'needs',
  'want',
  'some',
  'any',
  'get',
  'got',
  'put',
  'set',
  'run',
  'runs',
  'make',
  'made',
])

/** Lowercase word tokens (≥ 3 chars, stopwords dropped), order kept.
 * Memoized per input string with the same bounded discipline as fold():
 * the suggester re-tokenizes the same catalog names/descriptions on every
 * keystroke pass. */
const TOKENIZE_CACHE = new Map<string, string[]>()

function tokenize(text: string): string[] {
  const hit = TOKENIZE_CACHE.get(text)
  if (hit !== undefined) return hit
  const out: string[] = []
  for (const raw of text.toLowerCase().split(/[^a-z0-9_-]+/)) {
    if (raw.length < 3) continue
    if (STOPWORDS.has(raw)) continue
    if (/^\d+$/.test(raw)) continue
    out.push(raw)
  }
  // Bounded memo: catalogs and drafts stay in the low thousands of
  // distinct strings; the reset keeps a pathological stream from growing
  // it forever.
  if (TOKENIZE_CACHE.size > 8192) TOKENIZE_CACHE.clear()
  TOKENIZE_CACHE.set(text, out)
  return out
}

/** Light suffix folding: `fails`/`fixes`/`statuses` → `fail`/`fix`/`status`,
 * `testing`/`profiling` → `test`/`profil`. Deliberately tiny and
 * deterministic — the prefix rule below carries the rest. Memoized: the
 * suggester compares the same tokens across the whole catalog per pass. */
const FOLD_CACHE = new Map<string, string>()

function fold(token: string): string {
  const hit = FOLD_CACHE.get(token)
  if (hit !== undefined) return hit
  let t = token
  if (t.length >= 5 && t.endsWith('ing')) t = t.slice(0, -3)
  else if (t.length >= 5 && t.endsWith('es')) t = t.slice(0, -2)
  else if (t.length >= 4 && t.endsWith('s') && !t.endsWith('ss')) t = t.slice(0, -1)
  // Bounded memo: catalogs and drafts stay in the low thousands of distinct
  // tokens; the reset keeps a pathological stream from growing it forever.
  if (FOLD_CACHE.size > 8192) FOLD_CACHE.clear()
  FOLD_CACHE.set(token, t)
  return t
}

/** Two folded tokens match when equal, or one is a prefix of the other with
 * both at least 5 chars (`profil` ~ `profile`, `refactor` ~ `refactoring`). */
function tokenMatches(a: string, b: string): boolean {
  const fa = fold(a)
  const fb = fold(b)
  if (fa === fb) return true
  if (fa.length >= 5 && fb.length >= 5 && (fa.startsWith(fb) || fb.startsWith(fa))) return true
  return false
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** The trigger appears as a standalone word (`/test-doctor` or bare). */
function textHasTrigger(text: string, trigger: string): boolean {
  const name = trigger.trim().replace(/^\//, '')
  if (name === '') return false
  return new RegExp('(^|[^a-z0-9-])' + escapeRegExp(name) + '([^a-z0-9-]|$)').test(
    ' ' + text.toLowerCase() + ' '
  )
}

// ---------------------------------------------------------------------------
// The scorer — "Trigger matching using skill `triggers` metadata and
// lightweight classifiers."
// ---------------------------------------------------------------------------

interface ScoreParts {
  score: number
  reasons: SkillSuggestReason[]
}

/** The classifier pass: tag hits (exact vocabulary) then keyword hits from
 * name/description tokens, each capped so noise cannot manufacture a
 * suggestion. */
function classifyEntry(entry: SkillSuggestEntry, textTokens: readonly string[]): ScoreParts {
  const reasons: SkillSuggestReason[] = []
  let score = 0
  const matchedTagTokens = new Set<string>()
  if (entry.tags !== undefined) {
    let tagHits = 0
    for (const tag of entry.tags) {
      const tagTokens = tokenize(tag)
      if (tagTokens.length === 0) continue
      const hit = tagTokens.some((tt) => textTokens.some((x) => tokenMatches(tt, x)))
      if (hit) {
        tagHits += 1
        for (const tt of tagTokens) matchedTagTokens.add(fold(tt))
      }
    }
    if (tagHits > 0) {
      const tags = entry.tags.filter((tag) =>
        tokenize(tag).some((x) => textTokens.some((y) => tokenMatches(x, y)))
      )
      score += Math.min(TAG_HIT_CAP, tagHits * TAG_HIT_SCORE)
      reasons.push({ kind: 'tag', detail: 'tags: ' + tags.join(', ') })
    }
  }
  // Keyword hits from name + description, excluding tokens already scored
  // as tags (one signal, one reason).
  const wordTokens = [...tokenize(entry.name), ...tokenize(entry.description)]
  const wordHits: string[] = []
  for (const wt of wordTokens) {
    if (matchedTagTokens.has(fold(wt))) continue
    if (wordHits.some((h) => fold(h) === fold(wt))) continue
    if (textTokens.some((x) => tokenMatches(wt, x))) wordHits.push(wt)
  }
  if (wordHits.length > 0) {
    score += Math.min(WORD_HIT_CAP, wordHits.length * WORD_HIT_SCORE)
    reasons.push({ kind: 'keyword', detail: 'keywords: ' + wordHits.join(', ') })
  }
  return { score, reasons }
}

export interface SkillSuggestOptions {
  /** Parsed `.vexel/rules/*.md` files (see parseSkillRule). */
  readonly rules?: readonly SkillRule[]
  /** Muted skill ids — excluded entirely. */
  readonly muted?: readonly string[]
  /** Muted rule ids — their conditions stop contributing. */
  readonly mutedRules?: readonly string[]
  /** Local usage stats (see recordSkillUse). */
  readonly usage?: readonly SkillUsageStat[]
  /** The clock (epoch ms) for usage decay; required with `usage`. */
  readonly now?: number
  /** Override the default threshold. */
  readonly threshold?: number
  /** Override the default list cap. */
  readonly max?: number
}

/**
 * Rank the catalog against the context. Deterministic: equal scores break
 * by skill id ascending; the same inputs always produce the same list.
 * Muted skills are dropped; muted rules stop contributing (their rule
 * reason and auto flag disappear, the remaining signal still stands).
 */
export function suggestSkills(
  entries: readonly SkillSuggestEntry[],
  context: SkillSuggestContext,
  opts: SkillSuggestOptions = {}
): SkillSuggestion[] {
  const threshold = opts.threshold ?? SKILL_SUGGEST_THRESHOLD
  const max = opts.max ?? SKILL_SUGGEST_MAX
  const text = (context.text ?? '') + (context.errorText ? '\n' + context.errorText : '')
  const textTokens = tokenize(text)
  const muted = new Set(opts.muted ?? [])
  const mutedRules = new Set(opts.mutedRules ?? [])
  const rules = (opts.rules ?? []).filter((r) => !mutedRules.has(r.id))
  const ruleMatches = matchAutoRules(rules, context)

  const seen = new Set<string>()
  const out: SkillSuggestion[] = []
  for (const entry of entries) {
    const id = entry.id
    if (id === '' || seen.has(id) || muted.has(id)) continue
    seen.add(id)
    let score = 0
    const reasons: SkillSuggestReason[] = []
    // 1. trigger match — the decisive signal.
    const triggerHit = (entry.triggers ?? []).find((t) => textHasTrigger(text, t))
    if (triggerHit !== undefined) {
      score += TRIGGER_SCORE
      reasons.push({ kind: 'trigger', detail: 'trigger ' + triggerHit.trim() })
    }
    // 2. the lightweight classifier (tags, then name/description keywords).
    const classified = classifyEntry(entry, textTokens)
    score += classified.score
    reasons.push(...classified.reasons)
    // 3. the auto-rules contribution (provenance carried verbatim).
    const ruleHit = ruleMatches.find((m) => m.rule.skill === id)
    if (ruleHit !== undefined) {
      score += RULE_SCORE
      reasons.push({ kind: 'rule', detail: ruleHit.detail })
    }
    // 4. the usage boost (M36: promotes, never manufactures).
    const boost =
      opts.usage !== undefined && opts.now !== undefined
        ? usageMultiplier(opts.usage, id, opts.now)
        : 1
    const boosted = score * boost
    if (boost > USAGE_REASON_MIN_BOOST) {
      const stat = opts.usage?.find((s) => s.skillId === id)
      if (stat !== undefined) {
        reasons.push({ kind: 'usage', detail: 'used ' + String(stat.count) + ' time(s)' })
      }
    }
    if (boosted < threshold) continue
    out.push({
      skillId: id,
      score: boosted,
      reasons,
      auto: ruleHit !== undefined && ruleHit.rule.auto,
      ...(ruleHit !== undefined ? { ruleId: ruleHit.rule.id } : {}),
    })
  }
  return out
    .sort((a, b) => b.score - a.score || a.skillId.localeCompare(b.skillId))
    .slice(0, Math.max(0, max))
}

// ---------------------------------------------------------------------------
// The rule files — ".vexel/rules/*.md with globs and conditions"
// ---------------------------------------------------------------------------

export const SKILL_RULE_VIOLATION_CODES = [
  'MISSING_SKILL',
  'BAD_SKILL',
  'BAD_AUTO',
  'BAD_PATHS',
  'BAD_BRANCH',
  'BAD_KEYWORDS',
  'BAD_DESCRIPTION',
  'UNKNOWN_FIELD',
] as const

export type SkillRuleViolationCode = (typeof SKILL_RULE_VIOLATION_CODES)[number]

export interface SkillRuleViolation {
  readonly code: SkillRuleViolationCode
  readonly field: string
  readonly reason: string
}

/** One parsed auto-rule. `auto` NEVER defaults to true. */
export interface SkillRule {
  /** The file stem (the mute/explain id). */
  readonly id: string
  /** The skill the rule attaches (a kebab id). */
  readonly skill: string
  readonly auto: boolean
  /** Gitignore-style globs over the session paths (any match counts). */
  readonly paths?: readonly string[]
  /** Glob over the branch name. */
  readonly branch?: string
  /** Word tokens required in the composer text (all must appear). */
  readonly keywords?: readonly string[]
  /** The rule body — the human note. */
  readonly note: string
}

export type SkillRuleParseResult =
  | { readonly ok: true; readonly rule: SkillRule }
  | { readonly ok: false; readonly violations: readonly SkillRuleViolation[] }

const RULE_FIELDS: ReadonlySet<string> = new Set([
  'skill',
  'description',
  'auto',
  'paths',
  'branch',
  'keywords',
])
const RULE_ID_RE = /^[a-z0-9][a-z0-9-]*$/
const RULE_ID_MAX = 64

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === 'string')
}

/**
 * Parse one `.vexel/rules/*.md` rule file. The grammar is the M1
 * frontmatter subset with the fields above; unknown fields fail closed
 * (a typo can never silently widen a rule), `auto` defaults to false and
 * only the literal `true` enables it. The body is the human note.
 */
export function parseSkillRule(raw: string, fallbackId = ''): SkillRuleParseResult {
  const parsed = parseFrontmatter(raw)
  const data = parsed.data
  const violations: SkillRuleViolation[] = []

  for (const key of Object.keys(data)) {
    if (!RULE_FIELDS.has(key)) {
      violations.push({
        code: 'UNKNOWN_FIELD',
        field: key,
        reason: 'unknown rule field — known: skill, description, auto, paths, branch, keywords',
      })
    }
  }

  const skill = typeof data['skill'] === 'string' ? data['skill'].trim() : ''
  if (skill === '') {
    violations.push({
      code: 'MISSING_SKILL',
      field: 'skill',
      reason: 'a rule must name the skill it attaches',
    })
  } else if (!RULE_ID_RE.test(skill) || skill.length > RULE_ID_MAX) {
    violations.push({
      code: 'BAD_SKILL',
      field: 'skill',
      reason: 'skill must be a kebab id — got: ' + JSON.stringify(skill),
    })
  }

  let auto = false
  if (data['auto'] !== undefined) {
    if (data['auto'] === 'true') auto = true
    else if (data['auto'] !== 'false') {
      violations.push({
        code: 'BAD_AUTO',
        field: 'auto',
        reason: 'auto must be true or false — got: ' + JSON.stringify(data['auto']),
      })
    }
  }

  let paths: string[] | undefined
  if (data['paths'] !== undefined) {
    const rawPaths = data['paths']
    if (!isStringList(rawPaths)) {
      violations.push({
        code: 'BAD_PATHS',
        field: 'paths',
        reason: 'paths must be a list of glob strings',
      })
    } else {
      const list = rawPaths.map((p) => p.trim()).filter((p) => p !== '')
      if (list.length === 0) {
        violations.push({
          code: 'BAD_PATHS',
          field: 'paths',
          reason: 'an empty paths list matches nothing — drop the field instead',
        })
      } else if (list.some((p) => p.length > 256 || p.includes('..'))) {
        violations.push({
          code: 'BAD_PATHS',
          field: 'paths',
          reason: 'globs are ≤ 256 chars without dot-dot segments',
        })
      } else {
        paths = list
      }
    }
  }

  let branch: string | undefined
  if (data['branch'] !== undefined && typeof data['branch'] === 'string') {
    const b = data['branch'].trim()
    if (b === '') {
      violations.push({ code: 'BAD_BRANCH', field: 'branch', reason: 'branch must be a glob' })
    } else if (b.length > 128) {
      violations.push({
        code: 'BAD_BRANCH',
        field: 'branch',
        reason: 'branch glob is ≤ 128 chars',
      })
    } else {
      branch = b
    }
  } else if (data['branch'] !== undefined) {
    violations.push({ code: 'BAD_BRANCH', field: 'branch', reason: 'branch must be a string' })
  }

  let keywords: string[] | undefined
  if (data['keywords'] !== undefined) {
    const rawKw = data['keywords']
    if (!isStringList(rawKw)) {
      violations.push({
        code: 'BAD_KEYWORDS',
        field: 'keywords',
        reason: 'keywords must be a list of word strings',
      })
    } else {
      const list = rawKw.map((k) => k.trim().toLowerCase()).filter((k) => k !== '')
      if (list.length === 0) {
        violations.push({
          code: 'BAD_KEYWORDS',
          field: 'keywords',
          reason: 'an empty keywords list matches nothing — drop the field instead',
        })
      } else if (list.some((k) => k.length > 64)) {
        violations.push({
          code: 'BAD_KEYWORDS',
          field: 'keywords',
          reason: 'keywords are ≤ 64 chars each',
        })
      } else {
        keywords = list
      }
    }
  }

  const note = parsed.body

  if (violations.length > 0) return { ok: false, violations }
  const id =
    fallbackId.trim() !== '' && RULE_ID_RE.test(fallbackId.trim()) ? fallbackId.trim() : 'rule'
  return {
    ok: true,
    rule: {
      id,
      skill,
      auto,
      ...(paths !== undefined ? { paths } : {}),
      ...(branch !== undefined ? { branch } : {}),
      ...(keywords !== undefined ? { keywords } : {}),
      note,
    },
  }
}

// ---------------------------------------------------------------------------
// The matcher — "Auto rules apply exactly when conditions match."
// ---------------------------------------------------------------------------

export interface SkillRuleMatch {
  readonly rule: SkillRule
  /** The matched conditions, rendered for the explain surface. */
  readonly detail: string
}

function conditionMatches(rule: SkillRule, context: SkillSuggestContext): string | null {
  const parts: string[] = []
  if (rule.paths !== undefined) {
    const paths = context.paths ?? []
    const matcher: GitignoreMatcher = compileGitignore(rule.paths)
    const hit = paths.find((p) => matcher.matches(p))
    if (hit === undefined) return null
    parts.push('paths: ' + hit)
  }
  if (rule.branch !== undefined) {
    const branch = context.branch ?? ''
    if (branch === '' || !compileGitignore([rule.branch]).matches(branch)) return null
    parts.push('branch: ' + rule.branch)
  }
  if (rule.keywords !== undefined) {
    const text = ((context.text ?? '') + '\n' + (context.errorText ?? '')).toLowerCase()
    const tokens = tokenize(text)
    for (const kw of rule.keywords) {
      const kwTokens = tokenize(kw)
      const hit =
        kwTokens.length > 0 && kwTokens.every((kt) => tokens.some((x) => tokenMatches(kt, x)))
      if (!hit) return null
    }
    parts.push('keywords: ' + rule.keywords.join(', '))
  }
  if (parts.length === 0) return null // a condition-less rule never fires
  return parts.join('; ')
}

/**
 * The rules whose every declared condition holds in this context, in the
 * given rule order. At least one condition is required — a rule without
 * conditions is meaningless and can never fire ("exactly when conditions
 * match").
 */
export function matchAutoRules(
  rules: readonly SkillRule[],
  context: SkillSuggestContext
): readonly SkillRuleMatch[] {
  const out: SkillRuleMatch[] = []
  for (const rule of rules) {
    const detail = conditionMatches(rule, context)
    if (detail !== null) out.push({ rule, detail })
  }
  return out
}

// ---------------------------------------------------------------------------
// The mute state — "Explain why a skill is suggested; one-click mute."
// ---------------------------------------------------------------------------

export interface SkillMuteState {
  readonly version: typeof SKILL_MUTE_STATE_VERSION
  readonly skills: readonly string[]
  readonly rules: readonly string[]
}

export type SkillMuteRef =
  | { readonly kind: 'skill'; readonly id: string }
  | {
      readonly kind: 'rule'
      readonly id: string
    }

const MUTE_ID_MAX = 128

function addMuted(list: readonly string[], id: string): string[] {
  if (id === '' || id.length > MUTE_ID_MAX) return [...list]
  const next = list.filter((x) => x !== id)
  next.push(id)
  return next.sort((a, b) => a.localeCompare(b))
}

/** One-click mute: returns the NEW state (the caller persists it). */
export function muteSuggestion(state: SkillMuteState, ref: SkillMuteRef): SkillMuteState {
  if (ref.kind === 'skill') {
    return {
      version: SKILL_MUTE_STATE_VERSION,
      skills: addMuted(state.skills, ref.id),
      rules: [...state.rules],
    }
  }
  return {
    version: SKILL_MUTE_STATE_VERSION,
    skills: [...state.skills],
    rules: addMuted(state.rules, ref.id),
  }
}

export function isSuggestionMuted(state: SkillMuteState, ref: SkillMuteRef): boolean {
  return ref.kind === 'skill' ? state.skills.includes(ref.id) : state.rules.includes(ref.id)
}

/** The persisted shape: stable key order, one line of JSON. */
export function serializeSkillMutes(state: SkillMuteState): string {
  return JSON.stringify({
    version: SKILL_MUTE_STATE_VERSION,
    skills: [...state.skills],
    rules: [...state.rules],
  })
}

/** Parse the persisted shape; malformed input answers null, never throws. */
export function parseSkillMutes(raw: string): SkillMuteState | null {
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return null
  const rec = data as Record<string, unknown>
  if (rec['version'] !== SKILL_MUTE_STATE_VERSION) return null
  const isIdList = (v: unknown): v is string[] =>
    Array.isArray(v) && v.every((x) => typeof x === 'string' && x !== '' && x.length <= MUTE_ID_MAX)
  if (!isIdList(rec['skills']) || !isIdList(rec['rules'])) return null
  return { version: SKILL_MUTE_STATE_VERSION, skills: rec['skills'], rules: rec['rules'] }
}

// ---------------------------------------------------------------------------
// The usage stats — "Local usage stats to rank."
// ---------------------------------------------------------------------------

export interface SkillUsageStat {
  readonly skillId: string
  readonly count: number
  /** Epoch ms of the most recent use. */
  readonly lastUsedAt: number
}

/** Record one use: bumps the count and stamps the recency (returns NEW). */
export function recordSkillUse(
  stats: readonly SkillUsageStat[],
  skillId: string,
  now: number
): SkillUsageStat[] {
  const existing = stats.find((s) => s.skillId === skillId)
  if (existing === undefined) {
    return [...stats, { skillId, count: 1, lastUsedAt: now }]
  }
  return stats.map((s) =>
    s.skillId === skillId ? { skillId, count: s.count + 1, lastUsedAt: now } : s
  )
}

/**
 * The usage multiplier (1 .. SKILL_USAGE_MAX_BOOST): exponential decay over
 * the half-life, scaled by the use count. Zero history → exactly 1 —
 * usage history promotes, never manufactures (the M36 frecency rule).
 */
export function usageMultiplier(
  stats: readonly SkillUsageStat[],
  skillId: string,
  now: number
): number {
  const stat = stats.find((s) => s.skillId === skillId)
  if (stat === undefined || stat.count <= 0) return 1
  const ageMs = Math.max(0, now - stat.lastUsedAt)
  const ageDays = ageMs / (24 * 60 * 60 * 1000)
  const recency = Math.pow(0.5, ageDays / SKILL_USAGE_HALF_LIFE_DAYS)
  const countFactor = Math.min(stat.count, 4) / 4
  return 1 + (SKILL_USAGE_MAX_BOOST - 1) * recency * countFactor
}

// ---------------------------------------------------------------------------
// The labeled-set evaluation — "Suggestions precision ≥ 70%."
// ---------------------------------------------------------------------------

export interface LabeledSuggestCase {
  readonly context: SkillSuggestContext
  /** The skill ids a correct suggester surfaces for this context. */
  readonly expected: readonly string[]
}

export interface LabeledCaseVerdict {
  readonly context: SkillSuggestContext
  readonly expected: readonly string[]
  readonly suggested: readonly string[]
  readonly truePositives: number
  readonly falsePositives: number
}

export interface SuggestionPrecision {
  /** Micro-precision over the set: ΣTP / (ΣTP + ΣFP). */
  readonly precision: number
  readonly truePositives: number
  readonly falsePositives: number
  readonly cases: readonly LabeledCaseVerdict[]
}

/**
 * Score a labeled set the way the acceptance criterion measures it: every
 * suggested skill that is in the case's expected list is a true positive,
 * everything else a false positive; expected-but-missed skills are recall,
 * not precision. An empty labeled set answers precision 0 (nothing
 * verified).
 */
export function evaluateSuggestionPrecision(
  labeled: readonly LabeledSuggestCase[],
  entries: readonly SkillSuggestEntry[],
  opts: SkillSuggestOptions = {}
): SuggestionPrecision {
  let tp = 0
  let fp = 0
  const cases: LabeledCaseVerdict[] = []
  for (const c of labeled) {
    const suggested = suggestSkills(entries, c.context, opts)
    const expected = new Set(c.expected)
    const caseTp = suggested.filter((s) => expected.has(s.skillId)).length
    const caseFp = suggested.length - caseTp
    tp += caseTp
    fp += caseFp
    cases.push({
      context: c.context,
      expected: c.expected,
      suggested: suggested.map((s) => s.skillId),
      truePositives: caseTp,
      falsePositives: caseFp,
    })
  }
  const total = tp + fp
  return { precision: total === 0 ? 0 : tp / total, truePositives: tp, falsePositives: fp, cases }
}
