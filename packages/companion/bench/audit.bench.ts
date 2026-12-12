/**
 * M75 bench — the audit chain and the viewer query path.
 *
 * M75 (milestones/M75.md) acceptance: "Tampering is detected by
 * verify-chain" (the verify cost is the recurring security check) and
 * "Viewer filters 100k entries smoothly." Budgets: verify over a real
 * 5,000-entry chain <= 500 ms p95 (SHA-256 over canonical JSON), and a
 * tail query (filter + newest-first window) over a 100,000-entry store
 * <= 50 ms p95 — the viewer copies only the requested window; the filter
 * scan is the cost that must stay flat.
 *
 * Run: `pnpm bench` (root) or `node packages/companion/bench/audit.bench.ts`.
 */
import fs from 'node:fs'
import { createAuditStore } from '../src/audit.ts'

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

// -- verify-chain over a REAL persisted chain (the tamper check) -----------
const chainDir = '.bench-audit-chain-' + process.pid
const chainStore = createAuditStore({ file: chainDir + '/audit.jsonl' })
const CHAIN_SIZE = 5_000
for (let i = 0; i < CHAIN_SIZE; i++) {
  await chainStore.append({
    actor: 'extension',
    capability: 'fs.read',
    action: 'fs.read',
    target: 'src/module-' + (i % 500) + '/file-' + i + '.ts',
    outcome: 'ok',
    durationMs: i % 7,
  })
}
const chainVerify = await chainStore.verifyChain()
if (!chainVerify.ok) throw new Error('bench chain should verify')

const verifyRuns: number[] = []
for (let round = 0; round < 5; round++) {
  const t0 = performance.now()
  const verdict = await chainStore.verifyChain()
  verifyRuns.push(performance.now() - t0)
  if (!verdict.ok) throw new Error('chain broke during bench')
}

// -- the viewer query path over a 100k-entry store -------------------------
// The memory store holds the M75 viewer bar (100k); tail answers from the
// in-memory index — the bench measures exactly what the options viewer
// pays per filter interaction (the query rides the same wire shape).
const VIEW_SIZE = 100_000
const viewerStore = createAuditStore({ file: null, maxMemEntries: VIEW_SIZE })
for (let i = 0; i < VIEW_SIZE; i++) {
  await viewerStore.append({
    actor: i % 3 === 0 ? 'cli' : 'extension',
    capability: i % 2 === 0 ? 'fs.write' : 'fs.read',
    action: i % 2 === 0 ? 'fs.write' : 'fs.read',
    target: 'src/module-' + (i % 500) + '/file-' + i + '.ts',
    outcome: i % 9 === 0 ? 'denied' : 'ok',
    durationMs: i % 5,
  })
}
const queries: Array<Record<string, unknown>> = [
  { limit: 200 },
  { limit: 200, capability: 'fs.write' },
  { limit: 200, outcome: 'denied' },
  { limit: 200, q: 'module-42' },
  { limit: 200, capability: 'fs.read', outcome: 'ok', q: 'file-9' },
]
const queryRuns: number[] = []
for (let round = 0; round < 12; round++) {
  for (const query of queries) {
    const t0 = performance.now()
    const page = await viewerStore.tail(query)
    const dt = performance.now() - t0
    queryRuns.push(dt)
    if (page.entries.length > 200) throw new Error('tail leaked rows past the limit')
    if (page.total > VIEW_SIZE) throw new Error('tail total corrupted')
  }
}

const verifyP95 = p95(verifyRuns)
const queryP95 = p95(queryRuns)
console.log(
  'audit verify p95    : ' +
    verifyP95.toFixed(1) +
    ' ms over ' +
    CHAIN_SIZE +
    ' entries (budget 500)'
)
console.log(
  'viewer tail p95     : ' + queryP95.toFixed(2) + ' ms over ' + VIEW_SIZE + ' entries (budget 50)'
)
fs.rmSync(chainDir, { recursive: true, force: true })
if (verifyP95 > 500) {
  console.error('FAIL: verify-chain exceeds the 500 ms budget')
  process.exit(1)
}
if (queryP95 > 50) {
  console.error('FAIL: the viewer tail exceeds the 50 ms p95 budget over 100k entries')
  process.exit(1)
}
console.log('OK — the chain verifies and the viewer filters 100k entries within budget')
