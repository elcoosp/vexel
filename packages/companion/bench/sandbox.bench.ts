/**
 * M77 bench — the sandbox decision overhead.
 * Acceptance: "Overhead < 50 ms per command start." The decision path
 * (probe cached → profile decision → argv build) must stay far below it.
 */
import { Bench } from 'tinybench'
import { planSandbox } from '@vexel/core'

const PROBE = {
  platform: 'linux' as const,
  kernelRelease: '5.10.134',
  bwrap: false,
  sandboxExec: false,
  prlimit: true,
}
const PROBE_BWRAP = { ...PROBE, bwrap: true }

const b = new Bench()
b.add('planSandbox rlimits path', () => {
  planSandbox({ profile: 'workspace-rw', probe: PROBE, consent: true })
})
b.add('planSandbox bwrap path', () => {
  planSandbox({ profile: 'no-network', probe: PROBE_BWRAP })
})
await b.run()
const rows = (await b.run()) as Array<{ name: string; result?: { p95?: number } }>
for (const row of rows) console.log(row.name, row.result?.p95?.toFixed(4) ?? '')
const p95 = (name: string): number => {
  const r = rows.find((x) => x.name.includes(name))
  return r?.result?.p95 ?? Number.NaN
}
console.log(
  'M77 sandbox.bench p95(ms):',
  'rlimits=',
  p95('planSandbox rlimits path'),
  'bwrap=',
  p95('planSandbox bwrap path')
)
if (p95('planSandbox rlimits path') > 50 || p95('planSandbox bwrap path') > 50) {
  console.error('M77 overhead budget exceeded (50 ms)')
  process.exit(1)
}
