/**
 * context-optimizer — the M112 attach seam.
 *
 *   M112 (milestones/M112.md): "Automatically fit selected context into a
 *   token budget by ranking chunks, collapsing to signatures, removing
 *   boilerplate, and explaining exactly what was changed."
 *
 * The folder-drop pipeline (intake-drop.ts) plans the bundle with the M43
 * engine; when a file does not fit the remaining budget the M43 engine
 * SKIPS it whole (reason `budget`) — a coarse, blind fit where a big
 * query-relevant file vanishes while an earlier small file holds the
 * budget. This seam substitutes the OPTIMIZED document: the full
 * candidate feed rides the relevance ranking and the compression ladder
 * (full → comments → signatures → summary), so the budget-relevant
 * material survives at a compressed rung instead of vanishing; user
 * selections are pinned (the plan's "User pinning to protect critical
 * files" — the M43 `selected` reason maps 1:1) and the explanation rides
 * in the document so nothing changes silently.
 *
 * Honesty rules (the plan's risk mitigation — "hidden loss of relevant
 * code. Mitigation: transparency and easy expand"):
 * - The kill switch (`features.contextOptimizer`) — or a plan that fit
 *   without budget skips — answers the original document untouched
 *   (applied: false).
 * - The optimized document names every change (the AC "Explanation lists
 *   every change") and lists the excluded paths.
 * - The semantic port is optional: today's seam scores lexically (path +
 *   content against the attach query); the core engine's semantic/recency
 *   weights stay available for the companion-backed transport.
 */
import {
  fence,
  optimizeContext,
  type ContextBundle,
  type OptimizationResult,
  type OptimizerCandidate,
} from '@vexel/core'

export interface OptimizedAttachPlan {
  /** True when the optimized document replaced the plan's document. */
  applied: boolean
  /** The document that should attach (optimized or original). */
  doc: string
  beforeTokens: number
  afterTokens: number
  includedCount: number
  excludedCount: number
  /** One line per change (empty when not applied). */
  explanation: readonly string[]
  /** The full optimizer result when applied, else null. */
  result: OptimizationResult | null
}

/** The optimized document header (the attach preview's first line). */
export const OPTIMIZED_DOC_HEADER = '# Context (optimized)'

/** Render the optimized result as an attach document (deterministic). */
export function renderOptimizedDoc(result: OptimizationResult): string {
  const lines: string[] = [OPTIMIZED_DOC_HEADER, '']
  for (const item of result.included) {
    const marker =
      item.rung === 'full'
        ? 'full'
        : item.rung +
          ' (' +
          String(item.tokensBefore) +
          ' → ' +
          String(item.tokensAfter) +
          ' tokens)'
    lines.push('## ' + item.path + ' — ' + marker)
    lines.push('')
    const lang = item.path.slice(item.path.lastIndexOf('.') + 1)
    lines.push(fence(item.content, lang))
    lines.push('')
  }
  if (result.excluded.length > 0) {
    lines.push('## Excluded (did not fit the budget)')
    lines.push('')
    for (const entry of result.excluded) lines.push('- ' + entry.path)
    lines.push('')
  }
  if (result.changes.length > 0) {
    lines.push('## Changes')
    lines.push('')
    for (const line of result.explanation) lines.push('- ' + line)
    lines.push('')
  }
  return lines.join('\n')
}

/**
 * Optimize the attach document for an over-budget plan. `candidates` is
 * the planner's FULL candidate feed (path + content), including the files
 * the M43 engine had to skip (`reason: 'budget'`) — the optimizer either
 * recovers them at a compressed rung or names them in the excluded list.
 * The kill switch, or a plan that fit without budget skips, keeps the
 * M43 document untouched.
 */
export function optimizeBundleForAttach(input: {
  bundle: ContextBundle
  candidates: readonly OptimizerCandidate[]
  enabled: boolean
  query: string
  now?: number
}): OptimizedAttachPlan {
  const { bundle } = input
  const hadBudgetSkips = bundle.skipped.some((entry) => entry.reason === 'budget')
  if (!input.enabled || (bundle.withinBudget && !hadBudgetSkips)) {
    return {
      applied: false,
      doc: bundle.doc,
      beforeTokens: bundle.totalTokens,
      afterTokens: bundle.totalTokens,
      includedCount: bundle.included.length,
      excludedCount: 0,
      explanation: [],
      result: null,
    }
  }
  const pinned = new Set(
    bundle.included.filter((f) => f.reason === 'selected').map((f) => f.relPath)
  )
  const candidates: OptimizerCandidate[] = input.candidates.map((candidate) => ({
    ...candidate,
    pinned: candidate.pinned ?? pinned.has(candidate.path),
  }))
  const result = optimizeContext({
    query: input.query,
    budgetTokens: bundle.budgetTokens,
    candidates,
    now: input.now,
  })
  return {
    applied: true,
    doc: renderOptimizedDoc(result),
    beforeTokens: result.totalTokensBefore,
    afterTokens: result.totalTokensAfter,
    includedCount: result.included.length,
    excludedCount: result.excluded.length,
    explanation: result.explanation,
    result,
  }
}
