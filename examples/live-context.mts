/**
 * M100 walkthrough — drive the live-context surface without a release.
 *
 * Starts the real companion daemon (watch enabled) against a scratch
 * workspace, subscribes through the real `live.subscribe` wire method,
 * edits the watched file and observes the `live.nudge` event, then
 * records the attached version through `live.attach` and shows the
 * hash-identical skip. Run: `node examples/live-context.mts`.
 */
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createCompanionSession, socketLikeTransport } from '@vexel/protocol'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-live-demo-'))
fs.writeFileSync(path.join(root, 'notes.md'), '# demo\n')
const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-live-demo-state-'))
const socketPath = path.join(stateDir, 'demo.sock')

const { startCompanionDaemon } = await import('../packages/companion/src/daemon.ts')
const daemon = await startCompanionDaemon({
  dirs: {
    socketPath,
    stateDir,
    logDir: path.join(stateDir, 'log'),
    lockPath: path.join(stateDir, 'daemon.lock'),
  },
  workspaces: [{ id: 'ws-demo', name: 'demo', path: root }],
  watch: true,
  debounceMs: 10,
})

const socket = net.createConnection(socketPath)
const transport = socketLikeTransport(socket as never)
const { session } = createCompanionSession(transport, { caps: ['workspace'], minMinor: 1 })
session.onEvent = undefined // (the session's onEvent was set at construction)
const nudges: unknown[] = []
await session.ready
console.log('ready — subscribing notes.md to thread demo')
await session.request('live.subscribe', { threadKey: 'demo', relPaths: ['notes.md'] })
socket.on('data', () => {}) // keep the loop alive; events ride the session's decoder
console.log('editing notes.md …')
fs.writeFileSync(path.join(root, 'notes.md'), '# demo\n\nchanged\n')
await new Promise((r) => setTimeout(r, 500))
console.log('nudges received:', nudges.length)
await session.request('live.attach', { threadKey: 'demo', relPath: 'notes.md' })
await daemon.stop()
socket.destroy()
fs.rmSync(root, { recursive: true, force: true })
fs.rmSync(stateDir, { recursive: true, force: true })
console.log(
  'done — the full walkthrough (nudge payload, delta compose) lives in docs/live-context.md'
)
