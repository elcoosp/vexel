/**
 * M5 (milestones/M5.md) bench — the logging budgets:
 *   "Logging overhead < 5 µs per disabled call; ring buffer <= 1 MB."
 *
 * The disabled call is on the streaming hot path (a logger.debug next to
 * repair scans), so its p95 must stay far under 5 µs with a thunk payload
 * (which must NOT even be evaluated). The enabled path appends a redacted
 * entry to the 2,000-entry ring; the ring's serialized size stays bounded
 * well under the 1 MB budget.
 */
import { performance } from 'node:perf_hooks'
import { createLogger, ringBudgetBytes, type LogEntry } from '../src/logging/logger.ts'

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))
  return sorted[idx]
}

// 1. Disabled-call overhead (warn gate; debug calls with thunk payloads).
let sinkCalls = 0
const disabledLogger = createLogger({
  getLevel: () => 'warn',
  sink: () => {
    sinkCalls++
  },
  now: () => 0,
})
const thunkPayload = () => ({ note: 'built only when the gate is open' })
for (let i = 0; i < 3000; i++) {
  disabledLogger.debug('repair', 'scan tick ' + i, thunkPayload)
}
const disabledTimings: number[] = []
for (let i = 0; i < 10000; i++) {
  const t0 = performance.now()
  disabledLogger.debug('repair', 'scan tick', thunkPayload)
  disabledTimings.push(performance.now() - t0)
}
disabledTimings.sort((a, b) => a - b)
const dP95 = percentile(disabledTimings, 95)

// 2. Enabled append: redaction + ring push at 2,000 entries.
const entries: LogEntry[] = []
const enabledLogger = createLogger({
  getLevel: () => 'debug',
  maxEntries: 2000,
  sink: () => sinkCalls++,
  now: () => 1,
  onAppend: (entry) => entries.push(entry),
})
for (let i = 0; i < 2000; i++) {
  enabledLogger.warn('repair', 'formatter chain exhausted', { engines: 3, paths: ['/home/x'] })
}
const enabledTimings: number[] = []
for (let i = 0; i < 5000; i++) {
  const t0 = performance.now()
  enabledLogger.warn('repair', 'formatter chain exhausted', { engines: 3 })
  enabledTimings.push(performance.now() - t0)
}
enabledTimings.sort((a, b) => a - b)
const eP95 = percentile(enabledTimings, 95)

const ringBytes = ringBudgetBytes(enabledLogger.dump())
console.log('M5 logging bench:')
console.log('  disabled call p95:', (dP95 * 1000).toFixed(2), 'µs (budget < 5 µs)')
console.log('  enabled append+redact p95:', eP95.toFixed(4), 'ms')
console.log(
  '  ring size:',
  enabledLogger.size(),
  'entries ·',
  (ringBytes / 1024).toFixed(1),
  'KiB serialized (budget <= 1 MB)'
)
const ok = dP95 <= 0.005 && enabledLogger.size() <= 2000 && ringBytes <= 1024 * 1024
console.log(ok ? 'BUDGET OK' : 'BUDGET FAIL')
process.exit(ok ? 0 : 1)
