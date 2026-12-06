/**
 * M17 example — the safe write pipeline: plan → preview → confirm → undo.
 *
 * Builds a WritePlan for a file that already exists (the core verdict
 * engine the bridge and FS-Access share), shows the unified diff the
 * drawer previews, applies the write atomically through the bridge
 * pipeline (temp + fsync + rename, journaled) and rolls it back with
 * one-step undo — bytes exactly.
 *
 * Run: node examples/safe-write.mts
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { makeWritePlan, unifiedDiff, validateWritePlan } from '../packages/core/src/index.ts'
import { FsGuard, WorkspaceRegistry } from '../packages/bridge/src/v2/workspaces.ts'
import { WritePipeline } from '../packages/bridge/src/v2/write-pipeline.ts'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-safe-write-'))
const projectDir = path.join(root, 'demo-project')
fs.mkdirSync(projectDir, { recursive: true })
fs.writeFileSync(
  path.join(projectDir, 'app.ts'),
  'const version = 1\nexport function app() {\n  return 1\n}\n'
)

// Register the workspace (as `vexel-bridge add <dir> demo` would).
const ws = WorkspaceRegistry.addSync(
  { configPath: path.join(root, 'workspaces.json') },
  projectDir,
  'demo'
)
const guard = new FsGuard({ workspaces: [ws] })
const pipeline = new WritePipeline({ guard })

// 1. Plan an overwrite — the pure verdict, identical on every transport.
const after = 'const version = 2\nexport function app() {\n  return 2\n}\n'
const before = fs.readFileSync(path.join(ws.path, 'app.ts'), 'utf8')
const plan = makeWritePlan('app.ts', after, before)
const verdict = validateWritePlan(plan, {})
console.log('verdict:', verdict.verdict, '—', verdict.reasons.join('; '))

// 2. The preview the save drawer shows.
console.log('\n' + unifiedDiff(before, after, { fromLabel: 'a/app.ts', toLabel: 'b/app.ts' }))

// 3. The bridge pipeline: needs-confirm (file untouched) → confirm (atomic + journal).
const outcome = await pipeline.plan(ws.id, 'app.ts', after)
if (outcome.verdict !== 'needs-confirm') throw new Error('expected needs-confirm')
console.log(
  '\nfile untouched:',
  fs.readFileSync(path.join(ws.path, 'app.ts'), 'utf8').includes('version = 1')
)
const applied = await pipeline.confirm(outcome.planId)
if (!applied.ok) throw new Error(applied.reason)
console.log('applied: bytes =', applied.bytes, 'journal =', applied.journalId)

// 4. One-step undo restores the previous bytes exactly.
const undone = await pipeline.undo(ws.id, applied.journalId)
console.log('undo:', undone.ok ? undone.restored : undone.reason)
const restored = fs.readFileSync(path.join(ws.path, 'app.ts'), 'utf8')
console.log('bytes exactly restored:', restored === before)

fs.rmSync(root, { recursive: true, force: true })
