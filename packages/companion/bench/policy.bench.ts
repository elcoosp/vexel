/**
 * M74 bench — the capability policy decision path.
 *
 * M74 (milestones/M74.md) acceptance: "No capability executes without a
 * matching grant" — the enforcement runs on EVERY enforced wire call, so
 * the gate must be far below the smallest service budget (the M2 rpc bar
 * is 0.3 ms p95; the gate rides the same dispatch). This bench measures
 * the pure decision path (grantTargetForMethod + evaluate over a mixed
 * always/session ledger) and the capability.check wire shape (prompt
 * build) — budgets: decision <= 0.05 ms p95, check <= 0.2 ms p95.
 *
 * Run: `pnpm bench` (root) or `node packages/companion/bench/policy.bench.ts`.
 */
import { createPolicyStore } from '../src/policy.ts'
import { grantTargetForMethod, planGrantPrompt, type CapabilityGrant } from '@vexel/core'

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

// A realistic mixed ledger: one persisted always grant per capability plus
// a directory-scoped one (the shape the store serves after a few weeks of
// prompts) — matching walks the whole list, so size matters.
const always: CapabilityGrant[] = [
  {
    id: 'g-a1',
    wsId: 'w-demo',
    cap: 'fs.write',
    scope: { kind: 'directory', dir: 'src' },
    duration: 'always',
    createdAt: '2026-12-12T00:00:00.000Z',
  },
  {
    id: 'g-a2',
    wsId: 'w-demo',
    cap: 'fs.write',
    scope: { kind: 'workspace' },
    duration: 'always',
    createdAt: '2026-12-12T00:00:00.000Z',
  },
  {
    id: 'g-a3',
    wsId: '*',
    cap: 'exec',
    scope: { kind: 'command', pattern: 'format:*' },
    duration: 'always',
    createdAt: '2026-12-12T00:00:00.000Z',
  },
]
const store = createPolicyStore(null)
for (const grant of always) {
  store.grant({ cap: grant.cap, wsId: grant.wsId, scope: grant.scope, duration: 'always' })
}

const ITERATIONS = 20_000

// -- the enforcement decision path (per enforced wire call) -----------------
const decisions: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const target = grantTargetForMethod('fs.write', { ws: 'w-demo', relPath: 'src/app/main.ts' })
  const t0 = performance.now()
  const decision = store.evaluate({
    cap: target!.cap,
    wsId: target!.wsId,
    dir: target!.target,
  })
  const dt = performance.now() - t0
  decisions.push(dt)
  if (!decision.ok) throw new Error('bench ledger should allow the write')
}

// -- the capability.check wire shape (preview path, no consume) -------------
const checks: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const grant = store.list()
  const prompt = planGrantPrompt({
    cap: 'fs.write',
    wsId: 'w-demo',
    wsName: 'demo',
    target: 'docs',
    targetKind: 'directory',
  })
  const dt = performance.now() - t0
  checks.push(dt)
  if (grant.length < 3 || prompt.risk !== 'medium') throw new Error('check shape broken')
}

const decisionP95 = p95(decisions)
const checkP95 = p95(checks)
console.log('policy decision p95  : ' + decisionP95.toFixed(4) + ' ms (budget 0.05)')
console.log('policy check p95     : ' + checkP95.toFixed(4) + ' ms (budget 0.2)')
if (decisionP95 > 0.05) {
  console.error('FAIL: the grant decision path exceeds the 0.05 ms p95 budget')
  process.exit(1)
}
if (checkP95 > 0.2) {
  console.error('FAIL: the capability.check path exceeds the 0.2 ms p95 budget')
  process.exit(1)
}
console.log('OK — the enforcement gate stays far below the dispatch budget')
