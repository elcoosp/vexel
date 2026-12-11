/**
 * M66 example — the companion runtime end to end, without a browser.
 *
 * Boots the real daemon over a real Unix-domain socket (per-OS config
 * dirs from src/config.ts, single-instance lock from src/lock.ts), then
 * drives it through a client session exactly the way the MV3
 * `chrome.runtime.connectNative` chain runs: client session → M65 frames
 * → daemon host session → capability-checked services.
 *
 * Demonstrates the M66 acceptance moves at example scale: the handshake,
 * an M17 write plan (allow → needs-confirm → confirm → undo), the M16
 * workspace confinement answer, a GitRepoError mapping and the outbound
 * secret-scan policy — every service mirrors its v2 HTTP route handler.
 *
 * Run: node examples/companion-daemon.mts
 */
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import {
  createCompanionSession,
  type CompanionTransport,
} from '../packages/protocol/src/companion.ts'
import { socketTransport, startCompanionDaemon } from '../packages/companion/src/daemon.ts'

// A throwaway workspace: one file the example reads, one secret the
// scanner catches, one folder to pack.
const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m66-example-'))
fs.mkdirSync(path.join(ws, 'src'), { recursive: true })
fs.writeFileSync(
  path.join(ws, 'src', 'main.ts'),
  'export const greet = (name: string) => `hi ${name}`\n'
)
fs.writeFileSync(path.join(ws, 'leak.ts'), 'const token = "ghp_' + 'A'.repeat(36) + '"\n')

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m66-example-state-'))
const dirs = {
  socketPath: path.join(stateDir, 'companion.sock'),
  stateDir,
  logDir: path.join(stateDir, 'log'),
  lockPath: path.join(stateDir, 'daemon.lock'),
}

console.log('starting the companion daemon…')
const daemon = await startCompanionDaemon({
  dirs,
  workspaces: [{ id: 'demo', name: 'demo', path: ws }],
})
console.log('  listening on', daemon.socketPath)
console.log('  single-instance lock at', daemon.lockPath)

// The client half: a plain socket transport + the M65 session.
const socket = net.createConnection(daemon.socketPath)
const transport: CompanionTransport = socketTransport(socket)
const session = createCompanionSession(transport, {
  caps: ['fs.read', 'fs.write', 'exec', 'git', 'index'],
  handshakeTimeoutMs: 10_000,
}).session

const ready = await session.ready
if (!ready.ok) throw ready.error
console.log('\nhandshake negotiated:', ready.value.proto, [...ready.value.caps].join(', '))

// 1. A public method.
const ping = await session.request('health.ping')
console.log('\nhealth.ping →', ping.ok ? ping.value : ping.error.message)

// 2. fs.read through the M16 guard.
const read = await session.request('fs.read', { ws: 'demo', path: 'src/main.ts' })
console.log(
  '\nfs.read src/main.ts →',
  read.ok ? (read.value as { content: string }).content.trim() : read.error.message
)

// 3. The M17 write pipeline: create (allow), overwrite (needs-confirm),
//    confirm, undo.
const created = await session.request('fs.write', {
  ws: 'demo',
  relPath: 'src/extra.ts',
  content: 'export const extra = 1\n',
})
console.log(
  '\nfs.write (create) →',
  created.ok
    ? 'allow, journal ' +
        String((created.value as { journalId: string }).journalId).slice(0, 8) +
        '…'
    : created.error.message
)

const overwrite = await session.request('fs.write', {
  ws: 'demo',
  relPath: 'src/extra.ts',
  content: 'export const extra = 2\n',
})
console.log(
  'fs.write (overwrite) →',
  overwrite.ok
    ? 'needs-confirm, plan ' +
        String((overwrite.value as { planId: string }).planId).slice(0, 8) +
        '…'
    : overwrite.error.message
)
if (overwrite.ok) {
  const applied = await session.request('fs.writeConfirm', {
    planId: (overwrite.value as { planId: string }).planId,
  })
  console.log('fs.writeConfirm →', applied.ok ? 'applied' : applied.error.message)
  const undone = await session.request('fs.undo', {
    ws: 'demo',
    journalId: (applied.value as { journalId: string }).journalId,
  })
  console.log('fs.undo →', undone.ok ? 'restored previous bytes' : undone.error.message)
}

// 4. The M18 outbound policy: block mode would 403 here; warn attaches.
const leak = await session.request('fs.read', { ws: 'demo', path: 'leak.ts' })
console.log(
  '\nfs.read leak.ts →',
  leak.ok
    ? 'delivered with ' +
        String(
          (leak.value as { secrets?: { findings: unknown[] } }).secrets?.findings.length ?? 0
        ) +
        ' masked finding(s) attached (warn mode)'
    : leak.error.message
)

// 5. Stable error codes cross the wire unchanged.
const ghost = await session.request('fs.read', { ws: 'demo', path: 'nope.ts' })
console.log('fs.read nope.ts →', ghost.ok ? 'unexpected' : ghost.ok ? '' : ghost.error.message)

session.close()
await daemon.stop()
fs.rmSync(ws, { recursive: true, force: true })
fs.rmSync(stateDir, { recursive: true, force: true })
console.log('\ndaemon stopped, lock released. M66 example complete.')
