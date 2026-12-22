/**
 * RFC-0002 budget bench — the composition seam.
 *
 * The manifest parser rides every plan request (the signed document
 * arrives on the wire), the verifier gates every plan, and the run
 * machine + undo planner advance on every drive call — each is pinned as
 * a budget (fail-closed: a breach exits 1, the repo's budgets-are-features
 * rule). The HMAC legs ride WebCrypto and are budgeted against the same
 * envelope cost the M141 registry verifier carries.
 *
 * Run: `pnpm bench` (root) or `node packages/core/bench/mcp-composition.bench.ts`.
 */
import { performance } from 'node:perf_hooks'

import {
  confirmGate,
  createCompositionRun,
  nextCompositionAction,
  parseCompositionDocument,
  planCompositionUndo,
  recordStepResult,
  signCompositionManifest,
  verifyCompositionManifest,
  type CompositionManifest,
  type RegistryKeyLike,
} from '../src/mcp-composition.ts'

const ITERATIONS = 300

function percentile(samples: number[], p: number): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor((p * sorted.length) / 100))] ?? 0
}

function measure(
  label: string,
  budgetMs: number,
  run: () => void | Promise<void>
): { ok: boolean; p95: number } {
  const samples: number[] = []
  for (let i = 0; i < ITERATIONS; i++) {
    const started = performance.now()
    const out = run()
    if (out instanceof Promise) throw new Error('use measureAsync for async legs')
    samples.push(performance.now() - started)
  }
  const p95 = percentile(samples, 95)
  const ok = p95 <= budgetMs
  console.log(
    label.padEnd(56) +
      ' p95 ' +
      p95.toFixed(4).padStart(8) +
      ' ms  (budget ≤ ' +
      budgetMs +
      ' ms)' +
      (ok ? '' : '  BREACH')
  )
  return { ok, p95 }
}

async function measureAsync(
  label: string,
  budgetMs: number,
  run: () => Promise<void>
): Promise<{ ok: boolean; p95: number }> {
  const samples: number[] = []
  for (let i = 0; i < ITERATIONS; i++) {
    const started = performance.now()
    await run()
    samples.push(performance.now() - started)
  }
  const p95 = percentile(samples, 95)
  const ok = p95 <= budgetMs
  console.log(
    label.padEnd(56) +
      ' p95 ' +
      p95.toFixed(4).padStart(8) +
      ' ms  (budget ≤ ' +
      budgetMs +
      ' ms)' +
      (ok ? '' : '  BREACH')
  )
  return { ok, p95 }
}

// --- fixtures ---------------------------------------------------------------

const EIGHT_STEPS: CompositionManifest = {
  schema: 'vexel.composition/v1',
  id: 'bench-run',
  steps: Array.from({ length: 8 }, (_, i) => ({
    id: 'step-' + String(i),
    server: 'srv' + String(i % 3),
    tool: i % 4 === 3 ? 'write' : 'read',
    mutating: i % 4 === 3,
    args: { q: 'x'.repeat(64) },
    undo: i % 4 === 3 ? { tool: 'revert', args: { q: 'x'.repeat(64) } } : null,
  })),
}

const KEY: RegistryKeyLike = {
  keyId: 'bench-key',
  material: new TextEncoder().encode('vexel-composition-bench-material'),
}

const SIGNED = await signCompositionManifest(JSON.stringify(EIGHT_STEPS), KEY.keyId, KEY.material)

// --- legs -------------------------------------------------------------------

let ok = true

ok &&= measure('parseCompositionDocument (8 steps, signed)', 2, () => {
  const parsed = parseCompositionDocument(SIGNED)
  if (!parsed.ok) throw new Error('parse failed')
}).ok

ok &&= measure('run machine drive (8 steps, gates included)', 1, () => {
  const run = createCompositionRun(EIGHT_STEPS)
  // Gate + call take two machine passes per mutating step; 64 wire-pass
  // ceiling (the drive-along bound, mirrored from the CLI loop).
  for (let i = 0; i < 64 && run.cursor < 8; i++) {
    const decision = nextCompositionAction(run, () => true)
    if (decision.action === 'gate') confirmGate(run, 'confirm')
    if (decision.action === 'call') recordStepResult(run, true, 'bench')
    if (decision.action === 'done') break
  }
  if (run.cursor !== 8) throw new Error('drive failed')
}).ok

ok &&= measure('planCompositionUndo (8 executed mutating steps)', 1, () => {
  const run = createCompositionRun({
    ...EIGHT_STEPS,
    steps: EIGHT_STEPS.steps.filter((s) => s.mutating),
  })
  for (const step of run.manifest.steps) {
    run.executed.push({ step, text: 'bench' })
  }
  const undo = planCompositionUndo(run)
  if (undo.length !== 2) throw new Error('undo plan failed')
}).ok

ok &&= (
  await measureAsync('verifyCompositionManifest (M141 envelope)', 15, async () => {
    const verdict = await verifyCompositionManifest(SIGNED, [KEY])
    if (!verdict.ok) throw new Error('verify failed')
  })
).ok

console.log(
  ok ? '\n  mcp-composition bench: ok' : '\n  mcp-composition bench: FAIL (a budget breached)'
)
if (!ok) process.exit(1)
