/**
 * M182 (milestones/M182.md) — the microcopy lint (the pure half, @vexel/ui).
 *
 * M182.md scope line pinned here (quoted verbatim):
 *   "Microcopy review across locales."
 *
 * Acceptance criterion implemented as code:
 *   "Microcopy reviewed in all locales." — the lint is script-aware, not
 *   anglocentric: sentence case and terminal punctuation are LATIN-script
 *   rules (CJK and RTL copy have neither case nor the latin period); the
 *   rules that hold everywhere are the per-kind length budgets, the
 *   placeholder ban (TODO/FIXME/XXX/lorem ipsum in any locale) and the
 *   brand-voice swaps. Labels live in the callers' lingui catalogs (24
 *   locales since M173); this module is the review TOOLING over any
 *   locale's copy — pass the entries, get the violations with rule id,
 *   measured detail and locale.
 *
 * The brand voice is DATA (BRAND_VOICE): docs/design-language.md restates
 * it, the lint enforces it, and a voice debate ends at the table — the
 * same arbiter pattern the motion spec uses (ADR 0124).
 */

export type MicrocopyKind = 'button' | 'label' | 'title' | 'helper'

/** Per-kind character budgets (chars, all scripts — glyphs, not bytes). */
export const MICROCOPY_KIND_BUDGETS: Readonly<Record<MicrocopyKind, number>> = {
  button: 24,
  label: 32,
  title: 48,
  helper: 80,
}

export type MicrocopyRuleId =
  | 'sentence-case'
  | 'no-trailing-period'
  | 'terminal-period'
  | 'no-jargon'
  | 'length-budget'
  | 'no-placeholder'

/** The reviewed rule table (the M182 review checklist, as data). */
export const MICROCOPY_RULES: readonly {
  id: MicrocopyRuleId
  scope: 'latin' | 'all'
  detail: string
}[] = [
  {
    id: 'sentence-case',
    scope: 'latin',
    detail: 'copy starting with a latin letter starts uppercase',
  },
  {
    id: 'no-trailing-period',
    scope: 'latin',
    detail: 'buttons, labels and titles are not sentences — no trailing period',
  },
  {
    id: 'terminal-period',
    scope: 'latin',
    detail: 'helper text is a sentence — it ends with a period',
  },
  { id: 'no-jargon', scope: 'all', detail: 'brand voice: plain words (the BRAND_VOICE swaps)' },
  {
    id: 'length-budget',
    scope: 'all',
    detail: `per-kind budgets ${JSON.stringify(MICROCOPY_KIND_BUDGETS)}`,
  },
  {
    id: 'no-placeholder',
    scope: 'all',
    detail: 'TODO/FIXME/XXX/lorem ipsum are build-breakers, in any locale',
  },
]

/**
 * The brand-voice swap table — jargon term (lowercase key) → the
 * plain-word replacement. Every replacement is shorter than the term
 * (plain words are shorter words); the lint matches whole words
 * case-insensitively.
 */
export const BRAND_VOICE: Readonly<Record<string, string>> = {
  utilize: 'use',
  leverage: 'use',
  seamless: 'smooth',
  empower: 'enable',
  'in order to': 'to',
  'please note that': '',
  'at this time': 'now',
  'in the event that': 'if',
  'prior to': 'before',
  subsequently: 'then',
  initialize: 'start',
  terminate: 'stop',
  remediate: 'fix',
}

export interface MicrocopyEntry {
  /** The catalog key or surface id the copy belongs to. */
  id: string
  /** The reviewed string (already translated — one entry per locale). */
  text: string
  kind: MicrocopyKind
  /** BCP-47 locale tag of this entry (the review is per locale). */
  locale: string
}

export interface MicrocopyViolation {
  rule: MicrocopyRuleId
  id: string
  locale: string
  detail: string
}

/** Latin-script detection: any latin letter present → the latin rules apply. */
function isLatinScript(text: string): boolean {
  return /[A-Za-z]/.test(text)
}

function wordBoundaryMatch(text: string, term: string): boolean {
  return getTermMatcher(term).test(text)
}

/**
 * Term matchers compile once per term (module-level cache) — the lint
 * runs over whole catalog sweeps, and per-entry regex construction made
 * the 500-entry sweep 3.3 ms instead of the sub-millisecond data walk
 * the bench budgets.
 */
const TERM_MATCHERS = new Map<string, RegExp>()
function getTermMatcher(term: string): RegExp {
  let re = TERM_MATCHERS.get(term)
  if (!re) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    re = new RegExp(`(^|\\s)${escaped}(\\s|$|[.,!?:;])`, 'i')
    TERM_MATCHERS.set(term, re)
  }
  return re
}

/** The copy lint: every rule, one pass, honest violations with details. */
export function lintMicrocopy(entries: readonly MicrocopyEntry[]): MicrocopyViolation[] {
  const violations: MicrocopyViolation[] = []
  for (const e of entries) {
    const trimmed = e.text.trim()
    if (/TODO|FIXME|XXX|lorem ipsum/i.test(trimmed)) {
      violations.push({
        rule: 'no-placeholder',
        id: e.id,
        locale: e.locale,
        detail: 'placeholder text in shipped copy',
      })
    }
    for (const [term, replacement] of Object.entries(BRAND_VOICE)) {
      if (wordBoundaryMatch(trimmed, term)) {
        violations.push({
          rule: 'no-jargon',
          id: e.id,
          locale: e.locale,
          detail: `brand voice: say "${replacement}" not "${term}"`,
        })
      }
    }
    const budget = MICROCOPY_KIND_BUDGETS[e.kind]
    if (trimmed.length > budget) {
      violations.push({
        rule: 'length-budget',
        id: e.id,
        locale: e.locale,
        detail: `${trimmed.length} chars over the ${budget}-char ${e.kind} budget`,
      })
    }
    if (isLatinScript(trimmed)) {
      if (/^[a-z]/.test(trimmed)) {
        violations.push({
          rule: 'sentence-case',
          id: e.id,
          locale: e.locale,
          detail: 'copy starts with a lowercase latin letter',
        })
      }
      if (e.kind !== 'helper' && trimmed.endsWith('.')) {
        violations.push({
          rule: 'no-trailing-period',
          id: e.id,
          locale: e.locale,
          detail: 'buttons, labels and titles do not take a trailing period',
        })
      }
      if (
        e.kind === 'helper' &&
        !trimmed.endsWith('.') &&
        !trimmed.endsWith('!') &&
        !trimmed.endsWith('?')
      ) {
        violations.push({
          rule: 'terminal-period',
          id: e.id,
          locale: e.locale,
          detail: 'helper text ends without a terminal period',
        })
      }
    }
  }
  return violations
}
