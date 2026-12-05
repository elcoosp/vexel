/**
 * M2 budget bench (milestones/M2.md): "Validation + dispatch <= 0.3 ms p95
 * on the validation path."
 *
 * Measures, over 5000 iterations, the p95 of:
 * 1. request schema validation alone,
 * 2. a full rpc() round-trip over an in-memory transport (client validation +
 *    wire message + response validation).
 *
 * Run: `pnpm bench` (root) or `node packages/protocol/bench/validate.bench.ts`.
 */
import { CATALOG } from '../src/catalog.ts'
import { rpc } from '../src/client.ts'

const ITERATIONS = 5000
const entries = Array.from({ length: 40 }, (_, i) => ({
  name: 'file' + i + '.ts',
  relPath: 'src/pkg/file' + i + '.ts',
  isDir: false,
}))

const runtime = {
  id: 'bench-extension',
  sendMessage: (msg: unknown, cb: (res?: unknown) => void) => {
    void msg
    cb({ ok: true, data: { rootLabel: 'workspace', dir: 'src', entries } })
  },
}
;(globalThis as { chrome?: unknown }).chrome = { runtime }

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

const payload = { dir: 'src/pkg', query: 'file' }

// Warm-up.
for (let i = 0; i < 200; i++) {
  CATALOG['fs.browse'].request.validate(payload)
  await rpc('fs.browse', payload, { timeoutMs: 50, retries: 0 })
}

const validationSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  CATALOG['fs.browse'].request.validate(payload)
  validationSamples.push(performance.now() - t0)
}

const roundTripSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const res = await rpc('fs.browse', payload, { timeoutMs: 50, retries: 0 })
  roundTripSamples.push(performance.now() - t0)
  if (!res.ok) throw new Error('bench round-trip unexpectedly failed: ' + JSON.stringify(res))
}

const p95Validation = p95(validationSamples)
const p95RoundTrip = p95(roundTripSamples)
console.log('protocol validation bench (fs.browse, 40 entries):')
console.log('  request schema validation p95 :', p95Validation.toFixed(4), 'ms')
console.log('  rpc round-trip p95           :', p95RoundTrip.toFixed(4), 'ms')
console.log('  M2 budget: validation + dispatch <= 0.3 ms p95')
if (p95RoundTrip > 0.3) {
  console.error('  BUDGET VIOLATED')
  process.exitCode = 1
} else {
  console.log('  BUDGET OK')
}
