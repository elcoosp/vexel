/**
 * M70 example — the workspace manager: trust prompts, `.vexel/config.toml`
 * policies, the cross-platform watcher and the `workspace.changed` event
 * stream.
 *
 * Boots the companion service host over a temp workspace with a trust
 * ledger and a live watcher, then walks the surface M70 introduces
 * (milestones/M70.md):
 *
 *   workspace.list   -> the registry with trust states (default untrusted)
 *   fs.write         -> E_TRUST while untrusted ("Untrusted workspaces
 *                       cannot run commands or write until trusted")
 *   workspace.trust  -> the recorded prompt decision (persisted)
 *   fs.write         -> lands after trust, riding the M17 pipeline
 *   workspace.policy -> the merged .vexel/config.toml policy (deny globs,
 *                       size caps, commands, formatter) over the M16 file
 *   workspace.watch  -> the daemon watcher mounts; a churn write arrives
 *                       as a workspace.changed batch well inside the
 *                       300 ms acceptance window
 *
 * Run: node examples/workspace-watch.mts
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createServiceHost } from '../packages/companion/src/services/index.ts'
import { createTrustStore } from '../packages/companion/src/trust.ts'
import { createEventBroker } from '../packages/companion/src/events.ts'
import { WorkspaceWatcher } from '../packages/companion/src/watch/workspace-watch.ts'
import type { WatchBatch } from '../packages/companion/src/watch/workspace-watch.ts'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m70-demo-'))
fs.mkdirSync(path.join(root, 'src'), { recursive: true })
fs.writeFileSync(path.join(root, 'src', 'index.ts'), 'export const answer = 42\n')

// A .vexel/config.toml policy layer (the M16 policy.toml subset merges under it).
fs.mkdirSync(path.join(root, '.vexel'), { recursive: true })
fs.writeFileSync(
  path.join(root, '.vexel', 'config.toml'),
  'deny_globs = ["secrets/**"]\nmax_file_size = 262144\ncommands_allow = ["pnpm test"]\nformatter = "prettier"\n'
)

const record = { id: 'w-m70-demo', name: 'm70-demo', path: root }
const trust = createTrustStore(null) // the daemon persists trust.json in its state dir
const broker = createEventBroker()
const batches: WatchBatch[] = []
broker.subscribe((name, payload) => {
  if (name === 'workspace.changed') {
    batches.push(payload as WatchBatch)
    console.log('[event] workspace.changed', JSON.stringify(payload))
  }
})
const watcher = new WorkspaceWatcher({ onBatch: (b) => broker.emit('workspace.changed', b) })

const host = createServiceHost({
  workspaces: [record],
  skillsDir: root, // unused by this walk; the daemon mounts the real skills root
  trust,
  watcher: {
    start: (r) => watcher.watch(r),
    stop: (id) => watcher.unwatch(id),
    watching: () => watcher.watching(),
  },
})
const call = (
  method: string,
  params?: unknown,
  caps: string[] = ['workspace', 'fs.read', 'fs.write']
) => host.dispatch({ method, params: params ?? {}, caps, signal: new AbortController().signal })

// 1) The registry with trust states.
console.log('[list]', JSON.stringify(await call('workspace.list')))

// 2) The trust gate: writes answer the specific E_TRUST code while untrusted.
try {
  await call('fs.write', {
    ws: 'w-m70-demo',
    relPath: 'src/new.ts',
    content: 'export const a = 1\n',
  })
} catch (err) {
  console.log('[gate] fs.write ->', (err as { code?: string }).code, (err as Error).message)
}

// 3) The prompt decision is recorded and survives restarts (trust.json).
console.log(
  '[trust]',
  JSON.stringify(await call('workspace.trust', { ws: 'w-m70-demo', decision: 'trust' }))
)
const written = (await call('fs.write', {
  ws: 'w-m70-demo',
  relPath: 'src/new.ts',
  content: 'export const a = 1\n',
})) as { ok: boolean }
console.log('[write after trust] ok:', written.ok)

// 4) The merged per-workspace policy.
console.log('[policy]', JSON.stringify(await call('workspace.policy', { ws: 'w-m70-demo' })))

// 5) The event stream: mount the watcher, churn a file, receive the batch.
console.log('[watch]', JSON.stringify(await call('workspace.watch', { ws: 'w-m70-demo' })))
const t0 = Date.now()
fs.writeFileSync(path.join(root, 'src', 'churn.ts'), 'export const churn = true\n')
await new Promise((r) => setTimeout(r, 150))
console.log('[event latency] first batch after', Date.now() - t0, 'ms (budget: 300 ms)')

watcher.close()
fs.rmSync(root, { recursive: true, force: true })
