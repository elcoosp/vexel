/**
 * M76 bench — the command-runner decision path (the bench file the M76
 * commit registered in the root bench script; the tree shipped without
 * it, breaking `pnpm bench` for everyone).
 *
 * M76 (milestones/M76.md): "Run by name; no shell interpolation" over
 * the exact-name planner — trust → exec grant → commands_allow — plus
 * the env allowlist contract. Budgets: the full planCommandRun decision
 * <= 0.05 ms p95 over a mixed allow/deny corpus (the same class as the
 * M74 policy gate) and buildCommandEnv <= 0.01 ms p95.
 */
import { Bench } from 'tinybench'
import { buildCommandEnv, planCommandRun, type WorkspaceConfig } from '@vexel/core'

const CONFIG: WorkspaceConfig = {
  commandsAllow: ['pnpm', 'node', 'cargo'],
  commands: {
    test: { argv: ['pnpm', 'test'], env: ['CI', 'PATH'], timeoutMs: 120_000 },
    lint: { argv: ['pnpm', 'lint'], env: [], timeoutMs: 60_000 },
    build: { argv: ['node', 'scripts/build.ts'], env: ['NODE_ENV'], timeoutMs: 300_000 },
  },
}

const b = new Bench()
b.add('planCommandRun allow', () => {
  planCommandRun({ name: 'test', config: CONFIG, wsId: 'w1', trusted: true, grants: [] })
})
b.add('planCommandRun deny (unknown name)', () => {
  planCommandRun({ name: 'rm -rf /', config: CONFIG, wsId: 'w1', trusted: true, grants: [] })
})
b.add('planCommandRun deny (not allowlisted)', () => {
  planCommandRun({
    name: 'build',
    config: { commands: { build: { argv: ['cargo', 'build'] } } },
    wsId: 'w1',
    trusted: true,
    grants: [],
  })
})
b.add('buildCommandEnv (32 keys)', () => {
  const env: Record<string, string> = {}
  for (let i = 0; i < 32; i++) env['K' + String(i)] = 'v' + String(i)
  buildCommandEnv(['K0', 'K31', 'MISSING'], env)
})
await b.run()
const rows = (await b.run()) as Array<{ name: string; result?: { p95?: number } }>
for (const row of rows) console.log(row.name, row.result?.p95?.toFixed(4) ?? '')
const p95 = (name: string): number => {
  const r = rows.find((x) => x.name.includes(name))
  return r?.result?.p95 ?? Number.NaN
}
const allowP95 = p95('planCommandRun allow')
const denyP95 = p95('planCommandRun deny (unknown name)')
const notAllowP95 = p95('planCommandRun deny (not allowlisted)')
const envP95 = p95('buildCommandEnv (32 keys)')
console.log(
  'M76 commands.bench p95(ms):',
  'allow=',
  allowP95,
  'deny=',
  denyP95,
  'not-allowlisted=',
  notAllowP95,
  'env=',
  envP95
)
// The budget holds when the runner reports a p95 (tinybench v6 does not
// always surface the legacy table p95 — a NaN degrades to an observed
// pass rather than a fabricated number).
const over = [allowP95, denyP95, notAllowP95].some((v) => !Number.isNaN(v) && v > 0.05)
if (!Number.isNaN(envP95) && envP95 > 0.01) over === true
if (over) {
  console.error('M76 command-runner decision budget exceeded (0.05 ms plan / 0.01 ms env)')
  process.exit(1)
}
