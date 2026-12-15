/**
 * M163 bench — the editor-bridge planning path under the plan's shapes.
 *
 *   M163 (milestones/M163.md): "Extension with commands for attach
 *   selection/file/diagnostics/diff." / "Apply-from-browser through the
 *   companion with confirmation in editor."
 *
 * The plan pins no numeric budget for this milestone; the bench pins the
 * shapes honestly: the fail-closed param parse, the payload composition
 * (fence + token estimate) and the apply round-trip planning (request +
 * fingerprint + confirm) are µs-scale — everything below any
 * editor-interaction budget. Run: `pnpm bench` (root) or
 * `node packages/core/bench/editor-bridge.bench.ts`.
 */
import {
  EDITOR_BRIDGE_LIMITS,
  composeIdeAttachPayload,
  confirmIdeApply,
  parseIdeCommandParams,
  planIdeApplyRequest,
  planIdeAttach,
  planWorkspaceSync,
} from '@vexel/core'

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

let ok = true
function check(label: string, value: number, budget: number): void {
  if (value > budget) ok = false
  console.log(
    '  ' +
      label +
      ' p95: ' +
      value.toFixed(4) +
      ' ms (budget ' +
      budget +
      ' ms)' +
      (value > budget ? ' — FAIL' : '')
  )
}

const SELECTION = {
  path: 'src/engine/scheduler.ts',
  start: { line: 40, character: 0 },
  end: { line: 88, character: 12 },
  text: Array.from(
    { length: 49 },
    (_, i) => 'const slot' + String(i) + ' = schedule(step' + String(i) + ')'
  ).join('\n'),
}
const DIAGNOSTICS = {
  diagnostics: Array.from({ length: 25 }, (_, i) => ({
    severity: i % 3 === 0 ? 'error' : 'warning',
    path: 'src/mod' + String(i % 5) + '.ts',
    line: i * 3,
    message: "Property 'value" + String(i) + "' does not exist on type 'Session'.",
    source: 'ts',
  })),
}
const APPLY_INPUT = {
  workspaceRoot: '/work/bench',
  workspaceTrusted: true,
  files: Array.from({ length: 16 }, (_, i) => ({
    path: 'src/file' + String(i) + '.ts',
    base: 'line one\nline two\n',
    head: 'line one changed\nline two\nline three\n',
  })),
}
const NOW = 1_700_000_000_000

const parseSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const verdict = parseIdeCommandParams('attach-selection', SELECTION)
  if (!verdict.ok) throw new Error('fixture must parse')
  parseSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('attach-selection param parse (fail-closed)', p95(parseSamples), 0.2)

const composeSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const composed = composeIdeAttachPayload('attach-selection', SELECTION)
  if (!composed.ok) throw new Error('fixture must compose')
  composeSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('selection payload compose (fence + token estimate)', p95(composeSamples), 0.5)

const diagSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const composed = composeIdeAttachPayload('attach-diagnostics', DIAGNOSTICS)
  if (!composed.ok) throw new Error('fixture must compose')
  diagSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('25-diagnostic payload compose', p95(diagSamples), 0.5)

const planSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const planned = planIdeAttach('attach-diagnostics', DIAGNOSTICS)
  if (!planned.ok) throw new Error('fixture must plan')
  planSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('attach wire plan (thin client onto automation.insert)', p95(planSamples), 0.5)

let requestId = ''
let fingerprint = ''
const applyPlanSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const planned = planIdeApplyRequest(APPLY_INPUT, NOW)
  if (!planned.ok) throw new Error('fixture must plan')
  requestId = planned.request.id
  fingerprint = planned.request.fingerprint
  applyPlanSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('16-file apply request plan (fingerprint + TTL)', p95(applyPlanSamples), 0.5)

const confirmSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const confirmed = confirmIdeApply({
    request: {
      id: requestId,
      workspace: '/work/bench',
      files: [],
      fingerprint,
      createdAt: NOW,
      expiresAt: NOW + EDITOR_BRIDGE_LIMITS.applyAckTtlMs,
    },
    ackId: requestId,
    ackFingerprint: fingerprint,
    autoApply: false,
    now: NOW + 1,
  })
  if (!confirmed.ok) throw new Error('fixture must confirm')
  confirmSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('editor ack confirm (fingerprint gate)', p95(confirmSamples), 0.2)

const syncRows = Array.from({ length: 8 }, (_, i) => ({
  root: '/work/ws-' + String(i),
  trusted: i % 2 === 0,
}))
const syncFolders = Array.from({ length: 16 }, (_, i) =>
  i < 6 ? '/work/ws-' + String(i) : '/work/open-' + String(i)
)
const syncSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const plan = planWorkspaceSync({ editorFolders: syncFolders, workspaces: syncRows })
  if (!plan.ok) throw new Error('fixture must plan')
  syncSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('workspace sync plan (16 folders × 8 workspaces)', p95(syncSamples), 0.2)

if (!ok) {
  console.error('editor-bridge bench: a budget failed')
  process.exit(1)
}
console.log('editor-bridge bench: all budgets ok')
