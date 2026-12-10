/**
 * M187 example — chaos and fuzz testing for DOM drift and failures,
 * without a browser and without the nightly CI job.
 *
 * Drives the harness seams over the committed fixture corpus exactly the
 * way the session runner does: the seeded DOM mutator (rename/remove
 * anchors, reorder/duplicate/remove nodes, truncate text, inject junk),
 * the fault injectors (event delay/duplication, companion kill/restart
 * over the M186 reconnect controller), and the invariant sweep (no data
 * loss, no crash, graceful degradation) — then replays a violating run
 * from its seed to show the reproducibility the nightly depends on.
 *
 * Run: node examples/chaos-harness.mts
 */
import { parseHTML } from 'linkedom'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { createRng } from '../packages/testkit/src/fuzz/prng.ts'
import { mutateChaosDom } from '../packages/testkit/src/chaos/dom-mutator.ts'
import {
  createChaoticDeliveries,
  createFlakyTransport,
} from '../packages/testkit/src/chaos/faults.ts'
import { CHAOS_INVARIANTS } from '../packages/testkit/src/chaos/invariants.ts'
import { listAiModeFixtures, runChaosSession } from '../packages/testkit/src/chaos/session.ts'
import { createReconnectController } from '../packages/core/src/resilience.ts'

const fixturesDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'packages/testkit/fixtures'
)

// ---------------------------------------------------------------------------
// 1. The seeded DOM mutator — what chaos actually does to a fixture.
const html = fs.readFileSync(path.join(fixturesDir, 'basic-2-turn-ja.html'), 'utf8')
const { document } = parseHTML(html)
const mutation = mutateChaosDom(createRng(187), document.body)
console.log('1. one seeded mutation pass (' + mutation.applied.length + ' ops):')
for (const m of mutation.applied) console.log('   - ' + m.kind + '  ' + m.detail)

// ---------------------------------------------------------------------------
// 2. Event delay/duplication — the hostile-host delivery discipline.
const rng = createRng(41)
const deliveries = createChaoticDeliveries(rng, { duplicates: 1, delayProbability: 0.5 })
let deliveriesSeen = 0
deliveries.deliver('tick', () => void deliveriesSeen++)
deliveries.deliver('tick', () => void deliveriesSeen++)
deliveries.flush()
console.log(
  '\n2. chaotic deliveries: 2 events reached the listener ' +
    deliveriesSeen +
    '× (' +
    deliveries.report().detail +
    ')'
)

// ---------------------------------------------------------------------------
// 3. Companion kill/restart over the M186 reconnect controller.
const transport = createFlakyTransport({ failTimes: 3 })
let resyncs = 0
const pending: Array<() => void> = []
const controller = createReconnectController({
  probe: () => transport.probe(),
  onResync: () => void resyncs++,
  timer: (_ms, cb) => {
    pending.push(cb)
    return () => {
      pending.length = 0
    }
  },
  baseMs: 10,
  factor: 1,
  maxMs: 20,
  jitterRatio: 0,
  maxAttempts: 8,
})
controller.start()
for (let i = 0; i < 32; i++) {
  for (let k = 0; k < 8; k++) await Promise.resolve()
  if (controller.state() === 'recovered' || controller.state() === 'given-up') break
  while (pending.length > 0) pending.shift()!()
}
const endState = controller.state()
controller.stop()
console.log(
  '\n3. kill/restart: ' +
    transport.attempts +
    ' probes → ' +
    endState +
    ' with ' +
    resyncs +
    ' resync'
)

// ---------------------------------------------------------------------------
// 4. The full invariant sweep across a small seeded session.
const fixtures = listAiModeFixtures(fixturesDir)
const summary = await runChaosSession({ seed: 187001, runs: 60, fixturesDir, fixtures })
console.log(
  '\n4. session seed=187001: ' +
    summary.held +
    '/' +
    summary.runs +
    ' held, ' +
    summary.violations.length +
    ' violations, ' +
    summary.crashes.length +
    ' crashes'
)
console.log('   invariants: ' + CHAOS_INVARIANTS.map((i) => i.name).join(', '))
const kinds = Object.keys(summary.byMutation).sort()
console.log('   mutation kinds explored: ' + kinds.join(', '))

// ---------------------------------------------------------------------------
// 5. Reproducibility — the same seed replays the exact same ledger.
const replay = await runChaosSession({ seed: 187001, runs: 60, fixturesDir, fixtures })
const identical = JSON.stringify(summary.ledger) === JSON.stringify(replay.ledger)
console.log('\n5. same seed ⇒ same ledger: ' + identical)
console.log(
  '\nM187 chaos harness walked through — nightly runs the 1,000-run budget (pnpm chaos:nightly).'
)
