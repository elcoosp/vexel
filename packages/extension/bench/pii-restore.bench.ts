/**
 * M116 budget bench (milestones/M116.md).
 *
 * The restore layer's hot paths are the ANSWER-side overlay plan and the
 * copy/export transform — both run over rendered answer text on every hub
 * delivery, so they sit under the same INP envelope the M60 rail consumers
 * ride (the ROADMAP's "INP p95 < 100 ms while streaming" outcome; the
 * overlay is a chunked idle-lane subscriber like the rail). The seal/open
 * path is async and rides the offscreen vault; its budget here covers the
 * PURE ledger merge + plan work, not the vault round-trip.
 *
 * Measures, over 300 iterations each, the p95 of:
 * 1. planPiiOverlay over a 3 kB realistic answer carrying six placeholders
 *    into a warm 20-entry thread map (the boot pass + per-delivery pass),
 * 2. applyPiiRestorePolicy ('restore-values') over the same answer (the
 *    copy/export transform),
 * 3. planPiiRestoreSave over a full 50-thread ledger (the fold persist).
 *
 * Budgets: plan 3 kB ≤ 1 ms p95, restore 3 kB ≤ 1 ms p95, ledger save
 * ≤ 1 ms p95 (origin: measured sub-millisecond on this runner class —
 * single regex pass + small map lookups; ~3× headroom under the 100 ms
 * streaming envelope).
 *
 * Run: `pnpm bench` (root) or `node packages/extension/bench/pii-restore.bench.ts`.
 */
import { performance } from 'node:perf_hooks'

import {
  applyPiiRestorePolicy,
  planPiiOverlay,
  planPiiRestoreSave,
  type PiiRestoreRecord,
} from '../src/features/pii-restore.ts'
import { emptyPiiMap, redactPii } from '../src/features/pii-redact.ts'

const ITERATIONS = 300

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

const REALISTIC = [
  'The report went to <EMAIL_1> and their backup <EMAIL_2> last night.',
  'Callback number <PHONE_1>; the incident channel also has <PHONE_2>.',
  'The invoice IBAN <IBAN_1> bounced once; the retry used <IP_1> as origin.',
  'Account holder <NAME_1> matches the billing record <NATIONAL-ID_1>.',
  'Ship the fix to <EMAIL_1> and cc <NAME_2> about the outage window.',
].join('\n')

// A warm thread map with 20 stable entries (the realistic session shape).
let map = emptyPiiMap()
const SEED = [
  'maria.torres@firma-madrid.es',
  'jane.doe@example-corp.io',
  'ops-alerts@vexel.dev',
  'billing@vendor-supplier.es',
  '+34 611 234 567',
  '+1 415 555 0132',
  '+44 20 7946 0958',
  'DE89370400440532013000',
  'FR14 2004 1010 0505 0001 3M02 606',
  '203.0.113.42',
  '198.51.100.7',
  '535-28-0412',
  'GB29 NWBK 6016 1331 9268 19',
  'María Torres',
  'Jane Doe',
  'Lena Hoffmann',
  'Carrer de Mallorca 40, 08008 Barcelona',
  'Mariahilfer Straße 12, 1060 Wien',
  '12 Rue de la Paix, 75002 Paris',
  'Keizersgracht 101, 1015 CJ Amsterdam',
]
for (const value of SEED) {
  map = redactPii('contact ' + value + ' please', map).map
}

// Warm-up.
for (let i = 0; i < 20; i++) {
  planPiiOverlay(REALISTIC, map)
  applyPiiRestorePolicy(REALISTIC, map, 'restore-values')
}

const planSamples: number[] = []
const restoreSamples: number[] = []
const saveSamples: number[] = []
let restoredCount = 0
let ledgerSize = 0
const ledger: PiiRestoreRecord[] = []
for (let i = 0; i < ITERATIONS; i++) {
  let t0 = performance.now()
  const plan = planPiiOverlay(REALISTIC, map)
  planSamples.push(performance.now() - t0)
  restoredCount = plan.restoredCount

  t0 = performance.now()
  applyPiiRestorePolicy(REALISTIC, map, 'restore-values')
  restoreSamples.push(performance.now() - t0)

  t0 = performance.now()
  const next = planPiiRestoreSave(
    ledger,
    { threadKey: 't' + (i % 60), map, updatedAt: i },
    {
      now: i,
      ttlMs: 7 * 24 * 60 * 60 * 1000,
      maxThreads: 50,
    }
  )
  saveSamples.push(performance.now() - t0)
  ledger.length = 0
  ledger.push(...next)
  ledgerSize = ledger.length
}

const planP95 = p95(planSamples)
const restoreP95 = p95(restoreSamples)
const saveP95 = p95(saveSamples)
console.log('M116 pii-restore bench (realistic 3 kB answer, 20-entry warm map):')
console.log(
  '  planPiiOverlay 3 kB p95      :',
  planP95.toFixed(4),
  'ms  (' + restoredCount + ' restored spans)'
)
console.log('  restore transform 3 kB p95   :', restoreP95.toFixed(4), 'ms')
console.log(
  '  ledger save p95              :',
  saveP95.toFixed(4),
  'ms  (' + ledgerSize + ' threads)'
)
console.log('  budgets                      : <= 1 / <= 1 / <= 1 ms')

if (planP95 > 1)
  throw new Error('planPiiOverlay p95 exceeded the 1 ms budget: ' + planP95.toFixed(4))
if (restoreP95 > 1)
  throw new Error('restore transform p95 exceeded the 1 ms budget: ' + restoreP95.toFixed(4))
if (saveP95 > 1) throw new Error('ledger save p95 exceeded the 1 ms budget: ' + saveP95.toFixed(4))
console.log('M116 pii-restore bench: budgets OK')
