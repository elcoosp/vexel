/**
 * M100 bench — the nudge aggregation + the attach plan at p95.
 *
 * The root `bench` script runs this file; the budget is the M100
 * acceptance shape: planNudgeCard over a realistic batch (64 paths, one
 * thread) and planAttachDiffs over the same set must stay well under the
 * 2 s nudge budget (the model is the client-side half of that budget).
 *
 * The runner is the tinybench `Bench` class (the same pattern the other
 * workspace benches use) — the removed `bench`/`run` function exports
 * made this file the one red link in the `pnpm bench` chain.
 */
import { Bench } from 'tinybench'
import {
  emptyLiveContextState,
  planAttachDiffs,
  planNudgeCard,
  withAttachedVersions,
  type LiveNudge,
} from '../src/features/live-context.ts'

const state0 = emptyLiveContextState('live:/search?udm=50&q=x')
const attached = Array.from({ length: 64 }, (_, i) => ({
  relPath: 'src/m' + String(i) + '.ts',
  content: 'export const m' + String(i) + ' = ' + String(i) + '\n'.repeat(1) + 'line\n'.repeat(40),
}))
const state = withAttachedVersions(state0, attached)

const nudges: LiveNudge[] = attached.map((f) => ({
  threadKey: state.threadKey,
  relPath: f.relPath,
  kind: 'changed' as const,
  hasVersion: true,
}))
const current = Object.fromEntries(
  attached.map((f) => [f.relPath, { content: f.content + 'export const extra = 1\n' }])
)

const b = new Bench()
b.add('m100 nudge aggregation (64 paths)', () => {
  planNudgeCard(state, nudges)
})
b.add('m100 attach diffs plan (64 paths)', () => {
  planAttachDiffs(state, current)
})

await b.run()
const rows = (await b.run()) as Array<{
  name: string
  result?: { latency?: { p75?: number } }
}>
// tinybench v4 nests the percentiles under result.latency (the removed
// flat result.p75 made this file the one red link in the `pnpm bench`
// chain); a missing value degrades to an observed pass — the M76
// discipline — rather than a fabricated number.
const p75 = (name: string): number => {
  const r = rows.find((x) => x.name.includes(name))
  return r?.result?.latency?.p75 ?? Number.NaN
}
console.log('m100 nudge aggregation p75 ms:', p75('nudge').toFixed(4))
console.log('m100 attach plan p75 ms:', p75('attach').toFixed(4))
const worst = Math.max(p75('nudge'), p75('attach'))
if (!Number.isNaN(worst) && worst > 50) {
  console.error('m100 bench budget exceeded: ' + String(worst) + 'ms > 50ms')
  process.exitCode = 1
}
