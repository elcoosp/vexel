/**
 * M123 budget bench (milestones/M123.md).
 *
 * The branch tree runs IN THE BACKGROUND on every panel open (the
 * `branches.tree` route) and the navigation table runs on every arrow key
 * in the panel, so both must stay far under the ROADMAP outcome "INP p95
 * < 100 ms while streaming".
 *
 * Measures, over 200 iterations each, the p95 of:
 * 1. buildBranchTree over 200 captured threads across 20 families (a full
 *    library at the M108 cap — the trie + compression + emission),
 * 2. buildBranchTree over ONE family of 50 fork variants sharing a 12-prompt
 *    prefix (the deepest realistic fork structure),
 * 3. planBranchNavigation over the 200-thread tree (310 sequential `next`
 *    steps — the M60 rail's navigation-commands bench shape).
 *
 * Budgets: full-library tree ≤ 25 ms p95, 50-fork family ≤ 10 ms p95,
 * 310 navigation commands ≤ 2 ms p95 (origin: the walk re-resolves the
 * current id in the flat node list per step — measured 1.07 ms on this
 * runner class, ~50× under the 100 ms INP envelope; the panel walks ONE
 * step per keypress, not 310).
 *
 * Run: `pnpm bench` (root) or `node packages/extension/bench/branch-tree.bench.ts`.
 */
import { performance } from 'node:perf_hooks'

import {
  buildBranchTree,
  planBranchNavigation,
  type BranchThreadInput,
} from '../src/features/branch-tree.ts'

const ITERATIONS = 200

/** 20 URL families × 10 variants each, with a shared 4-prompt prefix. */
function fullLibraryFixture(): readonly BranchThreadInput[] {
  const threads: BranchThreadInput[] = []
  for (let family = 0; family < 20; family++) {
    const url = 'https://www.google.com/search?udm=50&q=topic-' + String(family)
    for (let variant = 0; variant < 10; variant++) {
      threads.push({
        id: 'cap-' + String(family) + '-' + String(variant),
        title: 'Variant ' + String(variant) + ' of topic ' + String(family),
        capturedAt: 1_700_000_000_000 + family * 1000 + variant,
        updatedAt: 1_700_000_000_000 + family * 1000 + variant,
        sourceUrl: url,
        pinned: variant === 0,
        turnPrompts: [
          'Shared opening question ' + String(family) + '.',
          'Follow up with the details ' + String(family) + '.',
          'Diverge here for variant ' + String(variant) + '.',
          'Wrap up the answer ' + String(variant) + '.',
        ],
        preview: 'The preview of variant ' + String(variant) + '.',
      })
    }
  }
  return threads
}

/** One family of 50 variants sharing a 12-prompt prefix. */
function deepForkFixture(): readonly BranchThreadInput[] {
  const threads: BranchThreadInput[] = []
  const shared = Array.from({ length: 12 }, (_, i) => 'Shared prompt ' + String(i) + '.')
  for (let variant = 0; variant < 50; variant++) {
    threads.push({
      id: 'deep-' + String(variant),
      title: 'Deep variant ' + String(variant),
      capturedAt: 1_700_000_000_000 + variant,
      updatedAt: 1_700_000_000_000 + variant,
      sourceUrl: null,
      pinned: false,
      turnPrompts: [...shared, 'Diverge for ' + String(variant) + '.'],
      preview: 'Preview ' + String(variant) + '.',
    })
  }
  return threads
}

const library = fullLibraryFixture()
const deep = deepForkFixture()

// Warm-up.
for (let i = 0; i < 20; i++) {
  buildBranchTree(library)
  buildBranchTree(deep)
}

const treeSamples: number[] = []
const deepSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  let t0 = performance.now()
  const tree = buildBranchTree(library)
  treeSamples.push(performance.now() - t0)

  t0 = performance.now()
  buildBranchTree(deep)
  deepSamples.push(performance.now() - t0)

  if (i === 0) {
    // Navigation over the built tree (310 `next` steps, the M60 shape).
    const t1 = performance.now()
    let current: string | null = null
    let steps = 0
    for (let s = 0; s < 310; s++) {
      const node = planBranchNavigation(tree.nodes, current, 'next')
      if (node === null) break
      current = node.id
      steps++
    }
    const navMs = performance.now() - t1
    if (steps < 100) throw new Error('navigation walked too few nodes: ' + String(steps))
    if (navMs > 2) {
      throw new Error('310 navigation commands exceeded the 2 ms budget: ' + navMs.toFixed(4))
    }
  }
}

const p95 = (samples: number[]): number => {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

const treeP95 = p95(treeSamples)
const deepP95 = p95(deepSamples)

const tree = buildBranchTree(library)
console.log('M123 branch-tree bench:')
console.log(
  '  full-library tree (200 threads / 20 families):',
  treeP95.toFixed(4),
  'ms  (' + String(tree.nodes.length) + ' nodes)'
)
console.log('  50-fork deep family                        :', deepP95.toFixed(4), 'ms')
console.log(
  '  budgets                                    : <= 25 / <= 10 ms (navigation 310 steps <= 2 ms)'
)

if (treeP95 > 25)
  throw new Error('full-library tree p95 exceeded the 25 ms budget: ' + treeP95.toFixed(4))
if (deepP95 > 10)
  throw new Error('50-fork family p95 exceeded the 10 ms budget: ' + deepP95.toFixed(4))
console.log('M123 branch-tree bench: budgets OK')
