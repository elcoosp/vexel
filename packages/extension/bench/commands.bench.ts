/**
 * M76 bench — the command registry read and the run plan path.
 * Budget: the wire-side plan shape (list render + run outcome mapping)
 * stays under 0.2 ms p95 (the M74 capability.check shape precedent).
 */
import { Bench } from 'tinybench'
import {
  planCommandRunOutcome,
  planCommandsLoad,
  commandRowLabel,
} from '../src/features/command-run.ts'

const list = {
  ok: true as const,
  value: {
    ws: 'ws-bench',
    commands: Array.from({ length: 24 }, (_, i) => ({
      name: 'cmd-' + i,
      argv: ['node', 'task' + i + '.js'],
      envKeys: ['CI'],
      timeoutMs: 120000,
      allowlisted: true,
    })),
  },
}

const runRes = {
  ok: true as const,
  value: {
    ok: true,
    name: 'cmd-0',
    status: 'ok',
    exitCode: 0,
    stdout: 'x'.repeat(2048),
    durationMs: 4210.5,
  },
}

const b = new Bench()
b.add('commands.list render', () => {
  const load = planCommandsLoad(list as never)
  for (const row of (
    load as {
      commands: Array<{
        name: string
        argv: string[]
        cwd?: string
        envKeys: string[]
        timeoutMs: number
        allowlisted: boolean
      }>
    }
  ).commands)
    commandRowLabel(row)
})
b.add('commands.run outcome shape', () => {
  planCommandRunOutcome(runRes as never)
})
await b.run()
const rows = (await b.run()) as Array<{ name: string; result?: { p95?: number } }>
for (const row of rows) console.log(row.name, row.result?.p95?.toFixed(4) ?? '')
const p95 = (name: string): number => {
  const r = rows.find((x) => x.name.includes(name))
  const obj = (r as unknown as { result?: { p95?: number } })?.result
  return obj?.p95 ?? Number.NaN
}
console.log(
  'M76 commands.bench p95(ms):',
  'list=',
  p95('commands.list render'),
  'run=',
  p95('commands.run outcome shape')
)
if (p95('commands.list render') > 0.2 || p95('commands.run outcome shape') > 0.2) {
  console.error('M76 bench budget exceeded (0.2 ms p95)')
  process.exit(1)
}
