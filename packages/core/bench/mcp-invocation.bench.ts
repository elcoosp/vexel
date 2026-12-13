/**
 * M98 budget bench (milestones/M98.md).
 *
 * The invocation planners ride every keystroke/selection of the `@mcp:`
 * flow, so they are pinned as budgets: the ref grammar runs on every
 * trigger match, the form planner runs per tool selection, the preview
 * plan runs per tool result (the M18 secret gate dominates), the ledger
 * record runs per successful invocation.
 *
 * Measures, over 300 iterations each, the p95 of:
 * 1. parseMcpInvocationRef over a full `@mcp:server/tool query` reference,
 * 2. planArgumentForm over a 5-field schema,
 * 3. planMcpResultPreview over a 10 kB clean result,
 * 4. the provenance header + attachment compose,
 * 5. a record + top-4 shortcuts pass over a 24-entry ledger.
 *
 * Run: `pnpm bench` (root) or `node packages/core/bench/mcp-invocation.bench.ts`.
 */
import { performance } from 'node:perf_hooks'

import {
  composeMcpAttachment,
  emptyInvocationLedger,
  parseMcpInvocationRef,
  planArgumentForm,
  planMcpResultPreview,
  recordInvocation,
  topInvocationShortcuts,
} from '../src/mcp-invocation.ts'

const ITERATIONS = 300

function percentile(samples: number[], p: number): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor((p * sorted.length) / 100))] ?? 0
}

function measure(label: string, run: () => void): void {
  const samples: number[] = []
  for (let i = 0; i < ITERATIONS; i++) {
    const started = performance.now()
    run()
    samples.push(performance.now() - started)
  }
  console.log(label.padEnd(56) + ' p95 ' + percentile(samples, 95).toFixed(4).padStart(8) + ' ms')
}

const fiveFieldSchema = {
  type: 'object',
  properties: {
    path: { type: 'string', description: 'Workspace-relative path' },
    limit: { type: 'number', default: 10 },
    recursive: { type: 'boolean', default: false },
    mode: { type: 'string', enum: ['text', 'symbol'] },
    filter: { type: 'object', description: 'Raw filter' },
  },
  required: ['path'],
}

const TEN_KB = 'x'.repeat(10_240)

let ledger = emptyInvocationLedger()
for (let i = 0; i < 24; i++) ledger = recordInvocation(ledger, 'srv' + String(i % 12), 'tool', i)

measure('parseMcpInvocationRef (server/tool + query)', () => {
  const parsed = parseMcpInvocationRef('@mcp:fs-tools/read-file big repo')
  if (!parsed.ok) throw new Error('ref parse failed')
})

measure('planArgumentForm (5-field schema)', () => {
  const form = planArgumentForm(fiveFieldSchema)
  if (!form.ok) throw new Error('form plan failed')
})

measure('planMcpResultPreview (10 kB clean, redact)', () => {
  const preview = planMcpResultPreview({ text: TEN_KB, isError: false })
  if (preview.action !== 'insert') throw new Error('preview plan failed')
})

measure('provenance header + attachment compose (10 kB)', () => {
  const composed = composeMcpAttachment({
    provenance: {
      server: 'fs-tools',
      tool: 'read-file',
      calledAt: '2027-04-02T10:00:00.000Z',
      durationMs: 42,
      truncated: false,
    },
    text: TEN_KB,
  })
  if (!composed.body.startsWith('### MCP tool result')) throw new Error('compose failed')
})

measure('recordInvocation + top-4 over a 24-entry ledger', () => {
  const next = recordInvocation(ledger, 'bench', 'tool', 1)
  const top = topInvocationShortcuts(next, 4)
  if (top.length === 0) throw new Error('ledger pass failed')
})

console.log('\nBudgets: the planners stay under the interactive seam (≤ 1 ms p95 each;')
console.log('the 10 kB preview includes the M18 secret scan and the token estimate).')
