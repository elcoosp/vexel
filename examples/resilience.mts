/**
 * M186 example — offline-first resilience and self-healing without a browser.
 *
 * Drives the shared resilience seams the doctor, the health mirror and the
 * background reconnect monitor consume: the degradation matrix (what a user
 * can still do when a dependency fails), the capped exponential backoff,
 * the auto-reconnect controller with its one-shot state resync, and the
 * self-healing store wrapper that recovers a corrupted store from its
 * last-known-good backup — all over in-memory ports, no chrome.*, no fetch.
 *
 * Run: node examples/resilience.mts
 */
import {
  capabilityLevel,
  createBackoffSchedule,
  createReconnectController,
  degradationPlan,
} from '../packages/core/src/resilience.ts'
import {
  defineStore,
  memoryAreaPort,
  memoryLockRunner,
} from '../packages/extension/src/storage/store.ts'
import {
  defineResilientStore,
  RESILIENT_BACKUP_SUFFIX,
} from '../packages/extension/src/storage/resilient-store.ts'

// ---------------------------------------------------------------------------
// 1. The degradation matrix — one source of truth for status surfaces.
// ---------------------------------------------------------------------------

console.log('== degradation matrix ==')
for (const failure of ['bridge-unreachable', 'network-offline', 'storage-corrupt'] as const) {
  console.log(`\n${failure}:`)
  for (const cell of degradationPlan(failure)) {
    console.log(`  ${cell.capability.padEnd(9)} ${cell.level.padEnd(8)} ${cell.behavior}`)
  }
}
console.log('\nrepair under adapter drift:', capabilityLevel('adapter-drift', 'repair'))

// ---------------------------------------------------------------------------
// 2. Backoff + auto-reconnect with one-shot state resync.
// ---------------------------------------------------------------------------

console.log('\n== reconnect controller ==')
const schedule = createBackoffSchedule({ baseMs: 1000, factor: 2, maxMs: 60_000, jitterRatio: 0.1 })
console.log(
  'delays for 6 consecutive failures:',
  [1, 2, 3, 4, 5, 6].map((n) => schedule.nextDelayMs(n))
)

const calls: Array<{ ms: number; cb: () => void }> = []
const timer = (ms: number, cb: () => void) => {
  calls.push({ ms, cb })
  return () => undefined
}

let probeCursor = 0
const probeResults = [false, false, true]
let resyncs = 0

const controller = createReconnectController({
  probe: () => {
    const value = probeResults[Math.min(probeCursor, probeResults.length - 1)]
    probeCursor++
    console.log(`probe ${probeCursor}: ${value ? 'healthy' : 'down'}`)
    return Promise.resolve(value)
  },
  onStateChange: (state, info) => {
    console.log(`  state -> ${state} (attempts: ${info.attempts})`)
  },
  onResync: () => {
    resyncs++
    console.log('  resync: refreshed bridge-derived state (exactly once per recovery)')
  },
  timer,
  maxAttempts: 4,
  steadyMs: 30_000,
  jitterRatio: 0,
  rng: () => 0.5,
})

controller.start()
const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}
await settle()
for (let round = 0; round < 2; round++) {
  const pending = calls.shift()
  if (!pending) break
  pending.cb()
  await settle()
}
console.log('final:', JSON.stringify(controller.snapshot()), '| resyncs:', resyncs)
controller.stop()

// ---------------------------------------------------------------------------
// 3. Self-healing store — corrupted primary recovers from the backup.
// ---------------------------------------------------------------------------

console.log('\n== resilient store ==')
const area = memoryAreaPort()
const inner = defineStore<{ theme: string; recent: string[] }>(
  {
    key: 'vexel:profile',
    version: 1,
    validate: (raw): raw is { theme: string; recent: string[] } =>
      !!raw &&
      typeof raw === 'object' &&
      typeof (raw as Record<string, unknown>).theme === 'string' &&
      Array.isArray((raw as Record<string, unknown>).recent),
    migrations: {},
    fallback: { theme: 'dark', recent: [] },
  },
  { area, locks: memoryLockRunner() }
)
const store = defineResilientStore(inner, { area })

await store.set({ theme: 'dark', recent: ['repair-plan.md'] })
console.log(
  'backup key written:',
  (await area.get('vexel:profile' + RESILIENT_BACKUP_SUFFIX)) !== undefined
)

// Corrupt the primary the way a crashed write or a schema drift would.
await area.set('vexel:profile', { __vexelStore: 1, version: 1, updatedAt: 1, data: { theme: 42 } })
const read = await store.get()
console.log(
  'read after corruption ok:',
  read.ok,
  '| recovered recent:',
  read.ok ? read.value.recent : []
)
console.log('heal verdict:', store.healVerdict())
console.log('\nM186 resilience example done.')
