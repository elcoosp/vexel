/**
 * M21 (milestones/M21.md) bench — the fs-host op envelope overhead.
 *
 * The fs-host moves folder I/O behind a message roundtrip (content →
 * background → fs-host document → core). This gate pins the part Vexel
 * controls: the core's op path itself (status/list/read over fake handles)
 * must stay far below the catalogue budgets, so the added hop — not the
 * implementation — is the only cost the palette ever feels.
 */
import { performance } from 'node:perf_hooks'
import { createFsHostCore, type FsHostDirHandle, type FsHostPorts } from '../src/fs-host/core.ts'

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))
  return sorted[idx]
}

type FakeChild = FsHostDirHandle | FakeFile

interface FakeFile {
  kind: 'file'
  name: string
  getFile: () => Promise<{ size: number; text: () => Promise<string> }>
  createWritable: () => Promise<{ write(s: string): Promise<void>; close(): Promise<void> }>
}

function fakeDir(name: string, children: Map<string, FakeChild>): FsHostDirHandle {
  return {
    name,
    kind: 'directory',
    async getDirectoryHandle(child: string) {
      const next = children.get(child)
      if (next && next.kind === 'directory') return next
      throw new Error('not found: ' + child)
    },
    async getFileHandle(child: string) {
      const next = children.get(child)
      if (next && next.kind === 'file') return next
      throw new Error('not found: ' + child)
    },
    async *values() {
      for (const child of children.values()) yield child
    },
  }
}

function fakeFile(name: string): FakeFile {
  const filler = '// generated module: keeps the read path honest with real bytes\n'
  const text = filler + 'export const value = 1\n'.repeat(40)
  return {
    kind: 'file',
    name,
    getFile: async () => ({ size: text.length, text: async () => text }),
    createWritable: async () => {
      return {
        write: async () => undefined,
        close: async () => undefined,
      }
    },
  }
}

// A realistic fake tree: 8 folders × 12 files, like a small workspace.
function buildWorkspace(): FsHostDirHandle {
  const root = new Map<string, FakeChild>()
  for (let d = 0; d < 8; d++) {
    const dirChildren = new Map<string, FakeChild>()
    for (let f = 0; f < 12; f++) {
      dirChildren.set('mod' + f + '.ts', fakeFile('mod' + f + '.ts'))
    }
    root.set('dir' + d, fakeDir('dir' + d, dirChildren))
  }
  return fakeDir('bench-project', root)
}

let stored: FsHostDirHandle | null = buildWorkspace()
const ports: FsHostPorts = {
  handleStore: {
    get: async () => stored,
    set: async (h) => {
      stored = h
    },
    clear: async () => {
      stored = null
    },
  },
  picker: { supported: () => true, pick: async () => stored },
  permissions: {
    query: async () => 'granted',
    request: async () => 'granted',
  },
}
const core = createFsHostCore(ports)

// Warm-up.
for (let i = 0; i < 100; i++) {
  await core.status()
  await core.list('')
}

const statusTimings: number[] = []
for (let i = 0; i < 1000; i++) {
  const t0 = performance.now()
  await core.status()
  statusTimings.push(performance.now() - t0)
}
statusTimings.sort((a, b) => a - b)

const listTimings: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = performance.now()
  await core.list('dir' + (i % 8))
  listTimings.push(performance.now() - t0)
}
listTimings.sort((a, b) => a - b)

const readTimings: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = performance.now()
  await core.read('dir' + (i % 8) + '/mod' + (i % 12) + '.ts')
  readTimings.push(performance.now() - t0)
}
readTimings.sort((a, b) => a - b)

const budget = 0.5
const sP95 = percentile(statusTimings, 95)
const lP95 = percentile(listTimings, 95)
const rP95 = percentile(readTimings, 95)
console.log('M21 fs-host bench (fake handles):')
console.log('  status p95:', sP95.toFixed(4), 'ms')
console.log('  list p95:', lP95.toFixed(4), 'ms')
console.log('  read p95:', rP95.toFixed(4), 'ms (budget <= ' + budget + ' ms)')
const ok = sP95 <= budget && lP95 <= budget && rP95 <= budget
console.log(ok ? 'BUDGET OK' : 'BUDGET FAIL')
process.exit(ok ? 0 : 1)
