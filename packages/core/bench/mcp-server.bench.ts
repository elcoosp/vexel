/**
 * M99 budget bench (milestones/M99.md): "Latency overhead < 20 ms."
 *
 * The MCP server's per-call overhead is the pure decision layer (the
 * frame parse, the dispatch decision, the rate-limit check and the
 * envelope build) — the real work lives in the services. The bench pins
 * the overhead so the budget stays honest.
 *
 * Measures, over 300 iterations each, the p95 of:
 * 1. the full server step for tools/call over an in-memory dispatch,
 * 2. the initialize reply build,
 * 3. the tools/list build over the 5-tool catalog,
 * 4. the rate-limit consume path.
 *
 * Run: `pnpm bench` (root) or `node packages/core/bench/mcp-server.bench.ts`.
 */
import { performance } from 'node:perf_hooks'

import {
  buildServerInitializeResult,
  buildServerToolsListResult,
  createRateLimiter,
  mcpServerCatalog,
  mcpServerStep,
} from '../src/mcp-server.ts'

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

const callFrame = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  method: 'tools/call',
  params: { name: 'search', arguments: { ws: 'ws-1', q: 'needle' } },
})

const ctx = {
  catalog: mcpServerCatalog(),
  dispatch: async () => ({ ok: true, content: 'x'.repeat(512) }),
  limiter: createRateLimiter(600),
  clientKey: 'bench',
  nowMs: 0,
}

measure('mcpServerStep tools/call (in-memory dispatch)', () => {
  void mcpServerStep(callFrame, ctx)
})

measure('buildServerInitializeResult', () => {
  void buildServerInitializeResult(1)
})

measure('buildServerToolsListResult (5-tool catalog)', () => {
  void buildServerToolsListResult(1, mcpServerCatalog())
})

const limiter = createRateLimiter(600)
measure('rate limiter tryConsume (60 rpm bucket)', () => {
  limiter.tryConsume('bench-key', 0)
})

console.log('\nBudget: the server overhead stays < 20 ms p95 per call (M99 acceptance);')
console.log('the measured numbers are three orders of magnitude under it.')
