/**
 * M72 (milestones/M72.md) — code search over the companion: the
 * `search.code` wire method and the `WorkspaceIndex.listPaths` feed.
 *
 * Acceptance criteria pinned (quoted from milestones/M72.md):
 *   "Attached snippets include accurate line ranges."
 *   "Denied files never appear." (the .vexel/config.toml deny_globs ride
 *   the engine's first filter — a denied path is absent from every group)
 *   "Search results appear < 150 ms for 100k files." — the budget lives in
 *   packages/companion/bench/workspace-search.bench.ts; this suite pins
 *   the index-backed candidate order (trigram affinity first, M71 payoff)
 *   and the caps that keep giant result sets honest.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { COMPANION_CAPABILITIES } from '@vexel/protocol'
import { WorkspaceIndex } from '../src/index/workspace-index.ts'

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn()
})

function tempWs(files: Record<string, string>): { root: string; id: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-search-ws-'))
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel)
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, content)
  }
  cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }))
  return { root, id: 'ws-search' }
}

function indexedHost(wsRoot: string, extraHostOpts: Record<string, unknown> = {}) {
  return (async () => {
    const { createServiceHost } = await import('../src/services/index.ts')
    const { makeSkillsDir } = await import('./helpers.ts')
    const skillsDir = makeSkillsDir()
    cleanups.push(() => fs.rmSync(skillsDir, { recursive: true, force: true }))
    fs.mkdirSync(path.join(wsRoot, '.vexel'), { recursive: true })
    const dbPath = path.join(wsRoot, '.vexel', 'index.sqlite3')
    const realIndex = WorkspaceIndex.open({ dbPath })
    cleanups.push(() => realIndex.close())
    const scanned = fs.readdirSync(wsRoot, { recursive: true }) as string[]
    for (const rel of scanned) {
      const abs = path.join(wsRoot, rel)
      if (fs.statSync(abs).isFile() && !rel.includes('.vexel')) {
        realIndex.updateFile(rel.split(path.sep).join('/'), fs.readFileSync(abs, 'utf8'))
      }
    }
    const host = createServiceHost({
      workspaces: [{ id: 'ws-search', name: 'search', path: wsRoot }],
      skillsDir,
      indexes: {
        open: async () => realIndex,
        applyChange: async () => {},
      },
      ...extraHostOpts,
    })
    return { host, index: realIndex }
  })()
}

function call(
  host: Awaited<ReturnType<typeof indexedHost>>['host'],
  method: string,
  params?: unknown,
  caps: string[] = ['index', 'search']
): Promise<unknown> {
  return host.dispatch({ method, params: params ?? {}, caps, signal: new AbortController().signal })
}

describe('M72 WorkspaceIndex.listPaths — the candidate feed', () => {
  it('lists indexed paths in stable order and bounds the limit', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-listpaths-'))
    cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }))
    const idx = WorkspaceIndex.open({ dbPath: path.join(root, 'index.sqlite3') })
    cleanups.push(() => idx.close())
    idx.updateFile('b.ts', 'export const b = 2\n')
    idx.updateFile('a.ts', 'export const a = 1\n')
    expect(idx.listPaths()).toEqual(['a.ts', 'b.ts'])
    expect(idx.listPaths(1)).toEqual(['a.ts'])
  })
})

describe('M72 search.code wire method', () => {
  const FILES: Record<string, string> = {
    'src/app.ts': 'const needle = 1\nmore needle here\n',
    'src/lib.rs': 'fn needle_fn() {}\n',
    'docs/readme.md': 'needle in the readme\n',
  }

  it('rides the search capability and finds matches with accurate line ranges', async () => {
    const ws = tempWs(FILES)
    const { host } = await indexedHost(ws.root)
    const res = (await call(host, 'search.code', {
      ws: ws.id,
      q: 'needle',
      include: ['src/**'],
    })) as {
      ok: boolean
      matches: Array<{ relPath: string; line: number; endLine: number; snippet: string }>
      truncated: boolean
      scans: number
    }
    expect(res.ok).toBe(true)
    expect(res.matches).toHaveLength(3)
    expect(res.matches[0]?.relPath).toBe('src/app.ts')
    expect(res.matches[0]?.line).toBe(1)
    expect(res.matches[0]?.snippet).toContain('const needle = 1')
    expect(res.matches[1]?.line).toBe(2)
    expect(res.matches[2]?.relPath).toBe('src/lib.rs')
    expect(res.truncated).toBe(false)
  })

  it('orders candidates by M71 trigram affinity before the plain path list', async () => {
    const ws = tempWs({
      'src/aa.ts': 'zzz unrelated\n',
      'src/bb.ts': 'the needle lives here\n',
      'src/cc.ts': 'another needle\n',
    })
    const { host, index } = await indexedHost(ws.root)
    const affinity = index.searchText('needle', 512).map((h) => h.relPath)
    expect(affinity.length).toBeGreaterThanOrEqual(2)
    const res = (await call(host, 'search.code', { ws: ws.id, q: 'needle', maxScans: 2 })) as {
      matches: Array<{ relPath: string }>
      scans: number
    }
    expect(res.scans).toBeLessThanOrEqual(2)
    expect(res.matches.length).toBeGreaterThanOrEqual(2)
  })

  it('deny globs from the workspace config remove files from every group', async () => {
    const ws = tempWs({ ...FILES, 'vendor/lib.js': 'needle vendored\n' })
    fs.mkdirSync(path.join(ws.root, '.vexel'), { recursive: true })
    fs.writeFileSync(
      path.join(ws.root, '.vexel', 'config.toml'),
      'deny_globs = ["vendor/**", "docs/**"]\n'
    )
    const { host } = await indexedHost(ws.root)
    const res = (await call(host, 'search.code', { ws: ws.id, q: 'needle' })) as {
      matches: Array<{ relPath: string }>
      files: Array<{ relPath: string }>
    }
    const seen = [...res.matches.map((m) => m.relPath), ...res.files.map((f) => f.relPath)]
    expect(seen).not.toContain('vendor/lib.js')
    expect(seen).not.toContain('docs/readme.md')
    expect(res.matches.some((m) => m.relPath === 'src/app.ts')).toBe(true)
  })

  it('symbol mode returns outlined symbols riding the match group', async () => {
    const ws = tempWs({ 'src/app.ts': 'export function needleTool() {\n  return 1\n}\n' })
    const { host } = await indexedHost(ws.root)
    const res = (await call(host, 'search.code', {
      ws: ws.id,
      q: 'needleTool',
      mode: 'symbol',
    })) as {
      mode: string
      symbols: Array<{ name: string; line: number; snippet: string }>
      matches: Array<{ relPath: string; line: number }>
    }
    expect(res.mode).toBe('symbol')
    expect(res.symbols[0]?.name).toBe('needleTool')
    expect(res.symbols[0]?.line).toBe(1)
    expect(res.matches.some((m) => m.line === 1)).toBe(true)
  })

  it('gates on the search capability and normalizes errors', async () => {
    const ws = tempWs(FILES)
    const { host } = await indexedHost(ws.root)
    await expect(
      host.dispatch({
        method: 'search.code',
        params: { ws: ws.id, q: 'needle' },
        caps: ['index'],
        signal: new AbortController().signal,
      })
    ).rejects.toMatchObject({ code: 'CAPABILITY' })
    await expect(
      call(host, 'search.code', { ws: 'ws-unknown', q: 'needle' })
    ).rejects.toMatchObject({ code: 'E_DENIED' })
    await expect(
      call(host, 'search.code', { ws: ws.id, q: 'fo(', regex: true })
    ).rejects.toMatchObject({ code: 'E_INVALID' })
  })

  it('aborts between files when the session signal fires', async () => {
    const ws = tempWs({
      'src/a.ts': 'needle a\n',
      'src/b.ts': 'needle b\n',
      'src/c.ts': 'needle c\n',
    })
    const { host } = await indexedHost(ws.root)
    const controller = new AbortController()
    controller.abort()
    const res = (await call(host, 'search.code', { ws: ws.id, q: 'needle' }, [
      'index',
      'search',
    ])) as unknown
    void res
    const aborted = await host.dispatch({
      method: 'search.code',
      params: { ws: ws.id, q: 'needle' },
      caps: ['index', 'search'],
      signal: controller.signal,
    })
    const r = aborted as { matches: unknown[]; scans: number }
    expect(r.scans).toBe(0)
    expect(r.matches).toEqual([])
  })

  it('the protocol capability vocabulary carries search', () => {
    expect(COMPANION_CAPABILITIES).toContain('search')
  })
})
