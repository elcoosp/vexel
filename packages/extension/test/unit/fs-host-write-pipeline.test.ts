/**
 * M17 (milestones/M17.md) — the FS-Access half of the safe write pipeline.
 *
 *   "Same pipeline for FS Access (permission-aware) and bridge."
 *   Acceptance: "Overwriting an existing file always shows a diff and
 *   requires confirmation." / "Undo restores bytes exactly."
 *   Test plan: "Property: write-then-undo identity."
 *
 * The bridge half (packages/bridge/src/v2/write-pipeline.ts) answers plan →
 * confirm → undo with a journaled 50 MB ring. This pins the SAME shape on
 * the fs-host transport (ADR 0010: "a browser-side journal (extension
 * storage) for the zero-server mode remains open work"):
 *
 * - an overwrite of an existing local file answers needs-confirm with the
 *   unified diff and touches NOTHING until confirm(planId);
 * - creates apply immediately and are journaled for undo;
 * - a policy denial never writes, on this transport either;
 * - permission failures are TYPED (code 'permission'), never the generic
 *   'gone' catch-all;
 * - a failed target write rolls the journal entry back and leaves the old
 *   bytes;
 * - the journal ring evicts the oldest entries beyond its cap.
 *
 * Everything runs against fake handles — the exact code the offscreen
 * fs-host document runs, per the M21 test convention.
 */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import type { FsHostDirHandle } from '../../src/fs-host/core'
import type { FsJournalEntry, FsJournalStore } from '../../src/fs-host/write-pipeline'
import { createFsWritePipeline } from '../../src/fs-host/write-pipeline'

type FakeChild = FsHostDirHandle | FakeFile

interface FakeFile {
  kind: 'file'
  name: string
  getFile: () => Promise<{ size: number; text: () => Promise<string> }>
  createWritable: () => Promise<{ write(s: string): Promise<void>; close(): Promise<void> }>
}

/** In-memory fake directory handle with the FSA structural subset + removeEntry. */
function fakeDir(
  name: string,
  children: Map<string, FakeChild>,
  opts: { permission?: 'granted' | 'prompt' | 'denied' } = {}
): FsHostDirHandle {
  const perm = opts.permission ?? 'granted'
  return {
    name,
    kind: 'directory',
    async queryPermission() {
      return perm
    },
    async requestPermission() {
      return perm === 'denied' ? 'denied' : 'granted'
    },
    async getDirectoryHandle(child: string, create?: { create?: boolean }) {
      const next = children.get(child)
      if (next && next.kind === 'directory') return next
      if (create?.create) {
        const made = fakeDir(child, new Map())
        children.set(child, made)
        return made
      }
      throw new DOMException('The object was not found.', 'NotFoundError')
    },
    async getFileHandle(child: string, create?: { create?: boolean }) {
      const next = children.get(child)
      if (next && next.kind === 'file') return next
      if (create?.create) {
        const made = fakeFile(child, '', children)
        children.set(child, made)
        return made
      }
      throw new DOMException('The object was not found.', 'NotFoundError')
    },
    async removeEntry(child: string) {
      if (!children.delete(child)) {
        throw new DOMException('The object was not found.', 'NotFoundError')
      }
    },
    async *values() {
      for (const child of children.values()) yield child
    },
  }
}

function fakeFile(
  name: string,
  content: string,
  into?: Map<string, FakeChild>,
  opts: { closeFails?: boolean } = {}
): FakeFile {
  // The bytes live in a state box: like the real File System Access API,
  // the SAME handle reflects the current file after each swap write
  // (createWritable is a platform swap file; close publishes the bytes).
  const state = { text: content }
  return {
    kind: 'file',
    name,
    getFile: async () => ({ size: state.text.length, text: async () => state.text }),
    createWritable: async () => {
      let buf = ''
      return {
        write: async (s: string) => {
          buf += s
        },
        close: async () => {
          if (opts.closeFails) {
            throw new DOMException('Quota reached, swap write failed.', 'InvalidStateError')
          }
          state.text = buf
        },
      }
    },
  }
}

function makeTree(): { children: Map<string, FakeChild> } {
  const children: Map<string, FakeChild> = new Map()
  // Initial files are wired to the map they live in, so a swap write
  // replaces the fake (the same semantics as handle-created files).
  children.set('app.ts', fakeFile('app.ts', 'const version = 1\n', children))
  children.set('README.md', fakeFile('README.md', '# demo\n', children))
  return { children }
}

function memoryStore(): FsJournalStore & { entries: Map<string, FsJournalEntry> } {
  const entries = new Map<string, FsJournalEntry>()
  return {
    entries,
    async get(id: string) {
      return entries.get(id) ?? null
    },
    async put(entry: FsJournalEntry) {
      entries.set(entry.id, entry)
    },
    async remove(id: string) {
      entries.delete(id)
    },
    async all() {
      return [...entries.values()]
    },
  }
}

interface PipelineFixture {
  children: Map<string, FakeChild>
  store: ReturnType<typeof memoryStore>
  pipeline: ReturnType<typeof createFsWritePipeline>
}

function makePipeline(opts: {
  permission?: 'granted' | 'prompt' | 'denied'
  journalMaxBytes?: number
  ttlMs?: number
  now?: () => number
}): PipelineFixture {
  const { children } = makeTree()
  const root = fakeDir('demo-project', children, { permission: opts.permission })
  const store = memoryStore()
  const pipeline = createFsWritePipeline({
    connected: async () => {
      if ((opts.permission ?? 'granted') !== 'granted') {
        return { ok: false, code: 'permission' as const }
      }
      return { ok: true, handle: root }
    },
    journalStore: store,
    journalMaxBytes: opts.journalMaxBytes,
    ttlMs: opts.ttlMs,
    now: opts.now,
  })
  return { children, store, pipeline }
}

describe('M17 — the FS-Access write pipeline (same shape as the bridge)', () => {
  it('an overwrite answers needs-confirm with the unified diff and touches NOTHING until confirm', async () => {
    const { children, pipeline } = makePipeline({})
    const after = 'const version = 2\n'
    const outcome = await pipeline.plan('app.ts', after, {})
    if (outcome.verdict !== 'needs-confirm') {
      throw new Error('expected needs-confirm: ' + JSON.stringify(outcome))
    }
    expect(outcome.mode).toBe('overwrite')
    expect(outcome.planId).toBeTruthy()
    expect(outcome.diff).toContain('a/app.ts')
    expect(outcome.diff).toContain('b/app.ts')
    expect(outcome.diff).toContain('-const version = 1')
    expect(outcome.diff).toContain('+const version = 2')
    // The file must be byte-identical until the user confirms.
    const file = children.get('app.ts') as FakeFile
    expect(await (await file.getFile()).text()).toBe('const version = 1\n')
  })

  it('confirm(planId) applies the overwrite and undo(journalId) restores the previous bytes exactly', async () => {
    const { children, pipeline } = makePipeline({})
    const outcome = await pipeline.plan('app.ts', 'const version = 2\n', {})
    if (outcome.verdict !== 'needs-confirm') throw new Error('expected needs-confirm')
    const applied = await pipeline.confirm(outcome.planId)
    if (!applied.ok) throw new Error(applied.error)
    expect(applied.journalId).toBeTruthy()
    const file = children.get('app.ts') as FakeFile
    expect(await (await file.getFile()).text()).toBe('const version = 2\n')
    const undone = await pipeline.undo(applied.journalId)
    if (!undone.ok) throw new Error(undone.error)
    expect(undone.restored).toBe('previous')
    expect(await (await file.getFile()).text()).toBe('const version = 1\n')
    // The consumed entry is gone — a second undo answers unknown.
    expect(await pipeline.undo(applied.journalId)).toMatchObject({ ok: false })
  })

  it('a CREATE applies immediately, is journaled, and its undo removes the created file', async () => {
    const { children, pipeline } = makePipeline({})
    const outcome = await pipeline.plan('src/new.ts', 'export const fresh = 1\n', {})
    if (outcome.verdict !== 'allow') {
      throw new Error('expected allow: ' + JSON.stringify(outcome))
    }
    expect(outcome.journalId).toBeTruthy()
    expect(outcome.bytes).toBe('export const fresh = 1\n'.length)
    const dir = children.get('src') as FsHostDirHandle
    const created = await dir.getFileHandle('new.ts')
    expect(await (await created.getFile()).text()).toBe('export const fresh = 1\n')
    const undone = await pipeline.undo(outcome.journalId)
    if (!undone.ok) throw new Error(undone.error)
    expect(undone.restored).toBe('deleted')
    await expect(dir.getFileHandle('new.ts')).rejects.toThrow()
  })

  it('a policy denial never writes, on this transport either — reasons carried', async () => {
    const { children, pipeline } = makePipeline({})
    const outcome = await pipeline.plan('app.ts', 'nope\n', { readonly: true })
    expect(outcome.verdict).toBe('deny')
    if (outcome.verdict !== 'deny') return
    expect(outcome.reasons.join(' ')).toContain('readonly')
    const file = children.get('app.ts') as FakeFile
    expect(await (await file.getFile()).text()).toBe('const version = 1\n')
    const deniedPath = await pipeline.plan('.git/hooks/pre-commit', 'x', {})
    expect(deniedPath.verdict).toBe('deny')
  })

  it('a revoked folder is TYPED: the plan answers a permission denial — never the generic gone', async () => {
    const { pipeline } = makePipeline({ permission: 'denied' })
    const outcome = await pipeline.plan('app.ts', 'x\n', {})
    expect(outcome.verdict).toBe('deny')
    if (outcome.verdict !== 'deny') return
    expect(outcome.reasons.join(' ')).toMatch(/permission/i)
  })

  it('a NotAllowedError on the create write is typed permission and rolls the journal back', async () => {
    const { children } = makeTree()
    const root = fakeDir('demo-project', children)
    const store = memoryStore()
    // A fresh path whose swap write the handle layer refuses (the OS denied
    // the write for this file — a real NotAllowedError, not a policy deny).
    const originalGet = root.getFileHandle.bind(root)
    root.getFileHandle = async (name: string, opts?: { create?: boolean }) => {
      if (opts?.create && name === 'locked.ts') {
        throw new DOMException('Permission denied by the handle.', 'NotAllowedError')
      }
      return originalGet(name, opts)
    }
    const pipeline = createFsWritePipeline({
      connected: async () => ({ ok: true, handle: root }),
      journalStore: store,
    })
    await expect(pipeline.plan('locked.ts', 'x\n', {})).rejects.toMatchObject({
      code: 'permission',
    })
    // The journal carries no orphan entry for the failed write.
    expect(await store.all()).toHaveLength(0)
  })

  it('a failed target write leaves the old bytes and rolls the journal back (crash injection)', async () => {
    const { children, store, pipeline } = makePipeline({})
    const outcome = await pipeline.plan('app.ts', 'const version = 2\n', {})
    if (outcome.verdict !== 'needs-confirm') throw new Error('expected needs-confirm')
    // Swap the handle for one whose swap write fails at close.
    children.set(
      'app.ts',
      fakeFile('app.ts', 'const version = 1\n', children, { closeFails: true })
    )
    const applied = await pipeline.confirm(outcome.planId)
    expect(applied.ok).toBe(false)
    if (applied.ok) return
    expect(applied.error).toBeTruthy()
    const file = children.get('app.ts') as FakeFile
    expect(await (await file.getFile()).text()).toBe('const version = 1\n')
    expect(await store.all()).toHaveLength(0)
  })

  it('an expired plan answers unknown (10-minute TTL, injectable)', async () => {
    let clock = 1_000_000
    const { pipeline } = makePipeline({ now: () => clock, ttlMs: 600_000 })
    const outcome = await pipeline.plan('app.ts', 'v2\n', {})
    if (outcome.verdict !== 'needs-confirm') throw new Error('expected needs-confirm')
    clock += 600_001
    const applied = await pipeline.confirm(outcome.planId)
    expect(applied.ok).toBe(false)
    if (applied.ok) return
    expect(applied.error).toMatch(/unknown or expired/)
  })

  it('the journal ring evicts the oldest entries beyond the cap (current entry kept)', async () => {
    let clock = 0
    const { pipeline, store } = makePipeline({ journalMaxBytes: 60, now: () => clock })
    const ids: string[] = []
    // Three 50-byte creates over a 60-byte ring: only the newest survives.
    for (let i = 0; i < 3; i++) {
      clock += 1
      const outcome = await pipeline.plan('gen-' + i + '.txt', 'x'.repeat(50), {})
      if (outcome.verdict !== 'allow') throw new Error('expected allow')
      ids.push(outcome.journalId)
    }
    const remaining = await store.all()
    expect(remaining.map((entry) => entry.id)).toEqual([ids[2]])
    expect(await pipeline.undo(ids[0]!)).toMatchObject({ ok: false })
    expect(await pipeline.undo(ids[2]!)).toMatchObject({ ok: true })
  })

  it('property: write-then-undo identity over random content (M17 test plan)', async () => {
    await fc.assert(
      fc.asyncProperty(fc.string({ minLength: 0, maxLength: 400 }), async (content) => {
        const { children, pipeline } = makePipeline({})
        const after = content + '\n// new\n'
        const outcome = await pipeline.plan('app.ts', after, {})
        if (outcome.verdict === 'needs-confirm') {
          const applied = await pipeline.confirm(outcome.planId)
          if (!applied.ok) throw new Error(applied.error)
          const undone = await pipeline.undo(applied.journalId)
          if (!undone.ok) throw new Error(undone.error)
          const file = children.get('app.ts') as FakeFile
          expect(await (await file.getFile()).text()).toBe('const version = 1\n')
        } else if (outcome.verdict === 'allow') {
          const undone = await pipeline.undo(outcome.journalId)
          if (!undone.ok) throw new Error(undone.error)
          expect(undone.restored).toBe('deleted')
        } else {
          throw new Error('unexpected deny: ' + outcome.reasons.join('; '))
        }
      }),
      { numRuns: 25 }
    )
  })
})
