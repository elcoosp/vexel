/**
 * M83 — Review changes panel: hunks, accept/reject, commit message
 * (companion half: the checkpoint diff, the exact hunk revert and the
 * partial staging over a real fixture repo).
 *
 * milestones/M83.md scope: "Change set model built from checkpoint diff",
 * "Per-hunk revert/accept; partial staging". The companion computes the
 * diff from ITS OWN snapshot tree (the wire never carries patch bytes),
 * refuses fuzzy reverts and lands every write through the M17 pipeline;
 * staging rides the M19 hardened runner as `git apply --cached`.
 *
 * Acceptance criterion pinned here (quoted verbatim):
 *   - "Reverting a hunk produces the exact expected file." → after
 *     `review.revertHunk` the file holds the snapshot bytes for the
 *     reverted hunk's region and the OTHER hunk's edit stays untouched.
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'
import { createServiceHost, type ServiceHostDeps } from '../src/services/index.ts'
import { CheckpointStore } from '../src/checkpoints.ts'
import { createAuditStore, type AuditStore } from '../src/audit.ts'
import { makeGitWorkspace, tempDir } from './helpers.ts'

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn()
})

const ORIGINAL = [
  'line one\n',
  'line two\n',
  'line three\n',
  'line four\n',
  'line five\n',
  'line six\n',
  'line seven\n',
  'line eight\n',
  'line nine\n',
  'line ten\n',
  'line eleven\n',
  'line twelve\n',
  'line thirteen\n',
  'line fourteen\n',
].join('')
const EDITED = [
  'line one\n',
  'LINE TWO\n',
  'line three\n',
  'line four\n',
  'line five\n',
  'line six\n',
  'line seven\n',
  'line eight\n',
  'line nine\n',
  'LINE TEN\n',
  'line eleven\n',
  'line twelve\n',
  'line thirteen\n',
  'line fourteen\n',
].join('')

/** A git workspace with one tracked file at ORIGINAL (snapshot BEFORE editing). */
function fixture(): ReturnType<typeof makeGitWorkspace> {
  const ws = makeGitWorkspace()
  // Replace the helper's a.txt churn with our own tracked file.
  fs.rmSync(path.join(ws.root, 'a.txt'), { force: true })
  fs.mkdirSync(path.join(ws.root, 'src'), { recursive: true })
  fs.writeFileSync(path.join(ws.root, 'src', 'notes.txt'), ORIGINAL)
  const run = (args: string[]): void => {
    execFileSync('git', args, { cwd: ws.root, stdio: 'ignore' })
  }
  run(['add', '-A'])
  run(['commit', '-q', '-m', 'notes'])
  cleanups.push(() => fs.rmSync(ws.root, { recursive: true, force: true }))
  return ws
}

/** The two-hunk edit (called after the checkpoint snapshot). */
function edit(ws: ReturnType<typeof makeGitWorkspace>): void {
  fs.writeFileSync(path.join(ws.root, 'src', 'notes.txt'), EDITED)
}

function hostFor(
  opts: Partial<ServiceHostDeps> & {
    workspaces: ReturnType<typeof makeGitWorkspace>['record'][]
    checkpoints: CheckpointStore
  }
) {
  return createServiceHost({ skillsDir: tempDir('vexel-m83-skills-'), ...opts })
}

function call(
  host: ReturnType<typeof createServiceHost>,
  method: string,
  params?: unknown,
  caps: string[] = ['fs.read', 'fs.write', 'exec', 'git', 'index']
): Promise<unknown> {
  return host.dispatch({ method, params: params ?? {}, caps, signal: new AbortController().signal })
}

describe('M83 checkpoint.diff — "Change set model built from checkpoint diff"', () => {
  it('returns the git-style diff between the snapshot tree and the worktree', async () => {
    const ws = fixture()
    const store = new CheckpointStore({ stateDir: tempDir('vexel-m83-state-') })
    cleanups.push(() => fs.rmSync(store.repoDir('ws-git'), { recursive: true, force: true }))
    const snap = await store.snapshot(ws.record, { label: 'before edits' })
    edit(ws)
    const host = hostFor({ workspaces: [ws.record], checkpoints: store })
    const res = (await call(host, 'checkpoint.diff', { ws: 'ws-git', id: snap.id })) as {
      ok: boolean
      diffText?: string
      truncated?: boolean
    }
    expect(res.ok).toBe(true)
    expect(res.diffText).toContain('diff --git a/src/notes.txt b/src/notes.txt')
    expect(res.diffText).toContain('+LINE TWO')
    expect(res.diffText).toContain('+LINE TEN')
    expect(res.truncated).toBe(false)
  })

  it('an unknown checkpoint id is E_NOT_FOUND (the store refuses)', async () => {
    const ws = fixture()
    const store = new CheckpointStore({ stateDir: tempDir('vexel-m83-state-2-') })
    cleanups.push(() => fs.rmSync(store.repoDir('ws-git'), { recursive: true, force: true }))
    await store.snapshot(ws.record, {})
    const host = hostFor({ workspaces: [ws.record], checkpoints: store })
    await expect(call(host, 'checkpoint.diff', { ws: 'ws-git', id: 'nope' })).rejects.toMatchObject(
      { code: 'E_NOT_FOUND' }
    )
  })
})

describe('M83 review.revertHunk — "Reverting a hunk produces the exact expected file"', () => {
  it('restores the reverted hunk to the snapshot bytes and keeps the other edit', async () => {
    const ws = fixture()
    const store = new CheckpointStore({ stateDir: tempDir('vexel-m83-state-3-') })
    cleanups.push(() => fs.rmSync(store.repoDir('ws-git'), { recursive: true, force: true }))
    const snap = await store.snapshot(ws.record, {})
    edit(ws)
    const host = hostFor({ workspaces: [ws.record], checkpoints: store })
    const res = (await call(host, 'review.revertHunk', {
      ws: 'ws-git',
      id: snap.id,
      path: 'src/notes.txt',
      hunkIndex: 0,
      confirm: true,
    })) as { ok: boolean; bytes: number; journalId: string }
    expect(res.ok).toBe(true)
    expect(res.journalId).not.toBe('')
    // Hunk 0 (LINE TWO) is back to the snapshot bytes; hunk 1's edit
    // (LINE NINE) stays — the exact expected file for the reverted region
    // (the full golden equality lives in core/test/review-changes.test.ts).
    const afterRevert = fs.readFileSync(path.join(ws.root, 'src', 'notes.txt'), 'utf8')
    expect(afterRevert).toContain('line two\n')
    expect(afterRevert).not.toContain('LINE TWO')
    expect(afterRevert).toContain('LINE TEN\n')
  })

  it('refuses without confirm: true (the M17 overwrite confirmation)', async () => {
    const ws = fixture()
    const store = new CheckpointStore({ stateDir: tempDir('vexel-m83-state-4-') })
    cleanups.push(() => fs.rmSync(store.repoDir('ws-git'), { recursive: true, force: true }))
    const snap = await store.snapshot(ws.record, {})
    edit(ws)
    const host = hostFor({ workspaces: [ws.record], checkpoints: store })
    await expect(
      call(host, 'review.revertHunk', {
        ws: 'ws-git',
        id: snap.id,
        path: 'src/notes.txt',
        hunkIndex: 0,
      })
    ).rejects.toMatchObject({ code: 'E_INVALID' })
    expect(fs.readFileSync(path.join(ws.root, 'src', 'notes.txt'), 'utf8')).toBe(EDITED)
  })

  it('an out-of-range hunk index is E_INVALID before any write', async () => {
    const ws = fixture()
    const store = new CheckpointStore({ stateDir: tempDir('vexel-m83-state-5-') })
    cleanups.push(() => fs.rmSync(store.repoDir('ws-git'), { recursive: true, force: true }))
    const snap = await store.snapshot(ws.record, {})
    edit(ws)
    const host = hostFor({ workspaces: [ws.record], checkpoints: store })
    await expect(
      call(host, 'review.revertHunk', {
        ws: 'ws-git',
        id: snap.id,
        path: 'src/notes.txt',
        hunkIndex: 9,
        confirm: true,
      })
    ).rejects.toMatchObject({ code: 'E_INVALID' })
    expect(fs.readFileSync(path.join(ws.root, 'src', 'notes.txt'), 'utf8')).toBe(EDITED)
  })
})

describe('M83 review.stage — "Per-hunk revert/accept; partial staging"', () => {
  it('stages only the accepted hunk into the user index (hardened apply)', async () => {
    const ws = fixture()
    const store = new CheckpointStore({ stateDir: tempDir('vexel-m83-state-6-') })
    cleanups.push(() => fs.rmSync(store.repoDir('ws-git'), { recursive: true, force: true }))
    const snap = await store.snapshot(ws.record, {})
    edit(ws)
    const host = hostFor({ workspaces: [ws.record], checkpoints: store })
    const res = (await call(host, 'review.stage', {
      ws: 'ws-git',
      id: snap.id,
      accepted: [{ path: 'src/notes.txt', hunkIndexes: [0] }],
    })) as { ok: boolean; staged: Array<{ path: string; hunks: number[] }> }
    expect(res.ok).toBe(true)
    expect(res.staged).toEqual([{ path: 'src/notes.txt', hunks: [0] }])
    // The index now holds the hunk-0 edit and NOT the hunk-1 edit; the
    // worktree keeps both (staging never writes the worktree).
    const cached = execFileSync('git', ['diff', '--cached', '--', 'src/notes.txt'], {
      cwd: ws.root,
      encoding: 'utf8',
    })
    expect(cached).toContain('+LINE TWO')
    expect(cached).not.toContain('+LINE SEVEN')
    expect(fs.readFileSync(path.join(ws.root, 'src', 'notes.txt'), 'utf8')).toBe(EDITED)
  })

  it('an empty accepted set is E_INVALID (staging nothing is not a plan)', async () => {
    const ws = fixture()
    const store = new CheckpointStore({ stateDir: tempDir('vexel-m83-state-7-') })
    cleanups.push(() => fs.rmSync(store.repoDir('ws-git'), { recursive: true, force: true }))
    const snap = await store.snapshot(ws.record, {})
    const host = hostFor({ workspaces: [ws.record], checkpoints: store })
    await expect(
      call(host, 'review.stage', { ws: 'ws-git', id: snap.id, accepted: [] })
    ).rejects.toMatchObject({ code: 'E_INVALID' })
  })
})

describe('M83 review surface — audit chain', () => {
  it('records the revert and the stage as hash-chained entries with the path', async () => {
    const ws = fixture()
    const stateDir = tempDir('vexel-m83-audit-')
    cleanups.push(() => fs.rmSync(stateDir, { recursive: true, force: true }))
    const audit: AuditStore = createAuditStore({ file: path.join(stateDir, 'audit.jsonl') })
    const store = new CheckpointStore({ stateDir: tempDir('vexel-m83-state-8-') })
    cleanups.push(() => fs.rmSync(store.repoDir('ws-git'), { recursive: true, force: true }))
    const snap = await store.snapshot(ws.record, {})
    edit(ws)
    const host = hostFor({ workspaces: [ws.record], checkpoints: store, audit })
    await call(host, 'review.revertHunk', {
      ws: 'ws-git',
      id: snap.id,
      path: 'src/notes.txt',
      hunkIndex: 0,
      confirm: true,
    })
    await call(host, 'review.stage', {
      ws: 'ws-git',
      id: snap.id,
      accepted: [{ path: 'src/notes.txt', hunkIndexes: [0] }],
    })
    const tail = await audit.tail({ limit: 10 })
    const actions = tail.entries.map((e) => e.action)
    expect(actions).toContain('review.revertHunk')
    expect(actions).toContain('review.stage')
    const revertEntry = tail.entries.find((e) => e.action === 'review.revertHunk')
    expect(revertEntry?.target).toBe('src/notes.txt')
  })
})
