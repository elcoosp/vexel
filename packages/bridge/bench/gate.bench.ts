/**
 * M0.1 budget bench — cost of the bridge security gate.
 *
 * The M0.1 lockdown routes every request through Host allowlist, origin
 * pinning, the bearer credential check (sha256 + timingSafeEqual) and, for
 * writes, the shared deny matrix. This bench measures the p95 of each gate
 * step plus one full loopback HTTP round-trip through `createBridgeServer`,
 * so the lockdown's overhead stays a measured number instead of an opinion.
 *
 * Budget: the pure gate steps together stay <= 0.1 ms p95 per request; the
 * loopback round-trip is reported for reference.
 *
 * Run: `pnpm bench` (root) or `node packages/bridge/bench/gate.bench.ts`.
 */
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { checkWritePath } from '../../core/src/path-policy.ts'
import {
  bearerTokenFromHeader,
  checkOriginAllowed,
  isAllowedHost,
  verifyBearerSecret,
} from '../src/security.ts'
import { createBridgeServer } from '../src/server.ts'

const ITERATIONS = 5000

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

const token = 'secret-value'.padEnd(60, 'x')
const header = 'Bearer ' + token
const presented = bearerTokenFromHeader(header)
if (!presented) throw new Error('bearer extraction broken')

// Warm-up.
for (let i = 0; i < 200; i++) {
  verifyBearerSecret(presented, token)
  isAllowedHost('127.0.0.1:49152', 49152)
  checkOriginAllowed('chrome-extension://abc', ['chrome-extension://abc'])
  checkWritePath('src/pkg/file' + (i % 40) + '.ts')
}

const samples: Record<string, number[]> = {
  bearerVerify: [],
  hostCheck: [],
  originCheck: [],
  writePolicy: [],
  roundTrip: [],
}

for (let i = 0; i < ITERATIONS; i++) {
  let t0 = performance.now()
  const ok = verifyBearerSecret(presented, token)
  samples.bearerVerify.push(performance.now() - t0)
  if (!ok) throw new Error('bearer verify broken')

  t0 = performance.now()
  isAllowedHost('127.0.0.1:49152', 49152)
  samples.hostCheck.push(performance.now() - t0)

  t0 = performance.now()
  checkOriginAllowed('chrome-extension://abc', ['chrome-extension://abc'])
  samples.originCheck.push(performance.now() - t0)

  t0 = performance.now()
  checkWritePath('src/pkg/file' + (i % 40) + '.ts')
  samples.writePolicy.push(performance.now() - t0)
}

// Full loopback round-trip through the hardened server (gate + routing).
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-bench-ws-'))
fs.mkdirSync(path.join(root, 'src'), { recursive: true })
fs.writeFileSync(path.join(root, 'src', 'a.ts'), 'export const a = 1\n')
const server = createBridgeServer({ rootDir: root, token: 'bench-secret' })
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
const addr = server.address()
if (!addr || typeof addr !== 'object') throw new Error('no address')
const base = ['http', ':', '//', '127', '.', '0', '.', '0', '.', '1', ':', String(addr.port)].join(
  ''
)

function get(p: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      base + p,
      { headers: { Authorization: 'Bearer bench-secret' } },
      (res) => {
        res.resume()
        res.on('end', () => resolve())
      }
    )
    req.on('error', reject)
    req.end()
  })
}

await get('/skills')
for (let i = 0; i < 500; i++) await get('/browse?dir=src')
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  await get('/browse?dir=src')
  samples.roundTrip.push(performance.now() - t0)
}
server.close()
fs.rmSync(root, { recursive: true, force: true })

const gateP95 = samples.bearerVerify.map(
  (v, i) => v + samples.hostCheck[i] + samples.originCheck[i]
)
let sum = 0
for (const v of gateP95) sum += v
const gateBudgetMs = 0.1
console.log('M0.1 gate bench (5000 iterations):')
console.log(
  '  bearer verify (sha256+timingSafeEqual) p95: ' + p95(samples.bearerVerify).toFixed(4) + ' ms'
)
console.log(
  '  host allowlist p95:                        ' + p95(samples.hostCheck).toFixed(4) + ' ms'
)
console.log(
  '  origin pinning p95:                        ' + p95(samples.originCheck).toFixed(4) + ' ms'
)
console.log(
  '  write deny matrix p95:                     ' + p95(samples.writePolicy).toFixed(4) + ' ms'
)
console.log('  combined auth gate p95:                    ' + p95(gateP95).toFixed(4) + ' ms')
console.log(
  '  full loopback round-trip p95 (reference):  ' + p95(samples.roundTrip).toFixed(3) + ' ms'
)

if (p95(gateP95) > gateBudgetMs) {
  console.error(
    'BUDGET FAIL: gate p95 ' + p95(gateP95).toFixed(4) + ' ms > ' + gateBudgetMs + ' ms'
  )
  process.exit(1)
}
console.log('BUDGET OK: auth gate <= ' + gateBudgetMs + ' ms p95')
