/**
 * M97 budget bench (milestones/M97.md).
 *
 * The MCP wire layer rides every connect/list/call, so the fail-closed
 * parsing and the builders are pinned as budgets: the frame parser is
 * the per-message hot path, the catalog parse runs per tools/list page,
 * and the config parse runs once per server at mount.
 *
 * Measures, over 300 iterations each, the p95 of:
 * 1. parseServerMessage over a response frame,
 * 2. parseServerMessage over a notification frame,
 * 3. parseToolCatalog over a 50-tool page,
 * 4. parseMcpServerConfig over a stdio config,
 * 5. the initialize/initialized builder pair (the handshake send path).
 *
 * Run: `pnpm bench` (root) or `node packages/companion/bench/mcp.bench.ts`.
 */
import { performance } from 'node:perf_hooks'

import {
  buildInitializeRequest,
  buildInitializedNotification,
  parseMcpServerConfig,
  parseServerMessage,
  parseToolCatalog,
} from '@vexel/core'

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

const responseFrame = JSON.stringify({ jsonrpc: '2.0', id: 1, result: { tools: [] } })
const notificationFrame = JSON.stringify({
  jsonrpc: '2.0',
  method: 'notifications/tools/list_changed',
})
const bigCatalog = {
  tools: Array.from({ length: 50 }, (_, i) => ({
    name: 'tool_' + String(i),
    description: 'Tool number ' + String(i) + ' — reads a file.',
    inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
  })),
  nextCursor: null,
}
const config = JSON.stringify({
  schema: 'vexel.mcp-server/v1',
  name: 'bench',
  transport: 'stdio',
  command: 'npx',
  args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp/ws'],
  envSecretRefs: ['github/token'],
  trust: 'untrusted',
})

measure('parseServerMessage — response frame', () => {
  const parsed = parseServerMessage(responseFrame)
  if (!parsed.ok) throw new Error('response frame must parse')
})

measure('parseServerMessage — notification frame', () => {
  const parsed = parseServerMessage(notificationFrame)
  if (!parsed.ok) throw new Error('notification frame must parse')
})

measure('parseToolCatalog — 50-tool page', () => {
  const parsed = parseToolCatalog(bigCatalog)
  if (!parsed.ok) throw new Error('catalog must parse')
})

measure('parseMcpServerConfig — stdio config', () => {
  const parsed = parseMcpServerConfig(config)
  if (!parsed.ok) throw new Error('config must parse')
})

measure('handshake builders — initialize + initialized', () => {
  if (buildInitializeRequest(1).method !== 'initialize') throw new Error('builder broke')
  if (buildInitializedNotification().method !== 'notifications/initialized') {
    throw new Error('builder broke')
  }
})

console.log('M97 mcp bench done (' + String(ITERATIONS) + ' iterations each)')
