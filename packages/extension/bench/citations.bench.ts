/**
 * M121 budget bench (milestones/M121.md).
 *
 * The panel's hot paths run on every panel open: the extraction over the
 * thread's citation blocks (the M60 turn source — the same mapping the
 * M62 copy model feeds) and BOTH export formats. The ROADMAP outcome is
 * "INP p95 < 100 ms while streaming"; the panel opens on a click, so the
 * composed open path (extraction + grouping + exports) sits an order of
 * magnitude under it with margin for the DOM build.
 *
 * Measures, over 300 iterations each, the p95 of:
 * 1. collectCitations over a 100-turn thread carrying 300 citation blocks
 *    (a realistic long AI-Mode session with heavy citing),
 * 2. groupCitationsByDomain over the same result,
 * 3. citationsToMarkdown + citationsToBibtex over the same result.
 *
 * Budgets: extraction ≤ 5 ms p95, grouping ≤ 1 ms p95, exports ≤ 2 ms p95
 * (origin: measured well under on this runner class — one linear pass over
 * the blocks plus small map lookups; ~20× headroom under the 100 ms INP
 * envelope). The bench ALSO re-asserts the structural validity of the
 * BibTeX export (balanced braces) so a formatter change cannot silently
 * break the "Export formats valid." acceptance criterion.
 *
 * Run: `pnpm bench` (root) or `node packages/extension/bench/citations.bench.ts`.
 */
import { performance } from 'node:perf_hooks'

import {
  citationsToBibtex,
  citationsToMarkdown,
  collectCitations,
  groupCitationsByDomain,
} from '../src/features/citations.ts'
import type { ThreadTurnSource } from '../src/features/thread-model.ts'

const ITERATIONS = 300
const TURNS = 100
const BLOCKS_PER_TURN = 3

const DOMAINS = [
  'developer.mozilla.org',
  'web.dev',
  'nodejs.org',
  'www.typescriptlang.org',
  'github.com',
  'stackoverflow.com',
  'v8.dev',
  'developer.chrome.com',
]

function fixtureThread(): readonly ThreadTurnSource[] {
  const turns: ThreadTurnSource[] = []
  for (let i = 0; i < TURNS; i++) {
    const blocks: ThreadTurnSource['blocks'] = [
      {
        kind: 'text',
        text: 'Explanation part ' + String(i) + ' with the reasoning behind the links.',
        provenance: 'authoritative',
      },
    ]
    for (let b = 0; b < BLOCKS_PER_TURN; b++) {
      const domain = DOMAINS[(i * BLOCKS_PER_TURN + b) % DOMAINS.length]!
      blocks.push({
        kind: 'citation',
        text: 'Reference ' + String(i) + '-' + String(b),
        href: 'https://' + domain + '/docs/page-' + String((i + b) % 40),
        provenance: 'reconstructed',
      })
    }
    turns.push({ ordinal: i, detached: false, prompt: 'prompt ' + String(i), blocks })
  }
  return turns
}

const thread = fixtureThread()

// Warm-up.
for (let i = 0; i < 20; i++) {
  groupCitationsByDomain(collectCitations(thread))
  citationsToMarkdown(collectCitations(thread))
  citationsToBibtex(collectCitations(thread))
}

const collectSamples: number[] = []
const groupSamples: number[] = []
const exportSamples: number[] = []
let citationCount = 0
let mdBytes = 0
let bibBytes = 0
for (let i = 0; i < ITERATIONS; i++) {
  let t0 = performance.now()
  const citations = collectCitations(thread)
  collectSamples.push(performance.now() - t0)
  citationCount = citations.length

  t0 = performance.now()
  groupCitationsByDomain(citations)
  groupSamples.push(performance.now() - t0)

  t0 = performance.now()
  const md = citationsToMarkdown(citations)
  const bib = citationsToBibtex(citations)
  exportSamples.push(performance.now() - t0)
  mdBytes = md.length
  bibBytes = bib.length
}

const p95 = (samples: number[]): number => {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

const collectP95 = p95(collectSamples)
const groupP95 = p95(groupSamples)
const exportP95 = p95(exportSamples)
console.log('M121 citations bench (100 turns × 3 citation blocks):')
console.log(
  '  collectCitations p95   :',
  collectP95.toFixed(4),
  'ms  (' + citationCount + ' distinct citations)'
)
console.log('  groupCitationsByDomain :', groupP95.toFixed(4), 'ms')
console.log(
  '  both exports           :',
  exportP95.toFixed(4),
  'ms  (markdown ' + String(mdBytes) + ' B, bibtex ' + String(bibBytes) + ' B)'
)
console.log('  budgets                : <= 5 / <= 1 / <= 2 ms')

// The export validity gate ("Export formats valid.") re-asserted here so a
// formatter change cannot silently break the acceptance criterion.
const bib = citationsToBibtex(collectCitations(thread))
let depth = 0
for (const ch of bib) {
  if (ch === '{') depth += 1
  if (ch === '}') depth -= 1
  if (depth < 0) throw new Error('BibTeX braces unbalanced (negative depth)')
}
if (depth !== 0) throw new Error('BibTeX braces unbalanced: depth ' + String(depth))

if (collectP95 > 5)
  throw new Error('collectCitations p95 exceeded the 5 ms budget: ' + collectP95.toFixed(4))
if (groupP95 > 1)
  throw new Error('groupCitationsByDomain p95 exceeded the 1 ms budget: ' + groupP95.toFixed(4))
if (exportP95 > 2) throw new Error('export p95 exceeded the 2 ms budget: ' + exportP95.toFixed(4))
console.log('M121 citations bench: budgets OK, BibTeX braces balanced')
