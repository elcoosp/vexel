/**
 * M14 budget bench — cost of the router + middleware pipeline.
 *
 * M14 (milestones/M14.md) replaces the historical `if` chain with a route
 * table and a middleware pipeline (request id, Host allowlist, origin
 * pinning, credential check, timing, structured log). This bench measures
 * the p95 of the pure gate steps that every request pays plus one full
 * loopback round-trip through `createServer`, so the router stays a
 * measured number instead of an opinion.
 *
 * Budget: the pure per-request steps together stay <= 0.3 ms p95 (the same
 * order as the M2 rpc validation budget); the loopback round-trip is
 * reported for reference.
 *
 * Run: `pnpm bench` (root) or `node packages/bridge/bench/router.bench.ts`.
 */
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import {
  bearerTokenFromHeader,
  checkOriginAllowed,
  isAllowedHost,
  verifyBearerSecret,
} from '../src/security.ts'
import { createServer } from '../src/v2/router.ts'

const ITERATIONS = 4000

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

const token = 'router-bench-secret'.padEnd(48, 'x')
const header = 'Bearer ' + token
const presented = bearerTokenFromHeader(header)
if (!presented) throw new Error('bearer extraction broken')

// Warm-up.
for (let i = 0; i < 300; i++) {
  verifyBearerSecret(presented, token)
  isAllowedHost('127.0.0.1:49152', 49152)
  checkOriginAllowed('chrome-extension://abc', ['chrome-extension://abc'])
}

const samples: Record<string, number[]> = {
  bearerVerify: [],
  hostCheck: [],
  originCheck: [],
  fullLoopback: [],
}

for (let i = 0; i < ITERATIONS; i++) {
  let t0 = performance.now()
  verifyBearerSecret(presented, token)
  samples.bearerVerify.push(performance.now() - t0)

  t0 = performance.now()
  isAllowedHost('127.0.0.1:49152', 49152)
  samples.hostCheck.push(performance.now() - t0)

  t0 = performance.now()
  checkOriginAllowed('chrome-extension://abc', ['chrome-extension://abc'])
  samples.originCheck.push(performance.now() - t0)
}

// Loopback round-trip against the v2 server on a random port.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-router-bench-'))
fs.writeFileSync(path.join(root, 'ok.ts'), 'export const a = 1\n')
const v2 = createServer({ rootDir: root, token, legacyPaths: false, log: () => {} })
const port = await v2.listen(0)

async function roundTrip(): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method: 'GET',
        path: '/v1/skills',
        headers: { Authorization: header },
      },
      (res) => {
        res.resume()
        res.on('end', () => resolve())
      }
    )
    req.on('error', reject)
    req.end()
  })
}

for (let i = 0; i < 200; i++) await roundTrip()
for (let i = 0; i < ITERATIONS / 4; i++) {
  const t0 = performance.now()
  await roundTrip()
  samples.fullLoopback.push(performance.now() - t0)
}

await v2.close()
fs.rmSync(root, { recursive: true, force: true })

const gateP95 = p95(samples.bearerVerify) + p95(samples.hostCheck) + p95(samples.originCheck)
console.log('[router.bench] gate steps (p95):')
console.log('  bearerVerify   ' + p95(samples.bearerVerify).toFixed(4) + ' ms')
console.log('  hostCheck      ' + p95(samples.hostCheck).toFixed(4) + ' ms')
console.log('  originCheck    ' + p95(samples.originCheck).toFixed(4) + ' ms')
console.log('  gate total     ' + gateP95.toFixed(4) + ' ms  (budget <= 0.3 ms)')
console.log('  fullLoopback   ' + p95(samples.fullLoopback).toFixed(2) + ' ms (reference)')

if (gateP95 > 0.3) {
  console.error('[router.bench] FAIL: gate steps exceed the 0.3 ms p95 budget')
  process.exit(1)
}
console.log('[router.bench] PASS')
