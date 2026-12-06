/**
 * M18 bench — cost of the secret scan and the redaction pass.
 *
 * M18 (milestones/M18.md) puts the scanner in front of every outbound
 * attachment/paste path with the acceptance budget "Scan overhead < 5 ms
 * per 100 kB". This bench measures scan + redact on a realistic 100 kB
 * source file (mild anchor noise, one real finding near the end) so the
 * budget stays a measured number instead of an opinion.
 *
 * Budget: scanSecrets <= 5 ms p95 per 100 kB; redactSecrets <= 8 ms p95
 * per 100 kB (scan + one splice pass). The unit suite keeps a generous
 * smoke bound; THIS bench is the gate.
 *
 * Run: `pnpm bench` (root) or `node packages/core/bench/secrets.bench.ts`.
 */
import { redactSecrets, scanSecrets } from '../src/secrets.ts'

const ITERATIONS = 60

// A realistic mixed workload: imports, plain code, config-ish lines with
// anchor-heavy words ("token", "secret") that exercise the gate filters,
// plus one AWS key near the end so the finding path is on the hot loop.
const CHUNK = [
  'import { createClient } from "./client"',
  'import { renderHook } from "@testing-library/react"',
  '',
  'export function handler(req: Request): Response {',
  '  const params = new URL(req.url).searchParams',
  '  const rateLimitTokens = Number(params.get("tokens") ?? 4096)',
  '  // TODO: move the client_secret into the keychain before launch',
  '  return new Response(params.get("q") ?? "ok", { status: 200 })',
  '}',
  '',
  'const config = {',
  '  retries: 3,',
  '  timeoutMs: 8000,',
  '  featureFlags: ["paste", "palette", "export"],',
  '  passwordPolicy: "at least 12 characters",',
  '}',
  '',
]
const FILLER = CHUNK.join('\n')
  .repeat(Math.ceil(100_000 / CHUNK.join('\n').length))
  .slice(0, 100_000)
const CONTENT =
  FILLER + ['\\nAWS_AC', ['CESS_KEY', '_ID=AKIAQZXD4PLNK7ZJBOC2\\\\n'].join('')].join('')

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

// Warm-up (module compile, regex tables, JIT).
for (let i = 0; i < 10; i++) {
  scanSecrets(CONTENT)
  redactSecrets(CONTENT)
}

const scanSamples: number[] = []
const redactSamples: number[] = []
let findings = 0
let redactions = 0
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const res = scanSecrets(CONTENT)
  scanSamples.push(performance.now() - t0)
  findings = res.findings.length
  const t1 = performance.now()
  const red = redactSecrets(CONTENT)
  redactSamples.push(performance.now() - t1)
  redactions = red.count
}

const scanP95 = p95(scanSamples)
const redactP95 = p95(redactSamples)
console.log('M18 secrets bench (100 kB mixed source, 1 real finding):')
console.log('  scanSecrets p95   :', scanP95.toFixed(4), 'ms  (' + findings + ' findings)')
console.log('  redactSecrets p95 :', redactP95.toFixed(4), 'ms  (' + redactions + ' redactions)')
console.log('  budgets           : <= 5.0000 ms / <= 8.0000 ms per 100 kB')

if (scanP95 > 5)
  throw new Error('scanSecrets p95 exceeded the 5 ms / 100 kB budget: ' + scanP95.toFixed(4))
if (redactP95 > 8)
  throw new Error('redactSecrets p95 exceeded the 8 ms / 100 kB budget: ' + redactP95.toFixed(4))
if (findings !== 1)
  throw new Error('expected exactly 1 finding on the bench fixture, got ' + findings)
