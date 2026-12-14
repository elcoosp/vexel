/**
 * M112 — the context optimizer without a browser: the compression ladder
 * (full → comments → signatures → summary), the relevance-ranked packing
 * at 50% budget, the pinned candidate that is never dropped, and the
 * per-change explanation (the preview the attach pipeline renders).
 *
 * Run: node examples/context-optimizer.mts
 */
import { compressToRung, optimizeContext } from '../packages/core/src/context-optimizer.ts'
import { estimateTokens } from '../packages/core/src/tokens.ts'

const NOW = 1_700_000_000_000
const filler = Array.from(
  { length: 30 },
  (_, i) => 'body line ' + String(i) + ' with ordinary words to spend space honestly here'
).join('\n')

const candidates = [
  {
    id: 'tokens',
    path: 'src/tokens/estimator.ts',
    content:
      'export function estimateTokens(text: string): number {\n  // the calibrated estimator\n  return text.length / 4\n}\n' +
      filler,
    symbols: ['estimateTokens'],
    lastTouchedAt: NOW,
  },
  {
    id: 'budget',
    path: 'src/tokens/budget.ts',
    content: 'export const tokenBudget = 4096 // the budget guard\n' + filler,
    symbols: ['tokenBudget'],
    lastTouchedAt: NOW - 3_600_000,
  },
  {
    id: 'theme',
    path: 'src/ui/theme.ts',
    content: 'export const theme = { dark: true }\n' + filler,
    symbols: ['theme'],
    lastTouchedAt: null,
  },
  {
    id: 'pinned',
    path: 'docs/architecture.md',
    content: '# Architecture\n\nThe core stays pure; the shells stay thin.\n' + filler,
    symbols: [],
    pinned: true,
    lastTouchedAt: null,
  },
]

const fullTokens = candidates.reduce((sum, c) => sum + estimateTokens(c.content), 0)
const halfBudget = Math.floor(fullTokens * 0.5)
console.log('[corpus]', fullTokens, 'tokens → budget', halfBudget)

// 1. The ladder, rung by rung, on the biggest file.
for (const rung of ['full', 'comments', 'signatures', 'summary'] as const) {
  const text = compressToRung(candidates[0]!.content, rung)
  console.log('[rung]', rung, estimateTokens(text), 'tokens')
}

// 2. The pack at 50% budget: relevance first, pinned never dropped.
const result = optimizeContext({
  query: 'token budget estimator',
  budgetTokens: halfBudget,
  candidates,
  now: NOW,
})
console.log(
  '[pack]',
  result.included.map(
    (i) => i.path + ' @ ' + i.rung + ' (' + i.tokensBefore + '→' + i.tokensAfter + ')'
  )
)
console.log(
  '[excluded]',
  result.excluded.map((e) => e.path + ' (' + e.reason + ')')
)
console.log('[tokens]', result.totalTokensBefore, '→', result.totalTokensAfter, 'of', halfBudget)

// 3. The explanation lists every change; determinism gives the cache key.
for (const line of result.explanation) console.log('[change]', line)
console.log('[cacheKey]', result.cacheKey, 'withinBudget:', result.withinBudget)
