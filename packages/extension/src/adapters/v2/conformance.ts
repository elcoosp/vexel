/**
 * Adapter SDK v2 — the conformance suite (M155).
 *
 *   M155 scope (quoted verbatim): "Conformance tests parameterized by
 *   adapter and fixtures." and "Failures produce actionable diagnostics."
 *
 * The runner executes the rule set over the adapter's OWN API — pure
 * observational checks that never touch the site DOM directly. The
 * parameterization is the adapter's construction: an adapter built
 * against an M8 fixture (packages/testkit/fixtures, the M8 capture
 * workflow) is checked against that fixture; a synthetic stub against a
 * synthetic document. The same rules run in the unit suite, the docs
 * generator and a new adapter's bootstrap session.
 *
 * Rule outcomes are pass / warn / fail with a fix hint — a warn is an
 * honest observation that does not fail the verdict (a fixture may
 * legitimately lack a composer), a fail blocks (a lie, a broken shape or
 * a throw). The suite NEVER throws: a hostile adapter degrades to failed
 * rules (the M7 "degrade, not crash" rule applied to the SDK itself).
 */
import type { AdapterConfidence, AdapterHealth, SiteAdapter } from '../types.ts'
import type { AdapterV2 } from './contract.ts'

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

export type ConformanceRuleId =
  | 'detect-declared'
  | 'composer-resolves'
  | 'submit-resolves'
  | 'turn-shape'
  | 'turn-state'
  | 'streaming-api'
  | 'health-ledger'
  | 'capability-honesty'
  | 'dispose-idempotent'

export type ConformanceStatus = 'pass' | 'warn' | 'fail'

export interface ConformanceRuleResult {
  rule: ConformanceRuleId
  status: ConformanceStatus
  /** What was observed (the diagnostics body). */
  detail: string
  /** The expected shape/value (failures only). */
  expected?: string
  /** The observed shape/value (failures only). */
  actual?: string
  /** The fix hint (failures and warns — actionable, never vague). */
  hint?: string
}

export interface ConformanceReport {
  adapter: string
  rules: readonly ConformanceRuleResult[]
}

export interface ConformanceVerdict {
  passed: boolean
  failedCount: number
  warnCount: number
}

const CONFIDENCE_VOCABULARY: readonly AdapterConfidence[] = ['primary', 'fallback', 'missing']
const TURN_STATES: readonly string[] = ['idle', 'streaming', 'complete']

function isConfidence(value: unknown): value is AdapterConfidence {
  return typeof value === 'string' && (CONFIDENCE_VOCABULARY as readonly string[]).includes(value)
}

function isElementLike(value: unknown): boolean {
  return (
    value !== null &&
    typeof value === 'object' &&
    typeof (value as { querySelector?: unknown }).querySelector === 'function'
  )
}

function safe<T>(fn: () => T, fallback: T): { ok: true; value: T } | { ok: false; value: T } {
  try {
    return { ok: true, value: fn() }
  } catch (error) {
    void error
    return { ok: false, value: fallback }
  }
}

// ---------------------------------------------------------------------------
// The rule set
// ---------------------------------------------------------------------------

/**
 * Run the conformance rule set over one adapter. Every rule is wrapped:
 * an adapter method that throws becomes a failed rule with the hint, not
 * a crashed suite.
 */
export function runConformance(adapter: AdapterV2): ConformanceReport {
  const impl: SiteAdapter = adapter.impl
  const rules: ConformanceRuleResult[] = []
  const caps = adapter.meta.capabilities

  // 1. detect-declared — detect() is a boolean answer, never an error.
  const detect = safe(() => impl.detect(), false as unknown as boolean)
  if (!detect.ok) {
    rules.push({
      rule: 'detect-declared',
      status: 'fail',
      detail: 'detect() threw',
      expected: 'boolean',
      actual: 'throw',
      hint: 'detect() must answer a boolean for every page — guard the URL parse.',
    })
  } else if (typeof detect.value !== 'boolean') {
    rules.push({
      rule: 'detect-declared',
      status: 'fail',
      detail: 'detect() answered a non-boolean',
      expected: 'boolean',
      actual: typeof detect.value,
      hint: 'detect() must answer a boolean for every page.',
    })
  } else {
    rules.push({ rule: 'detect-declared', status: 'pass', detail: 'detect() answered a boolean' })
  }

  // 2. composer-resolves — an AdapterResult in the vocabulary.
  const composer = safe(
    () => impl.composer(),
    null as unknown as ReturnType<SiteAdapter['composer']>
  )
  if (!composer.ok || composer.value === null || typeof composer.value !== 'object') {
    rules.push({
      rule: 'composer-resolves',
      status: 'fail',
      detail: 'composer() threw or returned a non-result',
      expected: 'AdapterResult<HTMLElement>',
      actual: composer.ok ? String(composer.value) : 'throw',
      hint: 'composer() must return an AdapterResult (value may be null on a missing anchor — never a throw).',
    })
  } else if (!isConfidence(composer.value.confidence)) {
    rules.push({
      rule: 'composer-resolves',
      status: 'fail',
      detail: 'composer() confidence outside the vocabulary',
      expected: 'primary | fallback | missing',
      actual: String(composer.value.confidence),
      hint: 'Use the M7 confidence vocabulary so features can degrade.',
    })
  } else if (composer.value.value === null && caps.composer) {
    rules.push({
      rule: 'composer-resolves',
      status: 'warn',
      detail: 'the composer anchor did not resolve on this fixture',
      hint: 'Expected on composer-less fixtures; on a real page this is a selector drift — check the M8 canary.',
    })
  } else {
    rules.push({
      rule: 'composer-resolves',
      status: 'pass',
      detail: 'composer() resolved with confidence ' + String(composer.value.confidence),
    })
  }

  // 3. submit-resolves — the structural submit affordance.
  const submit = safe(
    () => impl.submitButton(),
    null as unknown as ReturnType<SiteAdapter['submitButton']>
  )
  if (!submit.ok || submit.value === null || typeof submit.value !== 'object') {
    rules.push({
      rule: 'submit-resolves',
      status: 'fail',
      detail: 'submitButton() threw or returned a non-result',
      expected: 'AdapterResult<HTMLElement>',
      actual: submit.ok ? String(submit.value) : 'throw',
      hint: 'submitButton() must return an AdapterResult, found structurally (never via localized label text).',
    })
  } else if (!isConfidence(submit.value.confidence)) {
    rules.push({
      rule: 'submit-resolves',
      status: 'fail',
      detail: 'submitButton() confidence outside the vocabulary',
      expected: 'primary | fallback | missing',
      actual: String(submit.value.confidence),
      hint: 'Use the M7 confidence vocabulary so features can degrade.',
    })
  } else {
    rules.push({
      rule: 'submit-resolves',
      status: 'pass',
      detail: 'submitButton() resolved with confidence ' + String(submit.value.confidence),
    })
  }

  // 4. turn-shape — every turn: element root, boolean complete, optional
  //    element user/answer, oldest first (the array order).
  const turns = safe(() => impl.turns(), [] as ReturnType<SiteAdapter['turns']>)
  if (!turns.ok || !Array.isArray(turns.value)) {
    rules.push({
      rule: 'turn-shape',
      status: 'fail',
      detail: 'turns() threw or returned a non-array',
      expected: 'AdapterTurn[]',
      actual: turns.ok ? typeof turns.value : 'throw',
      hint: 'turns() must return an array (possibly empty) — never a throw.',
    })
  } else {
    const bad = turns.value.find(
      (turn) =>
        turn === null ||
        typeof turn !== 'object' ||
        !isElementLike(turn.root) ||
        typeof turn.complete !== 'boolean' ||
        (turn.user !== null && !isElementLike(turn.user)) ||
        (turn.answer !== null && !isElementLike(turn.answer))
    )
    if (bad !== undefined) {
      rules.push({
        rule: 'turn-shape',
        status: 'fail',
        detail: 'a turn breaks the AdapterTurn shape',
        expected:
          '{ root: Element, user: Element | null, answer: Element | null, complete: boolean }',
        actual: 'root/user/answer must be element-like; complete must be a boolean',
        hint: 'Return element handles (or null for the optional ones) and a boolean complete flag.',
      })
    } else {
      rules.push({
        rule: 'turn-shape',
        status: 'pass',
        detail: String(turns.value.length) + ' turn(s) in order, oldest first',
      })
    }
  }

  // 5. turn-state — the M9 lifecycle vocabulary over every turn.
  if (turns.ok && Array.isArray(turns.value) && turns.value.length > 0) {
    const states = turns.value.map((turn) =>
      safe(() => impl.turnState(turn), null as unknown as string)
    )
    const broken = states.find((state) => !state.ok || !TURN_STATES.includes(String(state.value)))
    if (broken !== undefined) {
      rules.push({
        rule: 'turn-state',
        status: 'fail',
        detail: 'turnState() answered outside the M9 vocabulary',
        expected: 'idle | streaming | complete',
        actual: broken.ok ? String(broken.value) : 'throw',
        hint: 'turnState() must answer the M9 state for every turn — derive from anchors, never cache.',
      })
    } else {
      rules.push({ rule: 'turn-state', status: 'pass', detail: 'every turn answered an M9 state' })
    }
  } else {
    rules.push({
      rule: 'turn-state',
      status: 'pass',
      detail: 'no turns to state-check on this fixture',
    })
  }

  // 6. streaming-api — the locale-independent boolean.
  const streaming = safe(() => impl.isStreaming(), false as unknown as boolean)
  if (!streaming.ok || typeof streaming.value !== 'boolean') {
    rules.push({
      rule: 'streaming-api',
      status: 'fail',
      detail: 'isStreaming() threw or answered a non-boolean',
      expected: 'boolean',
      actual: streaming.ok ? typeof streaming.value : 'throw',
      hint: 'isStreaming() must answer a boolean (the M9 quiescence tracker).',
    })
  } else {
    rules.push({
      rule: 'streaming-api',
      status: 'pass',
      detail: 'isStreaming() answered a boolean',
    })
  }

  // 7. health-ledger — the M7 report shape (the diagnostics/canary payload).
  const health = safe(() => impl.health(), null as unknown as AdapterHealth)
  const healthOk =
    health.ok &&
    health.value !== null &&
    typeof health.value === 'object' &&
    typeof health.value.adapter === 'string' &&
    typeof health.value.detected === 'boolean' &&
    typeof health.value.score === 'number' &&
    Number.isFinite(health.value.score) &&
    health.value.score >= 0 &&
    health.value.score <= 1 &&
    Array.isArray(health.value.anchors) &&
    health.value.anchors.every(
      (anchor) =>
        anchor !== null &&
        typeof anchor === 'object' &&
        typeof anchor.anchor === 'string' &&
        typeof anchor.resolved === 'boolean' &&
        isConfidence(anchor.confidence)
    )
  if (!healthOk) {
    rules.push({
      rule: 'health-ledger',
      status: 'fail',
      detail: 'health() is not a valid M7 ledger',
      expected:
        '{ adapter: string, detected: boolean, score: 0..1, anchors: [{ anchor, resolved, confidence }] }',
      actual: 'a malformed report (see the M7 contract)',
      hint: 'Return the M7 AdapterHealth shape — the M5 diagnostics and the M8 canary read it.',
    })
  } else {
    rules.push({ rule: 'health-ledger', status: 'pass', detail: 'the ledger has the M7 shape' })
  }

  // 8. capability-honesty — declared flags must be implemented (the lie
  //    detector: the M155 risk mitigation is honest capability flags).
  const honestyChecks: ReadonlyArray<{ flag: string; implemented: boolean; fix: string }> = [
    {
      flag: 'composer',
      implemented: typeof impl.composer === 'function',
      fix: 'implement composer()',
    },
    {
      flag: 'attachments',
      implemented: typeof impl.attachments === 'function',
      fix: 'implement attachments()',
    },
    {
      flag: 'streaming',
      implemented: typeof impl.isStreaming === 'function',
      fix: 'implement isStreaming()',
    },
    {
      flag: 'code-model',
      implemented: typeof impl.responseModel === 'function',
      fix: 'implement responseModel()',
    },
    {
      flag: 'history',
      implemented: typeof (impl as unknown as { history?: unknown }).history === 'function',
      fix: 'implement history()',
    },
  ]
  const lies = honestyChecks.filter(
    (check) => caps[check.flag as keyof typeof caps] === true && !check.implemented
  )
  if (lies.length > 0) {
    const first = lies[0]
    rules.push({
      rule: 'capability-honesty',
      status: 'fail',
      detail:
        'declared capabilities the object does not implement: ' +
        lies.map((lie) => lie.flag).join(', '),
      expected: 'every declared flag has a backing implementation',
      actual: lies.map((lie) => lie.flag + ' declared but missing').join('; '),
      hint:
        'Declare ' +
        (first?.flag ?? 'the flag') +
        ': false in the capabilities, or ' +
        (first?.fix ?? 'implement the seam') +
        '.',
    })
  } else {
    rules.push({
      rule: 'capability-honesty',
      status: 'pass',
      detail: 'every declared flag is implemented',
    })
  }

  // 9. dispose-idempotent — the teardown runs twice without throwing
  //    (the M6 reconcile contract disposes and re-boots).
  const dispose = safe(() => {
    impl.dispose()
    impl.dispose()
    return true
  }, false)
  rules.push(
    dispose.ok
      ? { rule: 'dispose-idempotent', status: 'pass', detail: 'dispose() survived a double call' }
      : {
          rule: 'dispose-idempotent',
          status: 'fail',
          detail: 'dispose() threw (once or on the second call)',
          expected: 'idempotent teardown',
          actual: 'throw',
          hint: 'Guard the tracker/observer teardown so a second dispose is a no-op.',
        }
  )

  return { adapter: adapter.meta.id, rules }
}

// ---------------------------------------------------------------------------
// The verdict + the actionable diagnostics (AC 3)
// ---------------------------------------------------------------------------

/** The verdict: any fail blocks; warns are honest observations. */
export function conformanceVerdict(report: ConformanceReport): ConformanceVerdict {
  const failedCount = report.rules.filter((rule) => rule.status === 'fail').length
  const warnCount = report.rules.filter((rule) => rule.status === 'warn').length
  return { passed: failedCount === 0, failedCount, warnCount }
}

/**
 * The human-facing diagnostics for the failed rules: rule id, expected vs
 * actual and the fix hint — "actionable" means the next step is on the
 * line, not a stack trace.
 */
export function formatConformanceDiagnostics(report: ConformanceReport): string {
  const lines: string[] = []
  for (const rule of report.rules) {
    if (rule.status === 'pass') continue
    const head = '[' + rule.status.toUpperCase() + '] ' + rule.rule + ' — ' + rule.detail
    lines.push(head)
    if (rule.expected !== undefined) lines.push('    expected: ' + rule.expected)
    if (rule.actual !== undefined) lines.push('    actual:   ' + rule.actual)
    if (rule.hint !== undefined) lines.push('    fix:      ' + rule.hint)
  }
  if (lines.length === 0) return 'All conformance rules passed for ' + report.adapter + '.'
  return lines.join('\n')
}
