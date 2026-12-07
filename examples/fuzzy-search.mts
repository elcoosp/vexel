/**
 * M36 example — the fuzzy search engine with frecency.
 *
 * Walks the engine @vexel/core adds, dependency-free: fzf-style scoring with
 * boundary/camelCase/path-segment weighting and gap penalties, highlight
 * ranges for rendering, the typed-array index with incremental updates, and
 * the exponential-decay frecency ledger that promotes the files you keep
 * coming back to.
 *
 * Run: node examples/fuzzy-search.mts
 */
import {
  FuzzyIndex,
  decayFrecency,
  frecencyBoost,
  recordFrecencyUse,
  scoreFuzzyPath,
  type FrecencyRecords,
} from '../packages/core/src/index.ts'

// 1. Scoring: boundaries, camelCase and the basename weigh more than gaps.
const paths = [
  'loader/README.md',
  'src/config/env.ts',
  'src/config/loader.ts',
  'src/user/config.ts',
  'src/tokens/estimator.ts',
  'src/ui/palette-machine.ts',
]
for (const [query, path] of [
  ['loader', 'src/config/loader.ts'],
  ['loader', 'loader/README.md'],
  ['cfg', 'src/config/env.ts'],
  ['usrcfg', 'src/user/config.ts'],
] as Array<[string, string]>) {
  const m = scoreFuzzyPath(query, path)
  const pretty = m ? m.ranges.map((r) => path.slice(r.start, r.end)).join('·') : 'no match'
  console.log(`1. ${query.padEnd(7)} on ${path.padEnd(24)} score ${m?.score ?? '—'}  [${pretty}]`)
}

// 2. Highlight ranges cover exactly the matched characters, in order.
const hit = scoreFuzzyPath('palmachine', 'src/ui/palette-machine.ts')!
const marked = [...hit.ranges]
  .reverse()
  .reduce(
    (acc, r) => acc.slice(0, r.start) + '[' + acc.slice(r.start, r.end) + ']' + acc.slice(r.end),
    'src/ui/palette-machine.ts'
  )
console.log('2. ranges render as:', marked)

// 3. The typed-array index: incremental updates, ranked hits, stable ties.
const index = new FuzzyIndex()
for (const p of paths) index.add(p)
index.remove('src/config/env.ts')
const top = index.search('config', { limit: 3 })
console.log(
  '3. search("config") after one remove →',
  top.map((h) => `${h.path} (${h.score})`).join(', ')
)

// 4. Frecency: exponential decay by half-life, bounded promotion.
const DAY = 24 * 60 * 60 * 1000
const now = 30 * DAY
let frecency: FrecencyRecords = {}
for (let i = 0; i < 4; i++) {
  frecency = recordFrecencyUse(frecency, 'src/user/config.ts', now - i * DAY)
}
console.log('4. boost after 4 uses:', frecencyBoost(frecency, 'src/user/config.ts', now).toFixed(2))
const boosted = index.search('config', { frecency, now, limit: 3 })
console.log('   frecency re-ranks the ledger path first:', boosted[0]?.path)

// 5. The ledger renormalizes: hits halve per half-life, dead entries prune.
frecency = decayFrecency(frecency, now + 14 * DAY)
console.log(
  '5. after two half-lives hits decay to',
  frecency['src/user/config.ts']?.hits.toFixed(2),
  'and the ledger keeps',
  Object.keys(frecency).length,
  'entries'
)

console.log('M36 fuzzy-search example done.')
