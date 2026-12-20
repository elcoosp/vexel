/**
 * M140 bench — the intelligence-suite gate, upgrade matrix, drill and
 * resource audit are release-day and push-day machinery: the gate runs
 * beside `ga:gate` on every CI push and as a required release step, and
 * the drill re-runs inside it. Budgets keep them inside a blink — the
 * release pipeline must never wait on its own readiness check.
 *
 * Run: pnpm bench (root) or `node packages/testkit/bench/intelligence-gate.bench.ts`.
 */
import { runLibraryUpgradeMatrix } from '../src/extension-upgrade/library-upgrade-matrix.ts'
import { runIntelligenceGate } from '../src/release-gate/intelligence-gate.ts'
import { runIntelligenceRollout } from '../src/release-gate/intelligence-rollout.ts'
import { runResourceAudit } from '../src/release-gate/resource-audit.ts'

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(samples.length * 0.95))]
}

// The gate's artifact rows are file parses; the computed rows run the
// real eval harness, the library upgrade matrix, the rollout drill and
// the resource audit — the whole gate rides this budget. The bench
// budgets the ENGINE, not this repo's tree: the gate needs no fixture
// here because its computed rows are self-contained (the real wiring
// over in-memory areas), and the artifact rows read the committed tree.
const BUDGET_GATE_MS = 400
const BUDGET_MATRIX_MS = 200
const BUDGET_DRILL_MS = 100
const BUDGET_AUDIT_MS = 50

let ok = true

const gateSamples: number[] = []
for (let i = 0; i < 10; i++) {
  const t0 = process.hrtime.bigint()
  const report = await runIntelligenceGate({
    readFile(p: string): string | null {
      // Minimal artifact fixture: the gate's computed rows never read
      // these; the artifact rows need parseable, green content.
      if (p === 'docs/eval-report.md') return '| Overall | PASS |\n### autolabel\n'
      if (p === 'docs/intelligence/suite-tutorial.md') return '# Suite tutorial\n'
      if (p === 'docs/intelligence/resource-budgets.md') return '# Resource budgets\n'
      // The on-device scan reads the engine sources through the ports: a
      // benign module body with no network primitive keeps the row green.
      if (p.startsWith('packages/extension/src/features/ai-engine')) {
        return 'import type { AiTaskId } from "./ai-capability.ts"\nexport const engine = { id: "bundled" }\n'
      }
      // The resource audit checks its enforcement modules and the soak
      // budget through the same ports — feed the minimal green tree.
      if (p.startsWith('packages/extension/src/') || p.startsWith('packages/core/src/')) {
        return 'export const decideGovernor = () => null\nexport const idleUnloadMs = 1\nexport const NAMESPACE_BUDGETS = {}\nexport const SETTINGS_FIELDS = []\nexport const NOTEBOOK_TIMEOUT_MS_MAX = 1\nexport const KNOWLEDGE_DOC_BYTES_MAX = 1\n'
      }
      if (p === 'perf-budgets.json') {
        return JSON.stringify({
          pageScenarios: { 'soak-8h': { heapGrowthPctPerHour: 5, origin: 'plan-pinned: M178' } },
        })
      }
      if (p === 'docs/privacy/inventory.yml') {
        return [
          'vexel:thread-library:v1',
          'vexel:embeddings:v1',
          'vexel:ai-models:v1',
          'vexel:pii-restore:v1',
          'vexel:memory-notes:v1',
        ]
          .map((k) => `- key: ${k}`)
          .join('\n')
      }
      return null
    },
  })
  if (!report.passed)
    throw new Error(
      'gate fixture turned red: ' + JSON.stringify(report.rows.filter((r) => r.verdict === 'fail'))
    )
  gateSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const gateP95 = percentile95(gateSamples)
console.log(
  '  intelligence gate (10 criteria incl. harness + matrix + drill) p95: ' +
    gateP95.toFixed(2) +
    ' ms'
)
if (gateP95 > BUDGET_GATE_MS) ok = false

const matrixSamples: number[] = []
for (let i = 0; i < 10; i++) {
  const t0 = process.hrtime.bigint()
  const matrix = await runLibraryUpgradeMatrix()
  if (!matrix.passed) throw new Error('matrix leg failed during bench')
  matrixSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const matrixP95 = percentile95(matrixSamples)
console.log('  library upgrade matrix (6 legs, real stores) p95: ' + matrixP95.toFixed(2) + ' ms')
if (matrixP95 > BUDGET_MATRIX_MS) ok = false

const drillSamples: number[] = []
for (let i = 0; i < 30; i++) {
  const t0 = process.hrtime.bigint()
  const drill = await runIntelligenceRollout()
  if (!drill.passed) throw new Error('drill leg failed during bench')
  drillSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const drillP95 = percentile95(drillSamples)
console.log(
  '  intelligence rollout drill (5 legs, real wiring) p95: ' + drillP95.toFixed(2) + ' ms'
)
if (drillP95 > BUDGET_DRILL_MS) ok = false

const auditSamples: number[] = []
for (let i = 0; i < 20; i++) {
  const t0 = process.hrtime.bigint()
  const audit = await runResourceAudit({ readFile: () => null })
  // The engine-budget rows fail on a null tree (fail-closed) — the bench
  // asserts the STRUCTURE stays fast, and the soak row's absence is the
  // expected red on the null tree.
  if (audit.rows.length === 0) throw new Error('audit produced no rows')
  auditSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const auditP95 = percentile95(auditSamples)
console.log('  resource audit (12 budget rows) p95: ' + auditP95.toFixed(2) + ' ms')
if (auditP95 > BUDGET_AUDIT_MS) ok = false

console.log(ok ? 'bench: OK' : 'bench: OVER BUDGET')
if (!ok) process.exit(1)
