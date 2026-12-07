/**
 * M46 (milestones/M46.md) — the mode-aware git context bridge route.
 *
 * Acceptance criteria pinned here, quoted from milestones/M46.md:
 *   "Each mode returns correct content on fixture repos." — the five
 *     modes run against generated fixture repos (merge via a second
 *     branch, rename, binary file, commit range).
 *   "Large diffs degrade to summaries with explicit markers." — a huge
 *     file degrades to the stat-only marker on the wire.
 *   "Denied paths excluded." — a tracked .env never appears in the
 *     document (SEC-08 dotfile pathspec excludes) and an explicit filter
 *     cannot re-admit it.
 *
 * Scope on the wire: "Selector UI with the five modes" → POST
 * /v1/git/context with the mode enum; "Include commit messages and
 * branch name optionally" → includeCommitMessages / includeBranch;
 * "Conflict/untracked handling" → untracked/conflicts arrays; the M18
 * outbound scan and the token estimate ride the response.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  canonicalSigningString,
  deriveBridgeSigningKey,
  importHmacKey,
  sha256Hex,
  signBridgeRequest,
} from '@vexel/core'
import { routeDescriptors } from '../src/v2/docs.ts'
import { createServer } from '../src/v2/router.ts'

const TOKEN = 'git-context-suite-token'
const OWN_ORIGIN = 'chrome-extension://git-context-suite-owned'
const KEY_ID = 'k1111111111111111'
const KEY_SECRET = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8'
const PAIRED_KEY = { keyId: KEY_ID, secret: KEY_SECRET, createdAt: Date.now() }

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

interface Fixture {
  base: string
  root: string
  close: () => Promise<void>
}

function git(root: string, args: string[]): void {
  execFileSync(
    'git',
    [
      '-c',
      'user.email=vexel@example.invalid',
      '-c',
      'user.name=vexel',
      '-c',
      'commit.gpgsign=false',
      ...args,
    ],
    { cwd: root, stdio: 'pipe' }
  )
}

/**
 * The workspace root itself is NOT a git repo; `repo/` is the fixture
 * repository. That way the non-repo rejection (M19 carried over) is
 * reachable through `dir: 'plain'`.
 */
async function startServer(): Promise<Fixture> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-git-context-'))
  const repo = path.join(root, 'repo')
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true })
  fs.mkdirSync(path.join(root, 'plain'), { recursive: true })
  fs.writeFileSync(path.join(root, 'plain', 'note.txt'), 'not a repo\n')
  git(repo, ['-c', 'init.defaultBranch=main', 'init'])
  fs.writeFileSync(path.join(repo, 'src', 'app.ts'), 'export const a = 1\n')
  fs.writeFileSync(path.join(repo, 'src', '.env'), 'API_KEY=keep-me-out\n')
  git(repo, ['add', '.'])
  git(repo, ['commit', '-m', 'chore: seed the fixture repo'])
  const server = createServer({
    rootDir: root,
    token: TOKEN,
    pinnedOrigins: [OWN_ORIGIN],
    pairedKeys: [PAIRED_KEY],
  })
  const port = await server.listen(0)
  const base = ['http', ':', '//', '127.0.0.1', ':', String(port)].join('')
  return { base, root, close: () => server.close() }
}

interface Res {
  status: number
  json: Record<string, unknown>
}

async function call(
  fixture: Fixture,
  method: 'GET' | 'POST',
  urlPath: string,
  body: Record<string, unknown> | undefined
): Promise<Res> {
  const payload = body === undefined ? undefined : JSON.stringify(body)
  const headers: Record<string, string> = {}
  if (payload !== undefined) headers['Content-Type'] = 'application/json'
  Object.assign(headers, await signHeaders(method, urlPath, payload))
  const res = await fetch(fixture.base + urlPath, {
    method,
    headers,
    ...(payload !== undefined ? { body: payload } : {}),
  })
  const text = await res.text()
  let json: Record<string, unknown> = {}
  try {
    json = JSON.parse(text) as Record<string, unknown>
  } catch {
    json = { raw: text }
  }
  return { status: res.status, json }
}

describe('M46 git context routes', () => {
  let fixture: Fixture | null = null
  let repoDir = ''

  beforeAll(async () => {
    fixture = await startServer()
    repoDir = path.join(fixture.root, 'repo')
  })

  afterAll(async () => {
    await fixture?.close()
  })

  it('declares the mode-aware route in the table (single docs source)', () => {
    const paths = routeDescriptors().map((r) => r.method + ' ' + r.path)
    expect(paths).toContain('POST /v1/git/context')
  })

  it('worktree mode returns the dirty working tree on the fixture repo', async () => {
    fs.writeFileSync(path.join(repoDir, 'src', 'app.ts'), 'export const a = 2\n')
    const res = await call(fixture!, 'POST', '/v1/git/context', { dir: 'repo', mode: 'worktree' })
    expect(res.status).toBe(200)
    expect(res.json).toMatchObject({ ok: true, mode: 'worktree', changedFiles: 1 })
    const content = res.json.content as string
    expect(content).toContain('### Git Context: worktree — repo')
    expect(content).toContain('+export const a = 2')
    expect(res.json.tokensEst).toBeGreaterThan(0)
  })

  it('staged mode returns only the index', async () => {
    fs.writeFileSync(path.join(repoDir, 'src', 'staged.ts'), 'export const s = 1\n')
    git(repoDir, ['add', 'src/staged.ts'])
    const res = await call(fixture!, 'POST', '/v1/git/context', { dir: 'repo', mode: 'staged' })
    expect(res.status).toBe(200)
    expect(res.json).toMatchObject({ ok: true, mode: 'staged' })
    const content = res.json.content as string
    expect(content).toContain('src/staged.ts')
    // The unstaged app.ts edit is not part of the staged context.
    expect(content).not.toContain('+export const a = 2')
    git(repoDir, ['reset'])
    fs.rmSync(path.join(repoDir, 'src', 'staged.ts'))
    git(repoDir, ['checkout', '--', 'src/app.ts'])
  })

  it('branch mode diffs against the requested base with optional commit messages', async () => {
    git(repoDir, ['checkout', '-b', 'feature/m46'])
    fs.writeFileSync(path.join(repoDir, 'src', 'branch.ts'), 'export const b = 1\n')
    git(repoDir, ['add', 'src/branch.ts'])
    git(repoDir, ['commit', '-m', 'feat(core): add the branch fixture'])
    const res = await call(fixture!, 'POST', '/v1/git/context', {
      dir: 'repo',
      mode: 'branch',
      base: 'main',
      includeCommitMessages: true,
      includeBranch: true,
    })
    expect(res.status).toBe(200)
    expect(res.json).toMatchObject({ ok: true, mode: 'branch' })
    const content = res.json.content as string
    // Criterion: "Each mode returns correct content on fixture repos."
    expect(content).toContain('+export const b = 1')
    expect(content).toContain('Branch: feature/m46')
    expect(content).toContain('#### Commits (1)')
    expect(content).toContain('feat(core): add the branch fixture')
    expect(res.json.commits).toHaveLength(1)
    git(repoDir, ['checkout', 'main'])
    git(repoDir, ['branch', '-D', 'feature/m46'])
  })

  it('renames survive the worktree diff and binaries get a summary', async () => {
    fs.writeFileSync(path.join(repoDir, 'src', 'rename-me.ts'), 'export const r = 1\n')
    git(repoDir, ['add', 'src/rename-me.ts'])
    git(repoDir, ['commit', '-m', 'chore: add the rename fixture'])
    // A staged rename is where --find-renames shines: the R entry pairs
    // the deleted source with the added destination.
    git(repoDir, ['mv', 'src/rename-me.ts', 'src/renamed.ts'])
    const worktree = await call(fixture!, 'POST', '/v1/git/context', {
      dir: 'repo',
      mode: 'worktree',
    })
    expect(worktree.status).toBe(200)
    expect(worktree.json.content as string).toContain('R100  src/rename-me.ts -> src/renamed.ts')
    git(repoDir, ['commit', '-m', 'chore: rename the fixture'])
    fs.writeFileSync(path.join(repoDir, 'src', 'blob.bin'), 'BINARY\x00\x01\x02DATA')
    git(repoDir, ['add', 'src/blob.bin'])
    git(repoDir, ['commit', '-m', 'chore: add a binary fixture'])
    const range = await call(fixture!, 'POST', '/v1/git/context', {
      dir: 'repo',
      mode: 'range',
      from: 'HEAD~1',
      to: 'HEAD',
    })
    expect(range.status).toBe(200)
    expect(range.json.content as string).toContain('Binary files changed: src/blob.bin')
  })

  it('range and commit modes return the requested commit span', async () => {
    const headSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoDir }).toString().trim()
    const rootSha = execFileSync('git', ['rev-list', '--max-parents=0', 'HEAD'], {
      cwd: repoDir,
    })
      .toString()
      .trim()
    const range = await call(fixture!, 'POST', '/v1/git/context', {
      dir: 'repo',
      mode: 'range',
      from: rootSha,
      to: headSha,
    })
    expect(range.status).toBe(200)
    expect(range.json).toMatchObject({ ok: true, mode: 'range' })
    // The endpoint (two-dot) diff carries the net tree change: the file
    // the rename produced is a plain addition from the seed's view.
    expect(range.json.content as string).toContain('src/renamed.ts')

    const commit = await call(fixture!, 'POST', '/v1/git/context', {
      dir: 'repo',
      mode: 'commit',
      sha: rootSha,
      includeCommitMessages: true,
    })
    expect(commit.status).toBe(200)
    expect(commit.json).toMatchObject({ ok: true, mode: 'commit' })
    expect(commit.json.content as string).toContain('chore: seed the fixture repo')
    expect(commit.json.content as string).toContain('+export const a = 1')
  })

  it('excludes denied dotfiles even under an explicit filter', async () => {
    const res = await call(fixture!, 'POST', '/v1/git/context', {
      dir: 'repo',
      mode: 'worktree',
      paths: ['src'],
    })
    expect(res.status).toBe(200)
    const content = res.json.content as string
    // Criterion: "Denied paths excluded."
    expect(content).not.toContain('API_KEY=keep-me-out')
    expect(content).not.toContain('src/.env')
  })

  it('degrades a huge file to the stat-only marker', async () => {
    const huge = Array.from(
      { length: 4000 },
      (_, i) => 'export const v' + String(i) + ' = ' + String(i)
    ).join('\n')
    fs.writeFileSync(path.join(repoDir, 'src', 'huge.ts'), huge + '\n')
    // Staged so the worktree diff (diff HEAD) actually carries the file —
    // untracked paths never appear in git diff output.
    git(repoDir, ['add', 'src/huge.ts'])
    const res = await call(fixture!, 'POST', '/v1/git/context', {
      dir: 'repo',
      mode: 'worktree',
      statOnlyOverChars: 2000,
    })
    expect(res.status).toBe(200)
    // Criterion: "Large diffs degrade to summaries with explicit markers."
    expect(res.json.statOnly).toEqual(['src/huge.ts'])
    expect(res.json.truncated).toBe(true)
    expect(res.json.content as string).toContain('[... stat only:')
    git(repoDir, ['reset'])
    fs.rmSync(path.join(repoDir, 'src', 'huge.ts'))
  })

  it('notes untracked files in the response', async () => {
    fs.writeFileSync(path.join(repoDir, 'src', 'untracked.ts'), 'export const u = 1\n')
    const res = await call(fixture!, 'POST', '/v1/git/context', { dir: 'repo', mode: 'worktree' })
    expect(res.status).toBe(200)
    expect(res.json.untracked).toContain('src/untracked.ts')
    expect(res.json.content as string).toContain('#### Untracked')
  })

  it('maps bad requests and non-repos to the stable codes', async () => {
    const invalid = await call(fixture!, 'POST', '/v1/git/context', { dir: 'repo', mode: 'blame' })
    expect(invalid.status).toBe(400)
    expect(invalid.json.error).toBe('E_INVALID')

    const missing = await call(fixture!, 'POST', '/v1/git/context', { dir: 'repo', mode: 'commit' })
    expect(missing.status).toBe(400)
    expect(missing.json.error).toBe('E_INVALID')

    const unsafe = await call(fixture!, 'POST', '/v1/git/context', {
      dir: 'repo',
      mode: 'branch',
      base: '-c',
    })
    expect(unsafe.status).toBe(400)
    expect(unsafe.json.error).toBe('E_INVALID')

    // M19 carried over: a non-repo directory is a 404 E_NOT_FOUND.
    const nonRepo = await call(fixture!, 'POST', '/v1/git/context', {
      dir: 'plain',
      mode: 'worktree',
    })
    expect(nonRepo.status).toBe(404)
    expect(nonRepo.json.error).toBe('E_NOT_FOUND')
  })
})
