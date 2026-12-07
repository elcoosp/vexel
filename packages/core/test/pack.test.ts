import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { orderPackCandidates, planFolderPack, type PackIo } from '../src/pack'
import { estimateTokens } from '../src/tokens'
import { DEFAULT_IGNORED_DIRS } from '../src/ignore'

/**
 * M1 (milestones/M1.md) — core/pack acceptance tests:
 *   "Add core/pack.ts: pure planner that takes a file listing + stat provider
 *    + reader and returns the packed document and token estimate (I/O injected,
 *    so Node and File System Access API share it)."
 *   "Parity test: identical fixture → identical pack output across Node-FS
 *    and a fake FS-Access adapter."
 */

const fixtureFiles: Record<string, string> = {
  'src/index.ts': 'export const one = 1\n',
  'src/util.py': 'def add(a, b):\n    return a + b\n',
  'docs/readme.md': '# Docs\n\nHello.\n',
  '.env.example': 'API_KEY=\n',
  'app.log': 'log line\n',
  'pic.png': '\u0000binary\u0000',
  'pnpm-lock.yaml': 'lockfileVersion: 9.0\n',
  'node_modules/pkg/index.js': 'module.exports = {}\n',
  'nested/deep/keep.txt': 'deep\n',
}

let tmpDir = ''

beforeAll(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-core-pack-'))
  for (const [rel, content] of Object.entries(fixtureFiles)) {
    const full = path.join(tmpDir, rel)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, content)
  }
})

afterAll(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

/** Node-FS adapter: discovers candidates by walking the real filesystem. */
function listViaNodeFs(dir: string): string[] {
  const out: string[] = []
  const walk = (abs: string, rel: string, depth: number): void => {
    if (depth > 10) return
    for (const ent of fs.readdirSync(abs, { withFileTypes: true })) {
      const relPath = rel ? rel + '/' + ent.name : ent.name
      if (ent.isDirectory()) walk(path.join(abs, ent.name), relPath, depth + 1)
      else if (ent.isFile()) out.push(relPath)
    }
  }
  walk(dir, '', 0)
  return out.sort((a, b) => a.localeCompare(b))
}

/** Fake FS-Access adapter: mimics FileSystemDirectoryHandle iteration semantics. */
function listViaFakeFsAccess(): string[] {
  const dirs = new Set<string>()
  const files = new Set<string>()
  for (const rel of Object.keys(fixtureFiles)) {
    const segs = rel.split('/')
    for (let i = 0; i < segs.length; i++) {
      if (i === segs.length - 1) files.add(segs.slice(0, i + 1).join('/'))
      else dirs.add(segs.slice(0, i + 1).join('/'))
    }
  }
  const out: string[] = []
  const walk = (prefix: string, depth: number): void => {
    if (depth > 8) return
    const children = new Set<string>()
    for (const rel of [...dirs, ...files]) {
      const rest = prefix ? (rel.startsWith(prefix + '/') ? rel.slice(prefix.length + 1) : '') : rel
      if (rest === '' || rest.includes('/')) continue
      children.add(rest)
    }
    for (const name of children) {
      if (name.startsWith('.') && name !== '.env.example') continue
      if (DEFAULT_IGNORED_DIRS.has(name)) continue
      const rel = prefix ? prefix + '/' + name : name
      if (dirs.has(rel)) walk(rel, depth + 1)
      else out.push(rel)
    }
  }
  walk('', 0)
  return out.sort((a, b) => a.localeCompare(b))
}

function ioForRoot(root: string): PackIo {
  return {
    stat: async (rel) => {
      const st = fs.statSync(path.join(root, rel))
      return { size: st.size, isFile: st.isFile() }
    },
    read: async (rel) => fs.readFileSync(path.join(root, rel), 'utf8'),
  }
}

function ioForMemory(files: Record<string, string>): PackIo {
  return {
    stat: async (rel) => {
      const content = files[rel]
      return content === undefined
        ? null
        : { size: new TextEncoder().encode(content).length, isFile: true }
    },
    read: async (rel) => files[rel] ?? null,
  }
}

const BASE_OPTS = { folderName: 'fixture', rootLabel: 'fixture' }

describe('core/pack — planner determinism and filters', () => {
  it('is deterministic for identical input', async () => {
    const candidates = listViaNodeFs(tmpDir)
    const a = await planFolderPack(candidates, BASE_OPTS, ioForRoot(tmpDir))
    const b = await planFolderPack(candidates, BASE_OPTS, ioForRoot(tmpDir))
    expect(a.content).toBe(b.content)
    expect(a.tokensEst).toBe(b.tokensEst)
  })

  it('filters hidden segments (keeping .env.example), ignored dirs, binaries and lockfiles', async () => {
    const res = await planFolderPack(listViaNodeFs(tmpDir), BASE_OPTS, ioForRoot(tmpDir))
    expect(res.content).toContain('src/index.ts')
    expect(res.content).toContain('src/util.py')
    expect(res.content).toContain('docs/readme.md')
    expect(res.content).toContain('.env.example')
    expect(res.content).toContain('nested/deep/keep.txt')
    // Plain text files pass the planner (gitignore filtering happens upstream
    // via the git-discovered candidate list); binaries, lockfiles and ignored
    // dirs never pass.
    expect(res.content).toContain('app.log')
    expect(res.content).not.toContain('pic.png')
    expect(res.content).not.toContain('pnpm-lock.yaml')
    expect(res.content).not.toContain('node_modules')
  })

  it('emits the tree fenced as text and per-file blocks with 4-backtick fences', async () => {
    const res = await planFolderPack(['src/index.ts'], BASE_OPTS, ioForRoot(tmpDir))
    expect(res.content).toContain('#### Included Files (1 total, 1 inlined)')
    expect(res.content).toContain('```text\nsrc/index.ts\n```')
    expect(res.content).toContain('#### File: src/index.ts')
    expect(res.content).toContain('````ts\nexport const one = 1\n````')
  })

  it('computes tokensEst with the shared M42 estimator over the body (header excluded)', async () => {
    // M42 replaced the len/4 stub (milestones/M42.md) at the same seam; the
    // property pinned here is that the estimate covers the BODY only.
    const res = await planFolderPack(['src/index.ts'], BASE_OPTS, ioForRoot(tmpDir))
    expect(res.tokensEst).toBe(estimateTokens(res.body))
    expect(res.body.length).toBeLessThan(res.content.length)
  })

  it('caps the number of inlined files but keeps the full tree', async () => {
    const candidates = ['a/1.txt', 'b/2.txt', 'c/3.txt', 'd/4.txt', 'e/5.txt']
    const files: Record<string, string> = {}
    for (const rel of candidates) files[rel] = 'x'
    const res = await planFolderPack(candidates, { ...BASE_OPTS, maxFiles: 2 }, ioForMemory(files))
    expect(res.fileCount).toBe(2)
    expect(res.content).toContain('#### Included Files (5 total, 2 inlined)')
    expect(res.content).toContain('#### File: a/1.txt')
    expect(res.content).not.toContain('#### File: c/3.txt')
  })

  it('truncates oversized files at the configured char budget', async () => {
    const files = { 'big.txt': 'y'.repeat(5000) }
    const res = await planFolderPack(
      ['big.txt'],
      { ...BASE_OPTS, maxFileChars: 100 },
      ioForMemory(files)
    )
    expect(res.content).toContain('[... truncated at 100 chars ...]')
    expect(res.content.length).toBeLessThan(5000)
  })

  it('skips files containing NUL bytes from the inline set but keeps the tree line', async () => {
    const files = { 'weird.txt': 'ok\u0000bad' }
    const res = await planFolderPack(['weird.txt'], BASE_OPTS, ioForMemory(files))
    expect(res.fileCount).toBe(0)
    expect(res.content).toContain('#### Included Files (1 total, 0 inlined)')
    expect(res.content).not.toContain('#### File: weird.txt')
  })

  it('annotates the header when gitignore discovery was respected', async () => {
    const res = await planFolderPack(['src/index.ts'], { ...BASE_OPTS }, ioForRoot(tmpDir))
    expect(res.content).not.toContain('gitignore respected')
    const withNote = await planFolderPack(
      ['src/index.ts'],
      { ...BASE_OPTS, note: ', .gitignore respected' },
      ioForRoot(tmpDir)
    )
    expect(withNote.content).toContain('1 file(s) packed (~')
    expect(withNote.content).toContain('.gitignore respected')
  })
})

describe('core/pack — parity: Node-FS vs fake FS-Access adapter (M1 acceptance)', () => {
  it('produces byte-identical packs for the same fixture tree', async () => {
    const viaNode = await planFolderPack(listViaNodeFs(tmpDir), BASE_OPTS, ioForRoot(tmpDir))
    const viaFakeFsAccess = await planFolderPack(
      listViaFakeFsAccess(),
      BASE_OPTS,
      ioForMemory(fixtureFiles)
    )
    expect(viaFakeFsAccess.candidates.length).toBe(viaNode.candidates.length)
    expect(viaFakeFsAccess.content).toBe(viaNode.content)
    expect(viaFakeFsAccess.fileCount).toBe(viaNode.fileCount)
    expect(viaFakeFsAccess.tokensEst).toBe(viaNode.tokensEst)
    expect(viaFakeFsAccess.content.length).toBeGreaterThan(0)
  })
})

/**
 * M0 (milestones/M0.md §M0.4, BUG-34) acceptance criterion pinned here:
 *   "`/pack-folder` reads each file fully (`readFile`) **before** any size
 *    check (a 2 GB file → OOM), has no cap on candidate list size, follows
 *    symlinks, takes the first 60 files alphabetically (docs before source),
 *    and ignores `.min.js`, `.map`, `.svg`, `.wasm`, `.sqlite`.
 *    | `stat` first, size/type caps, relevance ordering, symlink refusal."
 * The stat-first + relevance-ordering half is pure (this file); the symlink
 * refusal and the bridge wiring are pinned in packages/bridge/test.
 */
describe('core/pack — BUG-34 relevance ordering and stat-first size cap', () => {
  const DOC_EXTS = ['.md', '.mdx', '.txt', '.rst', '.adoc']

  it('ranks code files before config/data files, config before docs', () => {
    const ordered = orderPackCandidates([
      'docs/guide.md',
      'src/main.rs',
      'README.md',
      'package.json',
      'src/lib/mod.go',
      'NOTES.txt',
      'src/util.py',
    ])
    const idx = (rel: string): number => ordered.indexOf(rel)
    expect(idx('src/main.rs')).toBeLessThan(idx('package.json'))
    expect(idx('src/util.py')).toBeLessThan(idx('package.json'))
    expect(idx('package.json')).toBeLessThan(idx('docs/guide.md'))
    expect(idx('package.json')).toBeLessThan(idx('NOTES.txt'))
    // Code beats docs regardless of insertion order.
    expect(idx('src/lib/mod.go')).toBeLessThan(idx('README.md'))
  })

  it('is deterministic and stable within a relevance class (alphabetical tie-break)', () => {
    const candidates = ['b/m.md', 'a/m.md', 'z/z.ts', 'a/a.ts']
    const first = orderPackCandidates(candidates)
    const second = orderPackCandidates(candidates)
    expect(first).toEqual(['a/a.ts', 'z/z.ts', 'a/m.md', 'b/m.md'])
    expect(second).toEqual(first)
  })

  it('does not mutate the caller-provided candidate list', () => {
    const candidates = ['docs/readme.md', 'src/index.ts']
    orderPackCandidates(candidates)
    expect(candidates).toEqual(['docs/readme.md', 'src/index.ts'])
  })

  it('places unknown extensions with the code class (never before docs is assumed, never hidden)', () => {
    const ordered = orderPackCandidates(['Makefile', 'data.bin', 'wiki.md'])
    expect(ordered).toEqual(['data.bin', 'Makefile', 'wiki.md'])
  })

  it('keeps documentation extensions out of the code rank', () => {
    for (const ext of DOC_EXTS) {
      const ordered = orderPackCandidates(['f' + ext, 'f.ts'])
      expect(ordered[0]).toBe('f.ts')
    }
  })

  it('drops generated artifact extensions entirely (BUG-34: .min.js/.map/.svg/.wasm/.sqlite)', async () => {
    const files = {
      'bundle.map': '{}',
      'logo.svg': '<svg/>',
      'run.wasm': 'wasm',
      'db.sqlite': 'db',
      'db.sqlite3': 'db',
      'app.min.js': 'm',
      'src/index.ts': 'export const one = 1\n',
    }
    const res = await planFolderPack(Object.keys(files), BASE_OPTS, ioForMemory(files))
    expect(res.candidates).toEqual(['src/index.ts'])
    expect(res.content).toContain('#### File: src/index.ts')
    expect(res.content).not.toContain('bundle.map')
    expect(res.content).not.toContain('logo.svg')
    expect(res.content).not.toContain('app.min.js')
  })

  it('skips the read (not the tree line) for files whose stat size exceeds maxReadBytes', async () => {
    const big = 'z'.repeat(2 * 1024 * 1024)
    const files: Record<string, string> = { 'huge.txt': big, 'small.txt': 'ok' }
    let reads = 0
    const io: PackIo = {
      stat: async (rel) => {
        const content = files[rel]
        return content === undefined
          ? null
          : { size: new TextEncoder().encode(content).length, isFile: true }
      },
      read: async (rel) => {
        reads += 1
        return files[rel] ?? null
      },
    }
    const res = await planFolderPack(['huge.txt', 'small.txt'], BASE_OPTS, io)
    expect(res.content).toContain('huge.txt') // still listed in the tree
    expect(res.content).not.toContain('#### File: huge.txt') // never inlined
    expect(reads).toBe(1) // only small.txt was read — no OOM read of the 2 MB file
    expect(res.content).toContain('#### File: small.txt')
  })

  it('honours a caller-provided maxReadBytes override', async () => {
    const files = { 'mid.txt': 'x'.repeat(2048) }
    let reads = 0
    const io: PackIo = {
      stat: async () => ({ size: 2048, isFile: true }),
      read: async () => {
        reads += 1
        return files['mid.txt']
      },
    }
    const below = await planFolderPack(['mid.txt'], { ...BASE_OPTS, maxReadBytes: 4096 }, io)
    expect(reads).toBe(1)
    expect(below.fileCount).toBe(1)
    const above = await planFolderPack(['mid.txt'], { ...BASE_OPTS, maxReadBytes: 1024 }, io)
    expect(above.fileCount).toBe(0)
  })
})
