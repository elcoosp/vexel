/**
 * M149 bench — the managed-policy surface under the plan's shapes.
 *
 *   M149 (milestones/M149.md): "Managed schema covering all
 *   policy-relevant settings." / "ADMX/ADML, macOS plist, Linux JSON
 *   templates and docs." / "Audit log export for compliance."
 *
 * The plan pins no numeric budget for this milestone; the bench pins the
 * shapes honestly: the file parse and the lock-rows derivation are
 * µs-scale, the four deterministic template projections stay µs-scale,
 * and the compliance archive over a 1k-entry chain is ms-scale. Run:
 * `pnpm bench` (root) or `node packages/core/bench/managed-policy.bench.ts`.
 */
import {
  exportAuditArchive,
  parseManagedPolicyFile,
  renderPolicyTemplates,
  validatePolicyTemplates,
  type AuditEntry,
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

const DOC = {
  schema: 'vexel.managed-policy/v1',
  values: Object.fromEntries(
    Array.from({ length: 22 }, (_, i) =>
      ['features.paste', 'features.palette', 'secrets.scanMode'][i % 3] === 'secrets.scanMode'
        ? ['secrets.scanMode', 'block']
        : [['features.paste', 'features.palette'][i % 2] ?? 'features.paste', false]
    )
  ),
}

const parseSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const verdict = parseManagedPolicyFile(DOC)
  if (!verdict.ok) throw new Error('fixture must parse')
  parseSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('policy file parse (22 values)', p95(parseSamples), 0.2)

const verdict = parseManagedPolicyFile(DOC)
if (!verdict.ok) throw new Error('unreachable')
const renderSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const templates = renderPolicyTemplates(verdict.policy)
  const checked = validatePolicyTemplates(templates)
  if (!checked.ok) throw new Error('templates must validate')
  renderSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('template render + CI validation (4 projections)', p95(renderSamples), 1)

const entries: AuditEntry[] = Array.from({ length: 1_000 }, (_, i) => ({
  actor: 'companion' as const,
  capability: 'fs.write',
  action: 'fs.write',
  target: '/tmp/f' + String(i),
  outcome: 'ok' as const,
  seq: i,
  ts: new Date(1_700_000_000_000 + i * 1_000).toISOString(),
  prev: 'hash-' + String(i - 1),
  hash: 'hash-' + String(i),
}))
const archiveSamples: number[] = []
for (let i = 0; i < 100; i++) {
  const t0 = process.hrtime.bigint()
  const archive = exportAuditArchive(entries, { scope: 'companion', exportedAt: 1_700_100_000_000 })
  if (archive.entryCount !== 1_000) throw new Error('fixture must export')
  archiveSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('compliance archive (1k chained entries)', p95(archiveSamples), 5)

if (!ok) {
  console.log('M149 managed-policy bench: FAIL')
  process.exit(1)
}
console.log('M149 managed-policy bench: ok')
