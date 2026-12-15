/**
 * M164 bench — the JetBrains parity layer under the plan's shapes.
 *
 *   M164 (milestones/M164.md): "Plugin using the companion protocol." /
 *   "Attach/apply flows with IDE diff UI." / "Compat across IDE
 *   versions."
 *
 * The plan pins no numeric budget for this milestone; the bench pins
 * the shapes honestly: the build grammar, the compatibility decision,
 * the verifier report planning and the diff-UI row rendering over a
 * 32-file apply request are µs-scale — everything below any
 * verifier-run or diff-open budget. Run: `pnpm bench` (root) or
 * `node packages/core/bench/jetbrains.bench.ts`.
 */
import { planIdeApplyRequest, resolveIdeSessionTarget } from '@vexel/core'
import {
  parseJetBrainsBuild,
  planIdeDiffPreview,
  planJetBrainsFlows,
  planPluginVerifierChecks,
  resolveJetBrainsCompat,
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

const NOW = 1_700_000_000_000

const buildSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const parsed = parseJetBrainsBuild('241.18034.55')
  if (!parsed.ok) throw new Error('fixture must parse')
  buildSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('build-number parse (fail-closed)', p95(buildSamples), 0.05)

const compatSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const verdict = resolveJetBrainsCompat('intellij', '231.9100.1')
  if (!verdict.ok) throw new Error('fixture must resolve')
  compatSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('IDE compat decision (7 targets)', p95(compatSamples), 0.05)

const verifierSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const planned = planPluginVerifierChecks({
    targetId: 'intellij',
    build: '241.18034.55',
    checks: [
      { id: 'api-compatibility', severity: 'warning', message: 'uses an API deprecated in 242' },
      { id: 'deprecated-api-usage', severity: 'warning', message: 'ActionManager.getAction' },
      {
        id: 'plugin-xml-structure',
        severity: 'warning',
        message: 'since-build tagged conservatively',
      },
    ],
  })
  if (!planned.ok) throw new Error('fixture must plan')
  verifierSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('plugin-verifier report plan (3 named rows)', p95(verifierSamples), 0.05)

const request = planIdeApplyRequest(
  {
    workspaceRoot: '/work/bench',
    workspaceTrusted: true,
    files: Array.from({ length: 32 }, (_, i) => ({
      path: 'src/file' + String(i) + '.ts',
      base: 'line one\nline two\nline three\n',
      head: 'line one changed\nline two\nline three\nline four\n',
    })),
  },
  NOW
)
if (!request.ok) throw new Error('fixture must plan')

const diffSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const preview = planIdeDiffPreview(request.request)
  if (preview.rows.length !== 32) throw new Error('fixture must render')
  diffSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('IDE diff-UI rows over a 32-file apply request', p95(diffSamples), 0.2)

const flowsSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const flows = planJetBrainsFlows([
    'attach-selection',
    'attach-file',
    'attach-diagnostics',
    'attach-diff',
    'apply-ack',
    'workspace-sync',
  ])
  if (!flows.ok) throw new Error('fixture must pass parity')
  flowsSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('flow-parity gate (6 required flows)', p95(flowsSamples), 0.05)

const targetSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const target = resolveIdeSessionTarget('pycharm')
  if (!target.ok) throw new Error('fixture must resolve')
  targetSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('session-target resolution (11 targets)', p95(targetSamples), 0.05)

if (!ok) {
  console.error('jetbrains bench: a budget failed')
  process.exit(1)
}
console.log('jetbrains bench: all budgets ok')
