/**
 * M124 (milestones/M124.md) — the context-budget model.
 *
 *   "Show an approximate view of how much of the conversation the model
 *    likely retains, warn on long threads and propose summarize-and-continue."
 *
 * Scope lines pinned here (quoted verbatim):
 *   "Estimate cumulative tokens per turn including attachments."
 *   "Visualization with thresholds configurable per assumed context size."
 *   "Warnings with actions: summarize, start new thread with carry-over,
 *    remove large attachments."
 *   "Per-turn cost bars in the rail."
 *   "Explain uncertainty."
 *
 * Acceptance criteria pinned here:
 *   - "Estimates within calibration error from M42." → every token number
 *     comes from the M42 calibrated estimator (@vexel/core estimateTokens,
 *     docs/tokens-calibration.md); the module adds NO counting of its own,
 *     and the uncertainty band is the estimator's published p95 error
 *     (median ≤ 8%, p95 ≤ 20% — {@link BUDGET_CALIBRATION_P95}), so the UI
 *     can only ever show a labeled estimate with a range (the milestone's
 *     "Risk: misleading precision. Mitigation: labeled estimate, ranges.").
 *   - "Warnings non-intrusive and dismissible." → the warning table is a
 *     pure decision table over stable threshold ids; a dismissed id stays
 *     dismissed for the session (the panel owns the in-memory set), and a
 *     quiet thread below every threshold produces NO warning at all.
 *   - "Actions work end-to-end." → the action table answers exactly what
 *     the panel can execute through existing seams (the M105 ai.run
 *     summarize, the M62 clipboard carry-over + the fresh `udm=50` thread
 *     URL, the M41 attachment manager for large attachments) and refuses
 *     what cannot apply — `trim-attachments` only when a turn actually
 *     carries attachment tokens.
 *
 * Pure logic only (no chrome.*, no DOM — the thread-model discipline):
 * the rail, the panel and the tests share this seam, and the bench
 * (context-budget.bench.ts) measures the rail-refresh path over a
 * 500-turn soak thread.
 */
import { estimateTokens } from '@vexel/core'

// ---------------------------------------------------------------------------
// Inputs and configuration
// ---------------------------------------------------------------------------

/** One turn for the model: prompt + answer text + the turn's attachments. */
export interface BudgetTurnInput {
  /** The thread position (0-based, the M59/M60 ordinal). */
  ordinal: number
  prompt: string
  text: string
  /** Pre-counted attachment tokens (the M41/M42 ledger numbers ride as-is). */
  attachmentTokens: number
}

export interface BudgetThresholds {
  /** Cumulative fraction where the informational warning fires. */
  half: number
  /** Cumulative fraction where the warning-level warning fires. */
  warn: number
  /** Cumulative fraction where the critical warning fires. */
  high: number
}

/** The default visualization thresholds (fractions of the assumed window). */
export const BUDGET_DEFAULT_THRESHOLDS: BudgetThresholds = { half: 0.5, warn: 0.7, high: 0.9 }

export interface BudgetConfig {
  /** The assumed context window in tokens (settings.budget.assumedContextTokens). */
  assumedContextTokens: number
  /** Threshold overrides (defaults: {@link BUDGET_DEFAULT_THRESHOLDS}). */
  thresholds?: BudgetThresholds
}

/**
 * The M42 estimator's published p95 error bound (docs/tokens-calibration.md:
 * "Median error ≤ 8%, p95 ≤ 20% on the corpus") — the uncertainty band.
 */
export const BUDGET_CALIBRATION_P95 = 0.2

// ---------------------------------------------------------------------------
// Estimation (always through the M42 estimator — no private counting)
// ---------------------------------------------------------------------------

/**
 * The M42 estimate for one turn: prompt + answer text through the
 * calibrated engine, floored at one token, plus the turn's attachment
 * tokens verbatim (they were counted by the same estimator upstream).
 */
export function estimateTurnBudget(turn: BudgetTurnInput): number {
  const text = (turn.prompt === '' ? '' : turn.prompt + '\n\n') + turn.text
  const counted = Math.max(1, estimateTokens(text))
  return counted + Math.max(0, turn.attachmentTokens)
}

export interface BudgetUncertainty {
  /** The low end of the estimate's range (≥ 1). */
  lo: number
  /** The high end of the estimate's range. */
  hi: number
}

/**
 * "Explain uncertainty." — the ±p95-calibration band around a point
 * estimate (the milestone's labeled-estimate mitigation). Tiny estimates
 * floor the low end at one token (the estimator's own floor).
 */
export function uncertaintyRange(tokens: number): BudgetUncertainty {
  const safe = Math.max(1, Math.round(tokens))
  const spread = safe * BUDGET_CALIBRATION_P95
  return {
    lo: Math.max(1, Math.round(safe - spread)),
    hi: Math.max(1, Math.round(safe + spread)),
  }
}

/**
 * The rail-refresh estimator: memoizes per ordinal keyed on the input
 * length, so an observer-driven rail refresh re-estimates only new or
 * grown turns (the M60 rail refreshes on every delivery — the full thread
 * must not re-scan). Same length ⇒ same memo entry (a changed text of the
 * same length estimates identically through the O(n) scan anyway, so the
 * memo never lies).
 */
export interface BudgetEstimator {
  estimate(turn: BudgetTurnInput): number
}

export function createBudgetEstimator(): BudgetEstimator {
  const memo = new Map<number, { length: number; tokens: number }>()
  return {
    estimate(turn: BudgetTurnInput): number {
      const length = turn.prompt.length + turn.text.length
      const hit = memo.get(turn.ordinal)
      if (hit !== undefined && hit.length === length) {
        return hit.tokens + Math.max(0, turn.attachmentTokens)
      }
      const base = estimateTurnBudget({ ...turn, attachmentTokens: 0 })
      memo.set(turn.ordinal, { length, tokens: base })
      return base + Math.max(0, turn.attachmentTokens)
    },
  }
}

// ---------------------------------------------------------------------------
// The model (accumulation + fractions + per-turn bars)
// ---------------------------------------------------------------------------

export type BudgetBand = 'ok' | 'warn' | 'high'

export interface BudgetTurnRow {
  ordinal: number
  /** The turn's own cost (text + attachments, M42-estimated). */
  tokens: number
  /** The attachment share of {@link tokens} (the trim-action evidence). */
  attachmentTokens: number
  /** Cumulative cost through this turn. */
  cumulativeTokens: number
}

export interface BudgetModel {
  turns: readonly BudgetTurnRow[]
  /** The whole thread's estimated cost (last cumulative value). */
  totalTokens: number
  /** totalTokens / assumedContextTokens, clamped to [0, 1]. */
  fraction: number
  /** The band of the CURRENT fraction against the configured thresholds. */
  band: BudgetBand
  /** The assumed window the fractions are computed against. */
  assumedContextTokens: number
  /**
   * The projected fraction after the composer's pending attachments (the
   * M41 ledger total) join as the next turn's cost.
   */
  projectFraction(pendingAttachmentTokens: number): number
}

function bandFor(fraction: number, thresholds: BudgetThresholds): BudgetBand {
  if (fraction >= thresholds.high) return 'high'
  if (fraction >= thresholds.warn) return 'warn'
  return 'ok'
}

/**
 * Build the model: accumulate per-turn (prompt + text + attachments),
 * compute the fraction of the assumed window and the band. An empty
 * thread is an honest zero (no warnings, no bars).
 */
export function buildBudgetModel(
  turns: readonly BudgetTurnInput[],
  config: BudgetConfig
): BudgetModel & { thresholds: BudgetThresholds } {
  const thresholds = config.thresholds ?? BUDGET_DEFAULT_THRESHOLDS
  const rows: BudgetTurnRow[] = []
  let cumulative = 0
  for (const turn of turns) {
    const tokens = estimateTurnBudget(turn)
    cumulative += tokens
    rows.push({
      ordinal: turn.ordinal,
      tokens,
      attachmentTokens: Math.max(0, turn.attachmentTokens),
      cumulativeTokens: cumulative,
    })
  }
  const window = Math.max(1, config.assumedContextTokens)
  const fraction = Math.min(1, cumulative / window)
  return {
    turns: rows,
    totalTokens: cumulative,
    fraction,
    band: bandFor(fraction, thresholds),
    assumedContextTokens: window,
    thresholds,
    projectFraction(pendingAttachmentTokens: number): number {
      const pending = Math.max(0, pendingAttachmentTokens)
      return Math.min(1, (cumulative + pending) / window)
    },
  }
}

/**
 * "Per-turn cost bars in the rail." — each turn's share of the COSTLIEST
 * turn (a relative bar, not a window bar: the rail row answers "how big
 * is this turn next to the others", the panel gauge answers "how full is
 * the window"). Empty thread → no bars.
 */
export function budgetBarFractions(model: Pick<BudgetModel, 'turns'>): number[] {
  const max = model.turns.reduce((best, turn) => Math.max(best, turn.tokens), 0)
  if (max === 0) return model.turns.map(() => 0)
  return model.turns.map((turn) => turn.tokens / max)
}

// ---------------------------------------------------------------------------
// Warnings (non-intrusive, dismissible) + the action table
// ---------------------------------------------------------------------------

export type BudgetWarningId = 'threshold-half' | 'threshold-warn' | 'threshold-high'
export type BudgetWarningSeverity = 'info' | 'warn' | 'critical'

export interface BudgetWarning {
  /** Stable id — the dismissal key (the non-intrusive criterion). */
  id: BudgetWarningId
  kind: BudgetWarningId
  severity: BudgetWarningSeverity
  /** The crossing that fired (0.5 / 0.7 / 0.9 by default). */
  threshold: number
  /** The current cumulative fraction (clamped to [0, 1]). */
  fraction: number
  /** The cumulative estimate at firing time. */
  tokens: number
  /** The uncertainty band around {@link tokens} (the labeled estimate). */
  range: BudgetUncertainty
}

const WARNING_TABLE: ReadonlyArray<{
  id: BudgetWarningId
  severity: BudgetWarningSeverity
  key: keyof BudgetThresholds
}> = [
  { id: 'threshold-half', severity: 'info', key: 'half' },
  { id: 'threshold-warn', severity: 'warn', key: 'warn' },
  { id: 'threshold-high', severity: 'critical', key: 'high' },
]

/**
 * The warning decision table: fire each crossing the current fraction has
 * reached, skip dismissed ids, order by severity. A fraction below every
 * threshold fires nothing; a dismissed id never re-fires this session
 * (the panel owns the set) — the NEXT crossing still does, so the
 * escalation stays visible while remaining dismissible.
 */
export function planBudgetWarnings(
  model: Pick<BudgetModel, 'fraction' | 'totalTokens'>,
  thresholds: Pick<BudgetThresholds, 'warn' | 'high'> & { half?: number },
  dismissed: ReadonlySet<string>
): BudgetWarning[] {
  const half = thresholds.half ?? BUDGET_DEFAULT_THRESHOLDS.half
  const out: BudgetWarning[] = []
  for (const row of WARNING_TABLE) {
    const threshold = row.key === 'half' ? half : thresholds[row.key]
    if (model.fraction < threshold) continue
    if (dismissed.has(row.id)) continue
    out.push({
      id: row.id,
      kind: row.id,
      severity: row.severity,
      threshold,
      fraction: model.fraction,
      tokens: model.totalTokens,
      range: uncertaintyRange(model.totalTokens),
    })
  }
  return out
}

export type BudgetActionId = 'summarize' | 'carry-over' | 'trim-attachments' | 'dismiss'

/**
 * "Warnings with actions: summarize, start new thread with carry-over,
 * remove large attachments." — the action table for one warning. Every
 * warning carries summarize/carry-over/dismiss; `trim-attachments` only
 * when at least one turn actually carries attachment tokens (the M41
 * manager has something to remove — the refusal is the honesty rule).
 */
export function planBudgetActions(
  model: Pick<BudgetModel, 'turns'>,
  warningKind: BudgetWarningId
): readonly BudgetActionId[] {
  const hasAttachments = model.turns.some((turn) => turn.attachmentTokens > 0)
  // The critical threshold leads with the strongest recommendation (the
  // fresh thread), earlier thresholds lead with the lighter one.
  const actions: BudgetActionId[] =
    warningKind === 'threshold-high' ? ['carry-over', 'summarize'] : ['summarize', 'carry-over']
  if (hasAttachments) actions.push('trim-attachments')
  actions.push('dismiss')
  return actions
}

// ---------------------------------------------------------------------------
// Carry-over (the "start new thread" action's payload)
// ---------------------------------------------------------------------------

/**
 * The compact carry-over prompt the user takes into the fresh thread: the
 * summary plus the thread shape. The M125 carry-over feature (NOT built
 * yet — M124's unlocks line) will replace the manual copy with the stored
 * hand-off; this payload is deliberately the same content that seam will
 * persist, so the panel's action cannot drift from the plan.
 */
export function buildCarryOverText(summary: string, turnCount: number): string {
  const clean = summary.replace(/\s+/g, ' ').trim()
  const turns = Math.max(0, Math.round(turnCount))
  return (
    'Continuing from a ' +
    String(turns) +
    '-turn thread. Context so far: ' +
    (clean === '' ? '(no summary available)' : clean) +
    '\n\nCarry on from here; ask for anything you need restated.'
  )
}
