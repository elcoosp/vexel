/**
 * M16 example — explicit workspaces and realpath confinement.
 *
 * Registers a temporary directory as a named workspace, writes a
 * `.vexel/policy.toml` policy, plants a symlink escape like the M13
 * harness farm, and walks the FsGuard decisions: legit paths resolve,
 * escapes and policy denials fail closed (what the /v1 bridge routes
 * answer as 403 E_DENIED).
 *
 * Run: node examples/workspace-guard.mts
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { FsGuard, WorkspaceRegistry } from '../packages/bridge/src/v2/workspaces.ts'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-workspace-demo-'))
const configPath = path.join(root, 'workspaces.json')

// 1. Register a workspace the way `vexel-bridge add <dir> [name]` does.
const projectDir = path.join(root, 'demo-project')
fs.mkdirSync(projectDir, { recursive: true })
fs.writeFileSync(path.join(projectDir, 'app.ts'), 'export const demo = true\n')
const ws = WorkspaceRegistry.addSync({ configPath }, projectDir, 'demo')
console.log('registered:', ws.id, '→', ws.path)
console.log('registry file mode:', '0' + (fs.statSync(configPath).mode & 0o777).toString(8))

// 2. A per-workspace policy with safe defaults (deny globs always apply).
fs.mkdirSync(path.join(ws.path, '.vexel'), { recursive: true })
fs.writeFileSync(
  path.join(ws.path, '.vexel', 'policy.toml'),
  ['readonly = false', 'max_file_size = 65536', 'deny_globs = ["generated/"]'].join('\n') + '\n'
)

// 3. Plant the symlink escape class the M13/M16 harness probes.
const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-workspace-outside-'))
const secret = path.join(outside, 'secret.txt')
fs.writeFileSync(secret, 'do not leak\n')
fs.symlinkSync(secret, path.join(ws.path, 'leak'))

const guard = new FsGuard({ workspaces: [ws] })

// 4. Decisions: inside → resolve; escape / policy / unknown → fail closed.
const inside = await guard.resolve('demo', 'app.ts', 'read')
console.log('\nread app.ts        →', inside.ok ? 'ALLOW ' + inside.abs : 'DENY ' + inside.code)

const escape = await guard.resolve('demo', 'leak', 'read')
console.log(
  'read leak (link)   →',
  escape.ok ? 'ALLOW' : 'DENY ' + escape.code + ' (' + escape.detail + ')'
)

const policy = await guard.resolve('demo', 'generated/out.ts', 'write', { contentBytes: 10 })
console.log(
  'write generated/   →',
  policy.ok ? 'ALLOW' : 'DENY ' + policy.code + ' (' + policy.detail + ')'
)

const oversized = await guard.resolve('demo', 'big.ts', 'write', { contentBytes: 70000 })
console.log(
  'write 70 kB blob   →',
  oversized.ok ? 'ALLOW' : 'DENY ' + oversized.code + ' (' + oversized.detail + ')'
)

const ghost = await guard.resolve('w-ghost', 'app.ts', 'read')
console.log(
  'unknown workspace  →',
  ghost.ok ? 'ALLOW' : 'DENY ' + ghost.code + ' (' + ghost.detail + ')'
)

// 5. Registry round-trip: list + remove (the `list` / `remove` CLI verbs).
const listed = WorkspaceRegistry.loadSync(configPath).list()
console.log('\nregistry list:', listed.map((w) => w.name).join(', '))
const removed = WorkspaceRegistry.loadSync(configPath).removeSync(ws.id)
console.log('remove ' + ws.id + ':', removed ? 'ok' : 'missing')

fs.rmSync(root, { recursive: true, force: true })
fs.rmSync(outside, { recursive: true, force: true })
