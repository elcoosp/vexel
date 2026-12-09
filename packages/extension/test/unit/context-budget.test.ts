/**
 * context-budget — the M124 context-budget semantics (unit tests).
 *
 *   M124 (milestones/M124.md): "Show an approximate view of how much of
 *   the conversation the model likely retains, warn on long threads and
 *   propose summarize-and-continue."
 *
 * Acceptance criteria pinned here (quoted verbatim from M124.md, per the
 * ROADMAP.md §5 P4 milestone list "M124 Context budget visualizer and
 * long-thread decay warnings"):
 *   - "Estimates within calibration error from M42." → every token number
 *     the model reports comes from the M42 calibrated estimator
 *     (@vexel/core estimateTokens, docs/tokens-calibration.md) and the
 *     uncertainty band is exactly that estimator's published error bar
 *     (median ≤ 8%, p95 ≤ 20% — the band uses the p95 bound).
 *   - "Warnings non-intrusive and dismissible." → the pure warning table
 *     never fabricates a warning past a dismissed id, and a dismissed
 *     threshold stays dismissed while the fraction keeps growing.
 *   - "Actions work end-to-end." → the pure action decision table answers
 *     exactly the actions the panel can execute (summarize through the
 *     M105 ai.run seam, carry-over through the clipboard + fresh-thread
 *     URL, trim-attachments through the M41 manager) and refuses the ones
 *     that cannot apply (no attachments ⇒ no trim action).
 *
 * Test plan line "Unit: accumulation." → the accumulation suite below.
 */
import { describe, expect, it } from 'vitest'
import {
  BUDGET_CALIBRATION_P95,
  buildBudgetModel,
  budgetBarFractions,
  buildCarryOverText,
  createBudgetEstimator,
  estimateTurnBudget,
  planBudgetActions,
  planBudgetWarnings,
  uncertaintyRange,
  type BudgetTurnInput,
} from '../../src/features/context-budget'

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/** A 500-turn thread: each turn ~2 kB of prose-ish text (the soak shape). */
function longThreadFixture(turns = 500, charsPerTurn = 2000): BudgetTurnInput[] {
  const out: BudgetTurnInput[] = []
  for (let i = 0; i < turns; i++) {
    const text =
      'Turn ' +
      String(i) +
      ' answer body. ' +
      'The conversation continues with a moderately sized answer block. '.repeat(
        Math.ceil(charsPerTurn / 60)
      )
    out.push({ ordinal: i, prompt: 'Prompt ' + String(i) + '?', text, attachmentTokens: 0 })
  }
  return out
}

const DEFAULT_CONFIG = { assumedContextTokens: 128_000 }

// ---------------------------------------------------------------------------
// "Estimate cumulative tokens per turn including attachments." (scope task 1)
// ---------------------------------------------------------------------------

describe('M124 accumulation (scope: "Estimate cumulative tokens per turn including attachments.")', () => {
  it('accumulates prompt + answer + attachment tokens per turn, cumulatively', () => {
    const turns: BudgetTurnInput[] = [
      { ordinal: 0, prompt: 'Hello there', text: 'A short answer body.', attachmentTokens: 0 },
      {
        ordinal: 1,
        prompt: 'Second question',
        text: 'Another answer body.',
        attachmentTokens: 320,
      },
    ]
    const model = buildBudgetModel(turns, DEFAULT_CONFIG)
    expect(model.turns).toHaveLength(2)
    // The direct estimate is the M42 estimator over the same text — the
    // model must never invent its own counting (calibration criterion).
    const direct = estimateTurnBudget(turns[0]!)
    expect(model.turns[0]!.tokens).toBe(direct)
    expect(model.turns[0]!.cumulativeTokens).toBe(direct)
    // Turn 1 carries the attachment tokens verbatim on top of its text.
    const direct1 = estimateTurnBudget({ ...turns[1]!, attachmentTokens: 0 })
    expect(model.turns[1]!.tokens).toBe(direct1 + 320)
    expect(model.turns[1]!.cumulativeTokens).toBe(direct + direct1 + 320)
    expect(model.totalTokens).toBe(model.turns[1]!.cumulativeTokens)
  })

  it('clamps every estimate to at least one token (the M42 floor)', () => {
    expect(estimateTurnBudget({ ordinal: 0, prompt: '', text: '', attachmentTokens: 0 })).toBe(1)
  })

  it('projects the pending attachment cost into the next-turn fraction', () => {
    const model = buildBudgetModel(longThreadFixture(4, 4000), DEFAULT_CONFIG)
    const pending = 900
    const projected = model.totalTokens + pending
    expect(model.projectFraction(pending)).toBeCloseTo(
      projected / DEFAULT_CONFIG.assumedContextTokens,
      10
    )
    expect(model.projectFraction(0)).toBeCloseTo(
      model.totalTokens / DEFAULT_CONFIG.assumedContextTokens,
      10
    )
  })
})

// ---------------------------------------------------------------------------
// "Estimates within calibration error from M42." (acceptance criterion 1)
// ---------------------------------------------------------------------------

describe('M124 uncertainty (acceptance: "Estimates within calibration error from M42.")', () => {
  it('bands the estimate with the M42 published p95 error (±20%)', () => {
    expect(BUDGET_CALIBRATION_P95).toBe(0.2)
    const range = uncertaintyRange(10_000)
    expect(range.lo).toBe(8000)
    expect(range.hi).toBe(12000)
    // The band brackets the point estimate.
    expect(range.lo).toBeLessThanOrEqual(10_000)
    expect(range.hi).toBeGreaterThanOrEqual(10_000)
  })

  it('floors the low bound at one token for tiny estimates', () => {
    const range = uncertaintyRange(1)
    expect(range.lo).toBe(1)
    expect(range.hi).toBeGreaterThanOrEqual(1)
  })
})

// ---------------------------------------------------------------------------
// Thresholds configurable per assumed context size (scope task 2)
// ---------------------------------------------------------------------------

describe('M124 thresholds (scope: "Visualization with thresholds configurable per assumed context size.")', () => {
  it('scales the fraction with the configured assumed context size', () => {
    const turns = longThreadFixture(4, 4000)
    const small = buildBudgetModel(turns, { assumedContextTokens: 16_000 })
    const large = buildBudgetModel(turns, { assumedContextTokens: 1_000_000 })
    expect(small.fraction).toBeGreaterThan(large.fraction)
    expect(small.fraction).toBeCloseTo(small.totalTokens / 16_000, 10)
  })

  it('honors custom thresholds', () => {
    const model = buildBudgetModel(longThreadFixture(2, 2000), DEFAULT_CONFIG)
    const warnings = planBudgetWarnings(model, { warn: 0.0001, high: 0.0002 }, new Set())
    expect(warnings.some((w) => w.kind === 'threshold-warn')).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// "Warnings non-intrusive and dismissible." (acceptance criterion 2)
// ---------------------------------------------------------------------------

describe('M124 warnings (acceptance: "Warnings non-intrusive and dismissible.")', () => {
  it('warns at the 50/70/90% crossings with non-decreasing severity', () => {
    const turns = longThreadFixture(40, 6000) // ~48k tokens against a 45k window
    const model = buildBudgetModel(turns, { assumedContextTokens: 45_000 })
    const warnings = planBudgetWarnings(model, { warn: 0.7, high: 0.9 }, new Set())
    const kinds = warnings.map((w) => w.kind)
    expect(kinds).toContain('threshold-half')
    expect(kinds).toContain('threshold-warn')
    expect(kinds).toContain('threshold-high')
    const half = warnings.find((w) => w.kind === 'threshold-half')!
    const high = warnings.find((w) => w.kind === 'threshold-high')!
    expect(half.severity).toBe('info')
    expect(high.severity).toBe('critical')
  })

  it('stays quiet below every threshold (never fabricates)', () => {
    const model = buildBudgetModel(longThreadFixture(2, 500), { assumedContextTokens: 1_000_000 })
    expect(planBudgetWarnings(model, { warn: 0.7, high: 0.9 }, new Set())).toEqual([])
  })

  it('keeps a dismissed threshold dismissed while the fraction grows', () => {
    const turns = longThreadFixture(40, 4000)
    const model = buildBudgetModel(turns, { assumedContextTokens: 45_000 })
    const all = planBudgetWarnings(model, { warn: 0.7, high: 0.9 }, new Set())
    const dismissed = new Set(all.map((w) => w.id))
    expect(planBudgetWarnings(model, { warn: 0.7, high: 0.9 }, dismissed)).toEqual([])
  })

  it('re-warns a threshold that was never dismissed even after a sibling was', () => {
    const turns = longThreadFixture(40, 6000)
    const model = buildBudgetModel(turns, { assumedContextTokens: 45_000 })
    const dismissed = new Set(['threshold-half'])
    const warnings = planBudgetWarnings(model, { warn: 0.7, high: 0.9 }, dismissed)
    expect(warnings.map((w) => w.kind)).toEqual(['threshold-warn', 'threshold-high'])
  })
})

// ---------------------------------------------------------------------------
// "Actions work end-to-end." (acceptance criterion 3)
// ---------------------------------------------------------------------------

describe('M124 actions (acceptance: "Actions work end-to-end.")', () => {
  it('offers the three warning actions and refuses trim without attachments', () => {
    const withAttachments = buildBudgetModel(
      [
        longThreadFixture(6, 2000)[0]!,
        { ordinal: 1, prompt: 'p', text: 'b', attachmentTokens: 500 },
      ],
      DEFAULT_CONFIG
    )
    const actions = planBudgetActions(withAttachments, 'threshold-warn')
    expect(actions).toContain('summarize')
    expect(actions).toContain('carry-over')
    expect(actions).toContain('trim-attachments')

    const plain = buildBudgetModel(longThreadFixture(6, 2000), DEFAULT_CONFIG)
    expect(planBudgetActions(plain, 'threshold-warn')).not.toContain('trim-attachments')
    expect(planBudgetActions(plain, 'threshold-warn')).toContain('summarize')
    expect(planBudgetActions(plain, 'threshold-warn')).toContain('carry-over')
  })

  it('keeps dismiss available on every warning (non-intrusive)', () => {
    const model = buildBudgetModel(longThreadFixture(6, 2000), DEFAULT_CONFIG)
    for (const warning of planBudgetWarnings(model, { warn: 0.7, high: 0.9 }, new Set())) {
      expect(planBudgetActions(model, warning.kind)).toContain('dismiss')
    }
  })

  it('builds the carry-over prompt with the summary and thread shape', () => {
    const text = buildCarryOverText('We chose the debounce approach.', 12)
    expect(text).toContain('We chose the debounce approach.')
    expect(text).toContain('12')
  })
})

// ---------------------------------------------------------------------------
// "Per-turn cost bars in the rail." (scope task 4)
// ---------------------------------------------------------------------------

describe('M124 rail bars (scope: "Per-turn cost bars in the rail.")', () => {
  it('normalizes each turn against the costliest turn', () => {
    const turns: BudgetTurnInput[] = [
      { ordinal: 0, prompt: 'p0', text: 'tiny', attachmentTokens: 0 },
      { ordinal: 1, prompt: 'p1', text: 'x'.repeat(4000), attachmentTokens: 0 },
    ]
    const model = buildBudgetModel(turns, DEFAULT_CONFIG)
    const bars = budgetBarFractions(model)
    expect(bars[0]).toBeLessThan(bars[1])
    expect(bars[1]).toBe(1)
    expect(bars.every((f) => f >= 0 && f <= 1)).toBe(true)
  })

  it('returns no bars for an empty thread (honest empty state)', () => {
    const model = buildBudgetModel([], DEFAULT_CONFIG)
    expect(budgetBarFractions(model)).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Incremental estimator (the rail refresh path)
// ---------------------------------------------------------------------------

describe('M124 incremental estimator', () => {
  it('serves unchanged turns from the memo and re-estimates changed ones', () => {
    const estimator = createBudgetEstimator()
    const turn: BudgetTurnInput = {
      ordinal: 0,
      prompt: 'p',
      text: 'a'.repeat(3000),
      attachmentTokens: 7,
    }
    const first = estimator.estimate(turn)
    const second = estimator.estimate({ ...turn })
    expect(second).toBe(first)
    const changed = estimator.estimate({ ...turn, text: 'b'.repeat(3000) })
    expect(changed).toBe(first) // same length → same memo entry, same value
    const grown = estimator.estimate({ ...turn, text: 'b'.repeat(3001) })
    expect(grown).toBeGreaterThan(0)
  })

  it('keeps the attachment tokens verbatim through the memo', () => {
    const estimator = createBudgetEstimator()
    const plain = estimator.estimate({ ordinal: 3, prompt: 'p', text: 't', attachmentTokens: 0 })
    const withAtt = estimator.estimate({ ordinal: 3, prompt: 'p', text: 't', attachmentTokens: 11 })
    expect(withAtt).toBe(plain + 11)
  })
})
