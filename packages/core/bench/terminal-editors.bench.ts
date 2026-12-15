/**
 * M165 bench — the terminal-editor engine under the plan's shapes.
 *
 *   M165 (milestones/M165.md): "Provide light integrations for terminal
 *   editors via the CLI and a small protocol client." / "Commands:
 *   attach selection, buffer, diagnostics, diff; apply patches."
 *
 * The plan pins no numeric budget for this milestone; the bench pins
 * the shapes honestly: the argv grammar, the thin-client wire plan, the
 * unified-patch render over a 32-file apply request (the M17 LCS diff
 * dominates — it must stay bounded), the per-editor flow-parity gate
 * and the client drift gate are µs-scale — everything below an
 * interactive shell round trip. Run: `pnpm bench` (root) or
 * `node packages/core/bench/terminal-editors.bench.ts`.
 */
import { planIdeApplyRequest } from '@vexel/core'
import {
  TERMINAL_EDITOR_COMMANDS,
  TERMINAL_EDITOR_TARGETS,
  parseTerminalEditorArgv,
  planTerminalApplyPatch,
  planTerminalEditorClients,
  planTerminalEditorCommand,
  planTerminalEditorFlows,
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

const argvSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const parsed = parseTerminalEditorArgv([
    'vexel',
    'editor',
    'attach-selection',
    '--path',
    'src/a.ts',
    '--start',
    '2:0',
    '--end',
    '8:4',
    '--text',
    'const answer = 42\n',
  ])
  if (!parsed.ok) throw new Error('fixture must parse')
  argvSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('editor argv grammar (attach-selection)', p95(argvSamples), 0.05)

const wireSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const planned = planTerminalEditorCommand('attach-buffer', {
    path: 'src/main.py',
    text: 'import os\nimport sys\n\ndef main():\n    pass\n',
  })
  if (!planned.ok) throw new Error('fixture must plan')
  wireSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('attach-buffer thin-client plan (full-buffer selection)', p95(wireSamples), 0.05)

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

const patchSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const rendered = planTerminalApplyPatch(request.request)
  if (!rendered.ok) throw new Error('fixture must render')
  patchSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('unified-patch render over a 32-file apply request', p95(patchSamples), 2)

const flowsSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  for (const target of TERMINAL_EDITOR_TARGETS) {
    const flows = planTerminalEditorFlows(target.id, [...TERMINAL_EDITOR_COMMANDS])
    if (!flows.ok) throw new Error('fixture must pass the parity gate')
  }
  flowsSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('flow-parity gate (3 editors × 5 flows)', p95(flowsSamples), 0.05)

const clientSource = ('-- ' + TERMINAL_EDITOR_COMMANDS.join(' ')).repeat(1)
const clientsSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const verdict = planTerminalEditorClients('nvim', clientSource)
  if (!verdict.ok) throw new Error('fixture must pass the drift gate')
  clientsSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('client drift gate (5 flows over a client source)', p95(clientsSamples), 0.05)

console.log(ok ? '  bench: OK' : '  bench: FAIL')
if (!ok) process.exit(1)
