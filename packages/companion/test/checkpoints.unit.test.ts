/**
 * M81 — checkpoints: shadow-git snapshots and one-click rollback
 * (companion half: the real git plumbing).
 *
 * milestones/M81.md acceptance pinned here:
 *   - "Restore returns the exact prior bytes for all included files" —
 *     the snapshot → edit → restore round trip is byte-identical.
 *   - "User `.git` untouched (test)" — a workspace with its own git repo
 *     keeps `.git` byte-identical across snapshot + restore.
 *   - Interop: "never touch the user's `.git`" — the shadow repo lives in
 *     the companion state dir, `core.worktree` points at the workspace.
 *   - Retention/pin semantics ride the core decision table.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import { CheckpointStore } from '../src/checkpoints.ts'
import { makeGitWorkspace } from './helpers.ts'
import type { WorkspaceRecord } from '@vexel/core'

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn()
})

function stateDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-checkpoints-state-'))
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function wsDir(): { root: string; record: WorkspaceRecord } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-checkpoints-ws-'))
  cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }))
  return { root, record: { id: 'ws-ck', name: 'ckfixture', path: root } }
}

/** Recursive byte hash of a directory tree (names + contents). */
function hashTree(root: string): string {
  const hash = createHash('sha256')
  const walk = (dir: string, rel: string): void => {
    const entries = fs
      .readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      const relPath = rel === '' ? entry.name : rel + '/' + entry.name
      if (entry.isDirectory()) walk(path.join(dir, entry.name), relPath)
      else {
        hash.update(relPath + '\0')
        hash.update(fs.readFileSync(path.join(dir, entry.name)))
        hash.update('\0\0')
      }
    }
  }
  walk(root, '')
  return hash.digest('hex')
}

describe('M81 CheckpointStore — snapshot → restore exact bytes', () => {
  it('restores the exact prior bytes for all included files', async () => {
    const ws = wsDir()
    const store = new CheckpointStore({ stateDir: stateDir() })
    fs.writeFileSync(path.join(ws.root, 'a.txt'), 'version one\n')
    fs.mkdirSync(path.join(ws.root, 'nested'))
    fs.writeFileSync(path.join(ws.root, 'nested', 'b.txt'), 'nested version one\n')
    const first = await store.snapshot(ws.record, { label: 'v1' })
    expect(first.files).toBe(2)
    expect(first.auto).toBeUndefined()

    // Mutate everything: edit, add, and a file that must NOT come back.
    fs.writeFileSync(path.join(ws.root, 'a.txt'), 'version two\n')
    fs.writeFileSync(path.join(ws.root, 'nested', 'b.txt'), 'nested version two\n')
    fs.writeFileSync(path.join(ws.root, 'c-later.txt'), 'created after the snapshot\n')
    const second = await store.snapshot(ws.record, { label: 'v2' })
    expect(second.files).toBe(3)

    const restore = await store.restore(ws.record, first.id)
    expect(restore.plan.mode).toBe('full')
    expect(restore.restored).toBe(2)
    expect(fs.readFileSync(path.join(ws.root, 'a.txt'), 'utf8')).toBe('version one\n')
    expect(fs.readFileSync(path.join(ws.root, 'nested', 'b.txt'), 'utf8')).toBe(
      'nested version one\n'
    )
    // The newer file is reported left in place, never silently deleted.
    expect(restore.leftInPlace).toContain('c-later.txt')
    expect(fs.existsSync(path.join(ws.root, 'c-later.txt'))).toBe(true)
  })

  it('restores a single file (per-file rollback)', async () => {
    const ws = wsDir()
    const store = new CheckpointStore({ stateDir: stateDir() })
    fs.writeFileSync(path.join(ws.root, 'a.txt'), 'v1\n')
    fs.writeFileSync(path.join(ws.root, 'b.txt'), 'b1\n')
    const snap = await store.snapshot(ws.record)
    fs.writeFileSync(path.join(ws.root, 'a.txt'), 'v2\n')
    fs.writeFileSync(path.join(ws.root, 'b.txt'), 'b2\n')
    const restore = await store.restore(ws.record, snap.id, { paths: ['a.txt'] })
    expect(restore.plan.mode).toBe('files')
    expect(restore.restored).toBe(1)
    expect(fs.readFileSync(path.join(ws.root, 'a.txt'), 'utf8')).toBe('v1\n')
    expect(fs.readFileSync(path.join(ws.root, 'b.txt'), 'utf8')).toBe('b2\n')
  })

  it('a dryRun plans without writing any bytes', async () => {
    const ws = wsDir()
    const store = new CheckpointStore({ stateDir: stateDir() })
    fs.writeFileSync(path.join(ws.root, 'a.txt'), 'v1\n')
    const snap = await store.snapshot(ws.record)
    fs.writeFileSync(path.join(ws.root, 'a.txt'), 'v2\n')
    const preview = await store.restore(ws.record, snap.id, { dryRun: true })
    expect(preview.plan.mode).toBe('full')
    expect(preview.restored).toBe(0)
    expect(fs.readFileSync(path.join(ws.root, 'a.txt'), 'utf8')).toBe('v2\n')
  })

  it('an unknown checkpoint id is a stable E_NOT_FOUND', async () => {
    const ws = wsDir()
    const store = new CheckpointStore({ stateDir: stateDir() })
    await expect(store.restore(ws.record, 'nope')).rejects.toMatchObject({ code: 'E_NOT_FOUND' })
  })
})

describe('M81 CheckpointStore — interop and the timeline', () => {
  it("never touches the user's .git across snapshot + restore", async () => {
    const git = makeGitWorkspace()
    cleanups.push(() => fs.rmSync(git.root, { recursive: true, force: true }))
    const before = hashTree(path.join(git.root, '.git'))
    const store = new CheckpointStore({ stateDir: stateDir() })
    const snap = await store.snapshot(git.record, { label: 'over a real repo' })
    // The .git internals are NOT part of the snapshot content.
    expect(snap.files).toBe(1) // a.txt only (repo internals never ride along)
    fs.writeFileSync(path.join(git.root, 'a.txt'), 'overwritten after the snapshot\n')
    await store.restore(git.record, snap.id)
    // Restore returns the snapshot's exact bytes (the worktree state the
    // snapshot captured — the file's uncommitted content at that moment).
    expect(fs.readFileSync(path.join(git.root, 'a.txt'), 'utf8')).toBe(
      'committed line\nmodified line\n'
    )
    expect(hashTree(path.join(git.root, '.git'))).toBe(before)
  })

  it('lists newest-first with labels and auto flags', async () => {
    const ws = wsDir()
    const store = new CheckpointStore({ stateDir: stateDir() })
    fs.writeFileSync(path.join(ws.root, 'a.txt'), '1\n')
    await store.snapshot(ws.record, { label: 'manual' })
    await store.snapshot(ws.record, { auto: true, label: 'pre-run' })
    const entries = await store.list(ws.record)
    expect(entries.length).toBe(2)
    expect(entries[0]?.label).toBe('pre-run')
    expect(entries[0]?.auto).toBe(true)
    expect(entries[1]?.label).toBe('manual')
    expect((entries[0]?.ts ?? 0) >= (entries[1]?.ts ?? 1)).toBe(true)
  })

  it('prunes by the retention budget and keeps pinned entries', async () => {
    const ws = wsDir()
    const dir = stateDir()
    const store = new CheckpointStore({ stateDir: dir })
    fs.writeFileSync(path.join(ws.root, 'a.txt'), '1\n')
    const first = await store.snapshot(ws.record, { label: 'keep me' })
    // Pin the first entry, then age five more so the budget governs.
    await store.prune(ws.record, { pin: [first.id] })
    const now = Date.now()
    for (let i = 0; i < 5; i++) {
      fs.writeFileSync(path.join(ws.root, 'a.txt'), 'v' + String(i) + '\n')
      const snap = await store.snapshot(ws.record, { label: 'e' + String(i) })
      const manifestPath = store.manifestPath(ws.record)
      const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Array<{
        id: string
        ts: number
      }>
      const row = raw.find((r) => r.id === snap.id)
      if (row) row.ts = now - (i + 2) * 24 * 60 * 60 * 1000
      fs.writeFileSync(manifestPath, JSON.stringify(raw))
    }
    const prune = await store.prune(ws.record, { maxCount: 2, maxAgeDays: 10 })
    expect(prune.keep.some((e) => e.id === first.id && e.pinned === true)).toBe(true)
    expect(prune.dropped.length).toBeGreaterThanOrEqual(3)
    const after = await store.list(ws.record)
    expect(after.length).toBe(prune.keep.length)
    // A pruned snapshot no longer restores.
    const dropped = prune.dropped[0]
    if (dropped !== undefined) {
      await expect(store.restore(ws.record, dropped.id)).rejects.toMatchObject({
        code: 'E_NOT_FOUND',
      })
    }
  })

  it('excludes oversized files from the snapshot by the size cap', async () => {
    const ws = wsDir()
    const store = new CheckpointStore({ stateDir: stateDir(), maxFileBytes: 100 })
    fs.writeFileSync(path.join(ws.root, 'small.txt'), 'tiny\n')
    fs.writeFileSync(path.join(ws.root, 'big.bin'), 'x'.repeat(500))
    const snap = await store.snapshot(ws.record)
    expect(snap.files).toBe(1)
    expect(snap.bytes).toBe(5) // 'tiny\n'
    await store.restore(ws.record, snap.id)
    // The excluded binary was never a checkpoint fact — it stays untouched.
    expect(fs.readFileSync(path.join(ws.root, 'big.bin'), 'utf8').length).toBe(500)
  })

  it('exposes the state dir and manifest path (doctor/CLI seams)', () => {
    const dir = stateDir()
    const store = new CheckpointStore({ stateDir: dir })
    expect(store.stateDir).toBe(dir)
    expect(store.manifestPath({ id: 'ws-ck', name: 'n', path: '/tmp/x' })).toContain(
      path.join('checkpoints', 'ws-ck')
    )
  })
})
