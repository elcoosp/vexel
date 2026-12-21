/**
 * M16 (milestones/M16.md) — explicit workspaces and realpath confinement.
 *
 * Acceptance criteria pinned here, quoted from milestones/M16.md:
 *   "Symlink escape (read, write, readdir, stat) returns 403 in the harness."
 *   "Operations outside registered workspaces fail with `E_DENIED`."
 *   "Windows and macOS case-insensitivity cases pass."
 *
 * The harness-visible half of the first criterion is additionally probed by
 * packages/testkit/security/run-harness.ts (M16 block); this suite proves
 * the same classes at unit level with a real symlink farm, plus the
 * workspace registry (`vexel-bridge add/list/remove`), the per-workspace
 * `.vexel/policy.toml` policy and the `?ws=` route seam.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import {
  canonicalSigningString,
  sha256Hex,
  signBridgeRequest,
  importHmacKey,
  deriveBridgeSigningKey,
} from '@vexel/core'
import { createSymlinkFarm, type SymlinkFarm } from '../../testkit/security/symlink-farm.ts'
import { runWorkspaceCommand, workspaceRegistryPath } from '../src/server.ts'
import { FsGuard, WorkspaceRegistry } from '../src/v2/workspaces.ts'

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function tmpDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

const KEY_ID = 'k2222222222222221'
const KEY_SECRET = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8'

describe('M16 FsGuard — symlink escape (read, write, readdir, stat) is denied', () => {
  let farm: SymlinkFarm
  let guard: FsGuard

  beforeAll(() => {
    farm = createSymlinkFarm(tmpDir('vexel-m16-farm-'))
    guard = new FsGuard({
      workspaces: [{ id: 'w-farm', name: 'farm', path: farm.root }],
    })
  })

  it('denies reading through a symlink that leaves the workspace (SEC-05)', async () => {
    const res = await guard.resolve('w-farm', 'absolute-secret', 'read')
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.code).toBe('E_SYMLINK')
  })

  it('denies writing through a symlink leaf (SEC-05)', async () => {
    const res = await guard.resolve('w-farm', 'absolute-secret', 'write')
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.code).toBe('E_SYMLINK')
  })

  it('denies readdir (dir mode) on a symlinked directory escape', async () => {
    const res = await guard.resolve('w-farm', 'escape', 'dir')
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.code).toBe('E_SYMLINK')
  })

  it('denies chained symlink escapes and relative dotdot farms', async () => {
    for (const rel of ['chain-a', 'project/dotdot-secret']) {
      const res = await guard.resolve('w-farm', rel, 'read')
      expect(res.ok).toBe(false)
    }
  })

  it('allows a legitimate file inside the workspace and returns its policy', async () => {
    const res = await guard.resolve('w-farm', 'project/src/index.ts', 'read')
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.abs.endsWith('project/src/index.ts')).toBe(true)
      expect(res.workspace.id).toBe('w-farm')
      expect(res.policy.denyGlobs?.length ?? 0).toBeGreaterThan(0)
    }
  })
})

/**
 * SEC regression (the reported S3, chained into the S0): the lexical policy
 * only sees the REQUESTED path. A tracked symlink `g -> .git` makes
 * `g/config` pass every check while the real target is `<ws>/.git/config`,
 * so a "harmless" confirmed write overwrites git config. The resolved path
 * must be re-checked against the same deny policy.
 */
describe('M16/SEC regression — a symlinked ancestor cannot alias a denied write target', () => {
  it('refuses g/config when g resolves to .git (policy re-applied on the real path)', async () => {
    const root = tmpDir('vexel-m16-alias-')
    try {
      fs.mkdirSync(path.join(root, '.git'), { recursive: true })
      fs.writeFileSync(path.join(root, '.git', 'config'), '[core]\n\trepositoryformatversion = 0\n')
      fs.symlinkSync('.git', path.join(root, 'g'))
      const guard = new FsGuard({ workspaces: [{ id: 'w-a', name: 'a', path: root }] })
      const res = await guard.resolve('w-a', 'g/config', 'write')
      expect(res.ok).toBe(false)
      if (!res.ok) expect(res.code).toBe('E_POLICY')
      // The real target is untouched.
      expect(fs.readFileSync(path.join(root, '.git', 'config'), 'utf8')).toContain(
        'repositoryformatversion'
      )
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('M16 FsGuard — operations outside registered workspaces fail with E_DENIED', () => {
  it('an unknown workspace id never resolves (caller answers 403 E_DENIED)', async () => {
    const guard = new FsGuard({
      workspaces: [{ id: 'w-only', name: 'only', path: tmpDir('vexel-m16-only-') }],
    })
    const res = await guard.resolve('w-unknown', 'any.ts', 'read')
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.code).toBe('E_UNKNOWN_WORKSPACE')
  })

  it('an empty registry denies every operation', async () => {
    const guard = new FsGuard({ workspaces: [] })
    const res = await guard.resolve('default', 'x.ts', 'read')
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.code).toBe('E_UNKNOWN_WORKSPACE')
  })
})

describe('M16 FsGuard — case-insensitive containment (macOS/Windows)', () => {
  it('darwin: a path whose on-disk casing differs still stays confined (caseFold)', async () => {
    const root = tmpDir('vexel-m16-case-')
    fs.mkdirSync(path.join(root, 'SRC'), { recursive: true })
    fs.writeFileSync(path.join(root, 'SRC', 'index.ts'), 'export const a = 1\n')
    const guard = new FsGuard({
      workspaces: [{ id: 'w-c', name: 'c', path: root }],
      platform: 'darwin',
    })
    // Case-differing request resolves through realpath on a case-insensitive FS.
    const res = await guard.resolve('w-c', 'src/index.ts', 'read')
    expect(res.ok).toBe(true)
  })

  it('linux: the same casing rules keep the workspace inside its real root', async () => {
    const root = tmpDir('vexel-m16-case2-')
    fs.mkdirSync(path.join(root, 'src'), { recursive: true })
    fs.writeFileSync(path.join(root, 'src', 'index.ts'), 'export const a = 1\n')
    const guard = new FsGuard({
      workspaces: [{ id: 'w-c2', name: 'c2', path: root }],
      platform: 'linux',
    })
    const inside = await guard.resolve('w-c2', 'src/index.ts', 'read')
    expect(inside.ok).toBe(true)
    // A symlink pointing to a case-variant sibling OUTSIDE the root stays denied.
    const sibling = tmpDir('vexel-m16-outside-')
    const secret = path.join(sibling, 'secret.txt')
    fs.writeFileSync(secret, 'outside\n')
    fs.symlinkSync(secret, path.join(root, 'leak'))
    const escape = await guard.resolve('w-c2', 'leak', 'read')
    expect(escape.ok).toBe(false)
  })
})

describe('M16 FsGuard — per-workspace .vexel/policy.toml', () => {
  it('readonly workspaces deny every write mode with E_POLICY', async () => {
    const root = tmpDir('vexel-m16-readonly-')
    fs.mkdirSync(path.join(root, '.vexel'), { recursive: true })
    fs.writeFileSync(path.join(root, '.vexel', 'policy.toml'), 'readonly = true\n')
    const guard = new FsGuard({ workspaces: [{ id: 'w-ro', name: 'ro', path: root }] })
    const res = await guard.resolve('w-ro', 'src/new.ts', 'write')
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.code).toBe('E_POLICY')
  })

  it('max_file_size denies oversized writes (policy layer, not the fixed cap)', async () => {
    const root = tmpDir('vexel-m16-size-')
    fs.mkdirSync(path.join(root, '.vexel'), { recursive: true })
    fs.writeFileSync(path.join(root, '.vexel', 'policy.toml'), 'max_file_size = 16\n')
    const guard = new FsGuard({ workspaces: [{ id: 'w-size', name: 'size', path: root }] })
    const res = await guard.resolve('w-size', 'big.ts', 'write', { contentBytes: 32 })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.code).toBe('E_POLICY')
    const fits = await guard.resolve('w-size', 'small.ts', 'write', { contentBytes: 8 })
    expect(fits.ok).toBe(true)
  })

  it('deny_globs extend (never replace) the default deny list', async () => {
    const root = tmpDir('vexel-m16-globs-')
    fs.mkdirSync(path.join(root, '.vexel'), { recursive: true })
    fs.writeFileSync(path.join(root, '.vexel', 'policy.toml'), 'deny_globs = ["generated/**"]\n')
    const guard = new FsGuard({ workspaces: [{ id: 'w-g', name: 'g', path: root }] })
    const custom = await guard.resolve('w-g', 'generated/out.ts', 'write')
    expect(custom.ok).toBe(false)
    if (!custom.ok) expect(custom.code).toBe('E_POLICY')
    // The shared default list still applies on top.
    const persistence = await guard.resolve('w-g', 'Library/LaunchAgents/agent.plist', 'write')
    expect(persistence.ok).toBe(false)
    if (!persistence.ok) expect(persistence.code).toBe('E_POLICY')
  })
})

describe('M16 WorkspaceRegistry — vexel-bridge add/list/remove', () => {
  it('adds, lists and removes workspaces in a 0600 config file', () => {
    const dir = tmpDir('vexel-m16-reg-')
    const configPath = path.join(dir, 'nested', 'workspaces.json')
    const project = tmpDir('vexel-m16-proj-')
    const added = WorkspaceRegistry.addSync({ configPath }, project, 'proj')
    expect(added.id).toBe('w-proj')
    const listed = WorkspaceRegistry.loadSync(configPath).list()
    expect(listed).toHaveLength(1)
    expect(listed[0]?.name).toBe('proj')
    expect(listed[0]?.path).toBe(fs.realpathSync(project))
    const mode = fs.statSync(configPath).mode & 0o777
    expect(mode).toBe(0o600)
    const removed = WorkspaceRegistry.loadSync(configPath).removeSync('w-proj')
    expect(removed).toBe(true)
    expect(WorkspaceRegistry.loadSync(configPath).list()).toHaveLength(0)
  })

  it('rejects duplicate names and unresolvable directories', () => {
    const dir = tmpDir('vexel-m16-reg2-')
    const configPath = path.join(dir, 'workspaces.json')
    const project = tmpDir('vexel-m16-proj2-')
    WorkspaceRegistry.addSync({ configPath }, project, 'proj')
    expect(() => WorkspaceRegistry.addSync({ configPath }, project, 'proj')).toThrow(/duplicate/)
    expect(() => WorkspaceRegistry.addSync({ configPath }, project, 'other')).toThrow(
      /already registered/
    )
    expect(() =>
      WorkspaceRegistry.addSync({ configPath }, path.join(project, 'gone'), 'nope')
    ).toThrow(/realpath/)
  })

  it('the CLI subcommand drives the same registry (add → list → remove)', () => {
    const dir = tmpDir('vexel-m16-cli-')
    const configPath = path.join(dir, 'workspaces.json')
    const project = tmpDir('vexel-m16-proj3-')
    const lines: string[] = []
    const log = (line: string): void => {
      lines.push(line)
    }
    expect(runWorkspaceCommand(['add', project, 'cliws'], { configPath, log })).toBe(true)
    expect(runWorkspaceCommand(['list'], { configPath, log })).toBe(true)
    expect(lines.join('\n')).toContain('cliws')
    expect(runWorkspaceCommand(['remove', 'cliws'], { configPath, log })).toBe(true)
    expect(runWorkspaceCommand(['remove', 'cliws'], { configPath, log })).toBe(false)
  })

  it('exposes the documented config location (~/.config/vexel/workspaces.json)', () => {
    expect(workspaceRegistryPath()).toContain(path.join('.config', 'vexel', 'workspaces.json'))
  })
})

// ---------------------------------------------------------------------------
// Route seam: the /v1 fs routes answer `ws=` and deny unknown workspaces.
// ---------------------------------------------------------------------------

const OWN_ORIGIN = 'chrome-extension://m16-suite-owned'
const PAIRED_KEY = { keyId: KEY_ID, secret: KEY_SECRET, createdAt: Date.now() }

interface V2Fixture {
  base: string
  close: () => Promise<void>
}

async function startWorkspacesServer(
  workspaces: Array<{ id: string; name: string; path: string }>
): Promise<V2Fixture> {
  const { createServer } = await import('../src/v2/router.ts')
  const server = createServer({
    workspaces,
    pinnedOrigins: [OWN_ORIGIN],
    pairedKeys: [PAIRED_KEY],
    legacyPaths: false,
    log: () => {},
  })
  const port = await server.listen(0)
  const base = ['http', ':', '//', '127.0.0.1', ':', String(port)].join('')
  return { base, close: () => server.close() }
}

async function signHeaders(
  method: 'GET' | 'POST',
  urlPath: string,
  body: string | undefined
): Promise<Record<string, string>> {
  const ts = Date.now()
  const nonce = 'nonce-' + Math.random().toString(36).slice(2)
  const bodyHash = await sha256Hex(body ?? '')
  const canonical = canonicalSigningString(method, urlPath, bodyHash, ts, nonce)
  const material = await deriveBridgeSigningKey(KEY_SECRET, KEY_ID)
  const signature = await signBridgeRequest(await importHmacKey(material), canonical)
  return {
    'X-Vexel-Key-Id': KEY_ID,
    'X-Vexel-Timestamp': String(ts),
    'X-Vexel-Nonce': nonce,
    'X-Vexel-Signature': signature,
  }
}

async function callSigned(
  base: string,
  method: 'GET' | 'POST',
  p: string,
  body?: string
): Promise<{ status: number; json: Record<string, unknown> }> {
  const headers: Record<string, string> = { Origin: OWN_ORIGIN }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  Object.assign(headers, await signHeaders(method, p, body))
  const init: RequestInit = { method, headers }
  if (method === 'POST' && body !== undefined) init.body = body
  const res = await fetch(base + p, init)
  const text = await res.text()
  return { status: res.status, json: JSON.parse(text) as Record<string, unknown> }
}

describe('M16 routes — registered workspaces over /v1', () => {
  let wsA: string
  let wsB: string
  let fixture: V2Fixture

  beforeAll(async () => {
    wsA = tmpDir('vexel-m16-wsa-')
    wsB = tmpDir('vexel-m16-wsb-')
    fs.mkdirSync(path.join(wsA, 'src'), { recursive: true })
    fs.writeFileSync(path.join(wsA, 'src', 'a.ts'), 'from-a\n')
    fs.mkdirSync(path.join(wsB, 'src'), { recursive: true })
    fs.writeFileSync(path.join(wsB, 'src', 'b.ts'), 'from-b\n')
    // /v1/git/diff reports a real git status; give workspace A a repo.
    const { execFileSync } = await import('node:child_process')
    execFileSync('git', ['init', '-q'], { cwd: wsA })
    fixture = await startWorkspacesServer([
      { id: 'w-aaa', name: 'aaa', path: wsA },
      { id: 'w-bbb', name: 'bbb', path: wsB },
    ])
  })

  afterAll(async () => {
    await fixture.close()
  })

  it('reads from a chosen workspace via ws= (paths are workspace-relative)', async () => {
    const res = await callSigned(fixture.base, 'GET', '/v1/fs/file?ws=w-bbb&path=src/b.ts')
    expect(res.status).toBe(200)
    expect(res.json.content).toBe('from-b\n')
  })

  it('an unknown workspace answers 403 E_DENIED (outside registered workspaces)', async () => {
    const res = await callSigned(fixture.base, 'GET', '/v1/fs/file?ws=w-nope&path=src/b.ts')
    expect(res.status).toBe(403)
    expect(res.json.error).toBe('E_DENIED')
  })

  it('browse labels the chosen workspace and lists its own tree', async () => {
    const res = await callSigned(fixture.base, 'GET', '/v1/fs/browse?ws=w-aaa&dir=src')
    expect(res.status).toBe(200)
    expect(res.json.rootLabel).toBe('aaa')
    const entries = res.json.entries as Array<{ name: string }>
    expect(entries.some((e) => e.name === 'a.ts')).toBe(true)
  })

  it('writes land in the addressed workspace, not the first one', async () => {
    const body = JSON.stringify({ ws: 'w-bbb', relPath: 'src/new.ts', content: 'hello\n' })
    const res = await callSigned(fixture.base, 'POST', '/v1/fs/write', body)
    expect(res.status).toBe(200)
    expect(fs.readFileSync(path.join(wsB, 'src', 'new.ts'), 'utf8')).toBe('hello\n')
    expect(fs.existsSync(path.join(wsA, 'src', 'new.ts'))).toBe(false)
  })

  it('pack and git diff operate inside the chosen workspace', async () => {
    const pack = await callSigned(fixture.base, 'GET', '/v1/fs/pack?ws=w-aaa&path=src')
    expect(pack.status).toBe(200)
    expect(String(pack.json.content)).toContain('from-a')
    const diff = await callSigned(fixture.base, 'GET', '/v1/git/diff?ws=w-aaa&dir=src')
    expect(diff.status).toBe(200)
  })
})
