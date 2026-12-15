/**
 * M146 bench — the automation surface under the plan's shapes.
 *
 *   M146 (milestones/M146.md): "Rate limits and auditing." / "CLI
 *   commands: vexel attach, vexel insert, vexel open, vexel pack."
 *
 * The plan pins no numeric budget for this milestone; the bench pins the
 * shapes honestly: the CLI plan (parse + params validation) is µs-scale,
 * the send guardrail verdict is ns-scale, the per-caller limiter over a
 * 30-deep window is µs-scale, and the service submit→claim→resolve
 * round trip over the in-memory service stays µs-scale without the wire.
 * Run: `pnpm bench` (root) or
 * `node packages/companion/bench/automation.bench.ts`.
 */
import {
  AUTOMATION_API_LIMITS,
  AutomationRateLimiter,
  planAutomationCli,
  resolveAutomationMethod,
} from '@vexel/core'
import { createAutomationService } from '../src/services/automation.ts'

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

let ok = true

// 1. the CLI plan (the whole verb→wire decision, pack's two-step included)
const cliSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  planAutomationCli(['pack', 'reports'])
  planAutomationCli(['insert', '--text', 'review the diff in src/index.ts'])
  planAutomationCli(['open', '--thread', 't-' + String(i)])
  cliSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const cliP95 = p95(cliSamples)
console.log(
  '  CLI plan (3 verbs incl. two-step pack) p95: ' + cliP95.toFixed(4) + ' ms (budget 0.5 ms)'
)
if (cliP95 > 0.5) ok = false

// 2. the send guardrail (the first line of defense)
const guardSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  resolveAutomationMethod('automation.send')
  resolveAutomationMethod('automation.insert')
  guardSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const guardP95 = p95(guardSamples)
console.log('  send guardrail verdicts (2) p95: ' + guardP95.toFixed(4) + ' ms (budget 0.05 ms)')
if (guardP95 > 0.05) ok = false

// 3. the per-caller limiter over the full 30-deep window
const limiter = new AutomationRateLimiter()
const limitSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const caller = 'caller' + String(i)
  const t0 = process.hrtime.bigint()
  for (let n = 0; n < AUTOMATION_API_LIMITS.maxCallsPerMinute; n++) limiter.trySpend(caller, n)
  limiter.trySpend(caller, 999)
  limitSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const limitP95 = p95(limitSamples)
console.log('  rate limit (30 spends + refusal) p95: ' + limitP95.toFixed(4) + ' ms (budget 1 ms)')
if (limitP95 > 1) ok = false

// 4. the service round trip (submit → claim → resolve, in-memory)
const service = createAutomationService({ pendingTimeoutMs: 5_000 })
const roundSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  const pending = service.submit({
    method: 'automation.insert',
    params: { text: 'bench round ' + String(i) },
    actor: 'bench-' + String(i),
    now: i,
  })
  const claimed = service.claim({ now: i })
  if (claimed !== null) {
    service.resolve({ id: claimed.id, outcome: { ok: true, detail: 'done' }, now: i })
  }
  const outcome = await pending
  roundSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
  if (!outcome.ok) ok = false
}
const roundP95 = p95(roundSamples)
console.log(
  '  service round trip (submit→claim→resolve) p95: ' + roundP95.toFixed(4) + ' ms (budget 1 ms)'
)
if (roundP95 > 1) ok = false

if (!ok) {
  console.error('M146 automation bench over budget — investigate before landing.')
  process.exit(1)
}
console.log('M146 automation bench done.')
