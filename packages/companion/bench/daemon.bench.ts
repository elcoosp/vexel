/**
 * M66 budget bench — the companion runtime's measured numbers.
 *
 * M66 (milestones/M66.md) sets three budgets: "Cold start < 80 ms for the
 * stdio host; daemon RSS idle < 40 MB" and "Binary ≤ 25 MB". This bench
 * measures:
 *   1. stdio host cold start (spawn → handshake ready) over the real
 *      transport chain — Node strip-mode child, plus the Bun-compiled
 *      binary when `dist/vexel-companion` exists;
 *   2. request round trips over the socket;
 *   3. the REAL daemon child process RSS (spawned `bin.ts daemon`), idle.
 * The binary-size budget is recorded by the Bun compile step in ADR 0066
 * (`docs/adr/0066-companion-runtime.md`) — a compile/run, not a bench.
 *
 * Run: `pnpm bench` (root) or `node packages/companion/bench/daemon.bench.ts`.
 */
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createCompanionSession, type CompanionTransport } from '@vexel/protocol'
import { startCompanionDaemon, socketTransport } from '../src/daemon.ts'
import { stdioTransport } from '../src/stdio-host.ts'

const HOST_ENTRY = path.resolve(import.meta.dirname, '../src/stdio-host.ts')
const BIN_ENTRY = path.resolve(import.meta.dirname, '../src/bin.ts')
const COMPILED = path.resolve(import.meta.dirname, '../dist/vexel-companion')
const ITERATIONS = 20

const wsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m66-bench-ws-'))
fs.writeFileSync(path.join(wsRoot, 'bench.ts'), 'export const v = 1\n'.repeat(64))

const dirs = {
  socketPath: path.join(
    os.tmpdir(),
    'vexel-m66-bench-' + Math.random().toString(36).slice(2) + '.sock'
  ),
  stateDir: fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m66-bench-state-')),
  logDir: fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m66-bench-log-')),
  lockPath: '',
}
dirs.lockPath = path.join(dirs.stateDir, 'daemon.lock')

const daemon = await startCompanionDaemon({
  dirs,
  workspaces: [{ id: 'bench', name: 'bench', path: wsRoot }],
})

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}
function median(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)] ?? 0
}

/** Spawn a stdio host child and time spawn → handshake ready. */
async function coldStartMs(cmd: string, args: readonly string[]): Promise<number> {
  const child = spawn(cmd, [...args], { stdio: ['pipe', 'pipe', 'ignore'] })
  const transport: CompanionTransport = stdioTransport(child.stdout, child.stdin)
  const session = createCompanionSession(transport, {
    caps: ['fs.read'],
    handshakeTimeoutMs: 10_000,
  }).session
  const t0 = performance.now()
  const ready = await session.ready
  const ms = performance.now() - t0
  if (!ready.ok) throw new Error('bench host failed to handshake: ' + ready.error.message)
  session.close()
  return ms
}

// --- 1. cold start: node strip-mode, plus the compiled binary if present ---
const nodeCold: number[] = []
for (let i = 0; i < ITERATIONS; i++)
  nodeCold.push(await coldStartMs(process.execPath, [HOST_ENTRY, '--socket', daemon.socketPath]))

const compiledCold: number[] = []
if (fs.existsSync(COMPILED)) {
  for (let i = 0; i < ITERATIONS; i++)
    compiledCold.push(await coldStartMs(COMPILED, ['host', '--socket', daemon.socketPath]))
}

// --- 2. round trip over the socket transport (health.ping + fs.read) -------
const socket = net.createConnection(daemon.socketPath)
const session = createCompanionSession(socketTransport(socket), {
  caps: ['fs.read'],
  handshakeTimeoutMs: 10_000,
}).session
await session.ready

const pingSamples: number[] = []
const readSamples: number[] = []
for (let i = 0; i < 100; i++) {
  const t0 = performance.now()
  const ping = await session.request('health.ping', {}, { timeoutMs: 5_000 })
  pingSamples.push(performance.now() - t0)
  if (!ping.ok) throw new Error('health.ping failed')
  const t1 = performance.now()
  const read = await session.request(
    'fs.read',
    { ws: 'bench', path: 'bench.ts' },
    { timeoutMs: 5_000 }
  )
  readSamples.push(performance.now() - t1)
  if (!read.ok) throw new Error('fs.read failed')
}
session.close()

// --- 3. REAL daemon child RSS idle (`bin.ts daemon`, Linux /proc) ----------
let daemonRssMb: number | null = null
if (os.platform() === 'linux') {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m66-bench-rss-'))
  const rssSocket = path.join(stateDir, 'companion.sock')
  const child = spawn(
    process.execPath,
    [BIN_ENTRY, 'daemon', '--socket', rssSocket, '--state-dir', stateDir, '--root', wsRoot],
    { stdio: ['ignore', 'pipe', 'ignore'] }
  )
  // Wait for the listening JSON line, then let it go fully idle.
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('daemon child never reported listening')),
      15_000
    )
    child.stdout.on('data', (chunk: Buffer) => {
      if (chunk.toString().includes('"listening"')) {
        clearTimeout(timer)
        resolve()
      }
    })
  })
  await new Promise((r) => setTimeout(r, 1200)) // settle to idle
  const status = fs.readFileSync('/proc/' + String(child.pid) + '/status', 'utf8')
  const match = /VmRSS:\s+(\d+)\s+kB/.exec(status)
  if (match) daemonRssMb = Number(match[1]) / 1024
  child.kill('SIGTERM')
}

console.log('M66 companion runtime bench (Node ' + process.version + ', ' + os.platform() + '):')
console.log(
  '  stdio host cold start (node strip) median :',
  median(nodeCold).toFixed(1),
  'ms · p95',
  p95(nodeCold).toFixed(1),
  'ms  (budget < 80 ms)'
)
if (compiledCold.length > 0) {
  console.log(
    '  stdio host cold start (compiled) median   :',
    median(compiledCold).toFixed(1),
    'ms · p95',
    p95(compiledCold).toFixed(1),
    'ms  (budget < 80 ms)'
  )
}
console.log('  health.ping RTT p95                       :', p95(pingSamples).toFixed(3), 'ms')
console.log('  fs.read RTT p95                           :', p95(readSamples).toFixed(3), 'ms')
if (daemonRssMb !== null) {
  console.log(
    '  daemon child RSS (idle)                   :',
    daemonRssMb.toFixed(1),
    'MB  (budget < 40 MB idle)'
  )
} else {
  console.log(
    '  daemon child RSS (idle)                   : n/a on ' + os.platform() + ' (Linux /proc only)'
  )
}

await daemon.stop()
fs.rmSync(wsRoot, { recursive: true, force: true })
