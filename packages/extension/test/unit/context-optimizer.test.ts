/**
 * M112 (milestones/M112.md) — the context optimizer attach seam.
 *
 * "Preview of before/after token counts and included/excluded list." /
 * "User pinning to protect critical files." / "Deterministic output for
 * caching." — pinned here over the seam the folder-drop pipeline uses
 * (features/intake-drop.ts): when the M43 plan has to budget-skip files,
 * the full candidate feed rides optimizeBundleForAttach so relevant
 * material survives at a compressed rung; a clean plan (or the kill
 * switch off) keeps the M43 document untouched.
 */
import { describe, expect, it } from 'vitest'
import { planContext, type ContextBundle, type OptimizerCandidate } from '@vexel/core'
import {
  OPTIMIZED_DOC_HEADER,
  optimizeBundleForAttach,
  renderOptimizedDoc,
} from '../../src/features/context-optimizer'

const NOW = 1_700_000_000_000

const FILLER = Array.from(
  { length: 40 },
  (_, i) => 'body line ' + String(i) + ' with ordinary words to spend space honestly here'
)

/** A realistic folder whose plan must budget-skip files at a small budget. */
const FILES = new Map<string, string>([
  ['folder-a/index.ts', 'export const entry = 1\n' + FILLER.join('\n')],
  ['folder-a/theme.ts', 'export const theme = { dark: true }\n' + FILLER.join('\n')],
  [
    'folder-a/tokens.ts',
    'export const tokenBudget = 4096 // the budget guard\n' + FILLER.join('\n'),
  ],
  ['folder-a/cooking.md', '# Soup\n\nSimmer for twenty minutes.\n' + FILLER.join('\n')],
])
const PATHS = [...FILES.keys()]

function candidateFeed(): OptimizerCandidate[] {
  return PATHS.map((relPath) => ({ id: relPath, path: relPath, content: FILES.get(relPath) ?? '' }))
}

async function planBundle(budgetTokens: number): Promise<ContextBundle> {
  const io = {
    read: (relPath: string, cap: number): Promise<string | null> =>
      Promise.resolve(FILES.get(relPath)?.slice(0, cap) ?? null),
  }
  return planContext(
    PATHS,
    {
      selections: [],
      includeGlobs: [],
      excludeGlobs: [],
      budgetTokens,
      maxFileBytes: 1024 * 1024,
      label: 'folder-a',
    },
    io
  )
}

describe('M112 attach seam (the folder-drop pipeline)', () => {
  it('leaves a clean plan untouched (applied: false)', async () => {
    const bundle = await planBundle(100_000)
    expect(bundle.withinBudget).toBe(true)
    expect(bundle.skipped.some((s) => s.reason === 'budget')).toBe(false)
    const plan = optimizeBundleForAttach({
      bundle,
      candidates: candidateFeed(),
      enabled: true,
      query: 'tokens',
      now: NOW,
    })
    expect(plan.applied).toBe(false)
    expect(plan.doc).toBe(bundle.doc)
    expect(plan.result).toBe(null)
    expect(plan.explanation).toEqual([])
  })

  it('leaves the bundle untouched when the kill switch is off', async () => {
    const bundle = await planBundle(260)
    expect(bundle.skipped.some((s) => s.reason === 'budget')).toBe(true)
    const plan = optimizeBundleForAttach({
      bundle,
      candidates: candidateFeed(),
      enabled: false,
      query: 'tokens',
      now: NOW,
    })
    expect(plan.applied).toBe(false)
    expect(plan.doc).toBe(bundle.doc)
  })

  it('recovers budget-skipped files at compressed rungs within the budget', async () => {
    const bundle = await planBundle(260)
    const skippedForBudget = bundle.skipped.filter((s) => s.reason === 'budget')
    expect(skippedForBudget.length).toBeGreaterThan(0)
    const plan = optimizeBundleForAttach({
      bundle,
      candidates: candidateFeed(),
      enabled: true,
      query: 'token budget',
      now: NOW,
    })
    expect(plan.applied).toBe(true)
    expect(plan.afterTokens).toBeLessThanOrEqual(bundle.budgetTokens)
    expect(plan.afterTokens).toBeLessThan(plan.beforeTokens)
    // The optimizer either keeps MORE material than the M43 plan or names
    // the remainder honestly — never a silent loss.
    expect(plan.includedCount).toBeGreaterThanOrEqual(bundle.included.length)
    if (plan.includedCount < PATHS.length) {
      expect(plan.excludedCount).toBe(PATHS.length - plan.includedCount)
    }
    // The query-relevant file outranks the distractors (pack order).
    expect(plan.result?.included[0]?.path).toBe('folder-a/tokens.ts')
  })

  it('embeds the excluded list and the per-change explanation in the document', async () => {
    const bundle = await planBundle(260)
    const plan = optimizeBundleForAttach({
      bundle,
      candidates: candidateFeed(),
      enabled: true,
      query: 'token budget',
      now: NOW,
    })
    expect(plan.doc.startsWith(OPTIMIZED_DOC_HEADER)).toBe(true)
    if ((plan.result?.excluded.length ?? 0) > 0) {
      expect(plan.doc).toContain('## Excluded')
      for (const entry of plan.result?.excluded ?? []) {
        expect(plan.doc).toContain('- ' + entry.path)
      }
    }
    expect(plan.result?.changes.length).toBeGreaterThan(0)
    expect(plan.doc).toContain('## Changes')
    for (const change of plan.result?.changes ?? []) {
      expect(plan.doc).toContain('- ' + change.path)
    }
    // The kept files render as fenced blocks with the compression rung named.
    for (const item of plan.result?.included ?? []) {
      expect(plan.doc).toContain('## ' + item.path + ' — ')
    }
  })

  it('pins user selections (the plan pinning task rides the M43 selected reason)', async () => {
    const io = {
      read: (relPath: string, cap: number): Promise<string | null> =>
        Promise.resolve(FILES.get(relPath)?.slice(0, cap) ?? null),
    }
    const bundle = await planContext(
      ['folder-a/cooking.md', 'folder-a/tokens.ts'],
      {
        selections: ['folder-a/cooking.md'],
        includeGlobs: [],
        excludeGlobs: [],
        budgetTokens: 200,
        maxFileBytes: 1024 * 1024,
        label: 'folder-a',
      },
      io
    )
    const plan = optimizeBundleForAttach({
      bundle,
      candidates: candidateFeed(),
      enabled: true,
      query: 'nothing relevant at all',
      now: NOW,
    })
    expect(plan.applied).toBe(true)
    const pinnedItem = plan.result?.included.find((item) => item.path === 'folder-a/cooking.md')
    expect(pinnedItem).toBeDefined()
    expect(pinnedItem?.pinned).toBe(true)
  })

  it('renderOptimizedDoc is deterministic for caching', async () => {
    const bundle = await planBundle(260)
    const input = {
      bundle,
      candidates: candidateFeed(),
      enabled: true,
      query: 'tokens',
      now: NOW,
    }
    const plan1 = optimizeBundleForAttach(input)
    const plan2 = optimizeBundleForAttach(input)
    expect(plan2.doc).toBe(plan1.doc)
    expect(plan2.result?.cacheKey).toBe(plan1.result?.cacheKey)
    expect(renderOptimizedDoc(plan1.result!)).toBe(plan1.doc)
  })
})
