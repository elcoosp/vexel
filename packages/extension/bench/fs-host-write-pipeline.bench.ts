/**
 * M17 (milestones/M17.md) bench — the FS-Access write pipeline envelope.
 *
 *   "Same pipeline for FS Access (permission-aware) and bridge."
 *
 * The pipeline adds a before-read, the verdict, a journal record and the
 * swap write to every save. It runs once per user action (ADR 0010's
 * consequence), so the gate keeps the whole plan→confirm→undo journey far
 * below the catalogue's 15 s budget: a p95 in the low milliseconds means
 * the pipeline's cost is invisible behind the message roundtrip the save
 * already pays.
 */
import { performance } from 'node:perf_hooks'
import type { FsHostDirHandle } from '../src/fs-host/core.ts'
import { createFsWritePipeline, memoryJournalStore } from '../src/fs-host/write-pipeline.ts'

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))
  return sorted[idx]
}

interface FakeFile {
  kind: 'file'
  name: string
  getFile: () => Promise<{ size: number; text: () => Promise<string> }>
  createWritable: () => Promise<{ write(s: string): Promise<void>; close(): Promise<void> }>
}

/** The bytes live in a state box: the handle reflects the current file. */
function fakeFile(name: string, content: string): FakeFile {
  const state = { text: content }
  const handle: FakeFile = {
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
          state.text = buf
        },
      }
    },
  }
  return handle
}

function buildWorkspace(): FsHostDirHandle {
  const files = new Map<string, FakeChild>()
  const root: FsHostDirHandle = {
    name: 'demo-project',
    kind: 'directory',
    async getDirectoryHandle() {
      throw new DOMException('The object was not found.', 'NotFoundError')
    },
    async getFileHandle(name: string, opts?: { create?: boolean }) {
      const next = files.get(name)
      if (next && next.kind === 'file') return next
      if (opts?.create) {
        const made = fakeFile(name, '')
        files.set(name, made)
        return made
      }
      throw new DOMException('The object was not found.', 'NotFoundError')
    },
    async removeEntry(name: string) {
      if (!files.delete(name)) {
        throw new DOMException('The object was not found.', 'NotFoundError')
      }
    },
    async *values() {
      for (const file of files.values()) yield file
    },
  }
  // The pre-existing module the overwrite flow replays against.
  files.set('app.ts', fakeFile('app.ts', '// generated module: the M17 pipeline overwrites this\n'))
  return root
}

type FakeChild = FsHostDirHandle | FakeFile

const root = buildWorkspace()
const pipeline = createFsWritePipeline({
  connected: async () => ({ ok: true, handle: root }),
  journalStore: memoryJournalStore(),
})

// Warm-up: one full journey per path.
for (let i = 0; i < 20; i++) {
  const created = await pipeline.plan('gen-' + i + '.ts', 'export const v = ' + i + '\n', {})
  if (created.verdict === 'allow') await pipeline.undo(created.journalId)
  const overwrite = await pipeline.plan('app.ts', 'export const v = ' + i + '\n', {})
  if (overwrite.verdict === 'needs-confirm') {
    const applied = await pipeline.confirm(overwrite.planId)
    if (applied.ok) await pipeline.undo(applied.journalId)
  }
}

const createTimings: number[] = []
const previewTimings: number[] = []
const confirmTimings: number[] = []
const undoTimings: number[] = []

for (let i = 0; i < 300; i++) {
  const body = 'export const value = ' + i + '\n' + '// generated module line\n'.repeat(8)
  let t0 = performance.now()
  const created = await pipeline.plan('gen-' + (i % 16) + '.ts', body, {})
  createTimings.push(performance.now() - t0)
  if (created.verdict === 'allow') {
    t0 = performance.now()
    await pipeline.undo(created.journalId)
    undoTimings.push(performance.now() - t0)
  }
  t0 = performance.now()
  const overwrite = await pipeline.plan('app.ts', body, {})
  previewTimings.push(performance.now() - t0)
  if (overwrite.verdict === 'needs-confirm') {
    t0 = performance.now()
    const applied = await pipeline.confirm(overwrite.planId)
    confirmTimings.push(performance.now() - t0)
    if (applied.ok) {
      t0 = performance.now()
      await pipeline.undo(applied.journalId)
      undoTimings.push(performance.now() - t0)
    }
  }
}

createTimings.sort((a, b) => a - b)
previewTimings.sort((a, b) => a - b)
confirmTimings.sort((a, b) => a - b)
undoTimings.sort((a, b) => a - b)

const budget = 2
const cP95 = percentile(createTimings, 95)
const pP95 = percentile(previewTimings, 95)
const kP95 = percentile(confirmTimings, 95)
const uP95 = percentile(undoTimings, 95)
console.log('M17 fs-host write-pipeline bench (fake handles):')
console.log('  plan(create) p95:', cP95.toFixed(4), 'ms')
console.log('  plan(overwrite preview) p95:', pP95.toFixed(4), 'ms')
console.log('  confirm p95:', kP95.toFixed(4), 'ms')
console.log('  undo p95:', uP95.toFixed(4), 'ms (budget <= ' + budget + ' ms per op)')
const ok = cP95 <= budget && pP95 <= budget && kP95 <= budget && uP95 <= budget
console.log(ok ? 'BUDGET OK' : 'BUDGET FAIL')
process.exit(ok ? 0 : 1)
