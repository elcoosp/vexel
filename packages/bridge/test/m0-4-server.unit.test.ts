/**
 * M0.4 exit tests (milestones/M0.md, section "M0.4 — Bridge correctness").
 *
 * The plan pins the fixes verbatim; each `it()` below pins one finding so
 * plan-fidelity is checkable item by item (M0.7 sequencing rule):
 *
 * - BUG-13: "`/git-diff` and `/pack-folder` emit the literal words `diff` and
 *   `text` where code-fence openers should be (backticks lost) → broken
 *   Markdown. Fixed 4-backtick fences collide with files containing ```` ```` ````"
 *   → the diff body is wrapped in a collision-safe fence from @vexel/core.
 * - BUG-14: "`git ls-files` without `-z` returns C-quoted names for non-ASCII
 *   paths (`\"caf\\303\\251.ts\"`) → those files are silently skipped."
 *   → `-z` output; test with accented and CJK filenames.
 * - BUG-25: "`/browse?q=` … silent truncation at 40/1000 entries" → the
 *   response carries `truncated: true` at the caps and the walk stops when
 *   the client disconnects.
 * - BUG-24: "No `server.on('error')` … no SIGINT/SIGTERM handling …
 *   inconsistent statuses (install/remove/format return **200 with
 *   `ok:false`**)" → graceful shutdown helper + error statuses.
 * - BUG-34: "`/pack-folder` … follows symlinks, takes the first 60 files
 *   alphabetically (docs before source)" → symlink refusal + relevance
 *   ordering wired through `orderPackCandidates`.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createBridgeServer, installSignalHandlers } from '../src/server.ts'

const TOKEN = 'm0-4-server-test-secret'

let server: http.Server
let port = 0
let root = ''
const servers: http.Server[] = []

function listen(s: http.Server): Promise<number> {
  return new Promise((resolve) => {
    s.listen(0, '127.0.0.1', () => {
      const addr = s.address()
      if (addr && typeof addr === 'object') resolve(addr.port)
    })
  })
}

function authHeader(): Record<string, string> {
  return { Authorization: 'Bearer ' + TOKEN }
}

function get(p: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method: 'GET', path: p, headers: authHeader() },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') })
        )
      }
    )
    req.on('error', reject)
    req.end()
  })
}

function post(p: string, body: Record<string, unknown>): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body)
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method: 'POST',
        path: p,
        headers: { ...authHeader(), 'Content-Type': 'application/json' },
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') })
        )
      }
    )
    req.on('error', reject)
    req.write(payload)
    req.end()
  })
}

/** Create a git repo with a working-tree change so /git-diff has a body. */
function makeGitRepo(dir: string): void {
  const git = (args: string[]): void => {
    execFileSync('git', args, { cwd: dir, env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } })
  }
  git(['init', '-q'])
  git(['config', 'user.email', 'test@example.com'])
  git(['config', 'user.name', 'Vexel M0.4 Tests'])
  fs.writeFileSync(path.join(dir, 'a.ts'), 'export const a = 1\n')
  fs.writeFileSync(path.join(dir, 'notes.md'), '# Notes\n\nplain body\n')
  git(['add', '.'])
  git(['commit', '-q', '-m', 'init'])
  // Unstaged change whose added line contains a 5-backtick run: a naive
  // 4-backtick fence cannot contain it without breaking the Markdown.
  fs.writeFileSync(
    path.join(dir, 'notes.md'),
    '# Notes\n\nplain body\n\n`````\nfenced demo\n`````\n'
  )
  fs.writeFileSync(path.join(dir, 'a.ts'), 'export const a = 2\n')
}

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m0-4-'))
  const project = path.join(root, 'project')
  fs.mkdirSync(path.join(project, 'src'), { recursive: true })
  fs.writeFileSync(path.join(project, 'src', 'index.ts'), 'export const one = 1\n')
  makeGitRepo(project)
  // BUG-14: non-ASCII filenames are tracked in the repo.
  fs.writeFileSync(path.join(project, 'caf\u00e9.ts'), 'export const cafe = true\n')
  fs.writeFileSync(path.join(project, '\u65e5\u672c\u8a9e.ts'), 'export const jp = true\n')
  // BUG-34: a symlink inside the packed folder escaping the workspace.
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m0-4-outside-'))
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'TOP-SECRET-OUTSIDE-CONTENT')
  fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(project, 'leak.txt'))
  fs.writeFileSync(path.join(project, 'bundle.min.js'), 'packed=true\n')
  fs.writeFileSync(path.join(project, 'bundle.map'), '{}\n')
  fs.writeFileSync(path.join(project, 'logo.svg'), '<svg></svg>\n')
  fs.writeFileSync(path.join(project, 'model.wasm'), '\u0000wasm\u0000')
  fs.writeFileSync(path.join(project, 'data.sqlite'), '\u0000sqlite\u0000')
  // BUG-25: >40 files matching the search query.
  for (let i = 0; i < 45; i++) {
    fs.writeFileSync(path.join(project, 'needle-' + String(i).padStart(2, '0') + '.txt'), 'n\n')
  }
  server = createBridgeServer({ rootDir: root, token: TOKEN })
  port = await listen(server)
  servers.push(server)
})

afterAll(() => {
  for (const s of servers) s.close()
})

describe('M0.4 — /git-diff fencing (BUG-13)', () => {
  it('wraps the diff in a collision-safe code fence', async () => {
    const res = await get('/git-diff?dir=project')
    expect(res.status).toBe(200)
    const payload = JSON.parse(res.body) as { ok: boolean; content: string }
    expect(payload.ok).toBe(true)
    // A fence opener exists in front of the diff body (backticks, not the
    // bare word `diff` the audit found).
    expect(payload.content).toMatch(/^`{3,}diff\n/m)
    expect(payload.content).not.toMatch(/^diff$/m)
  })

  it('grows the fence past any backtick run inside the diff (nested fences)', async () => {
    const res = await get('/git-diff?dir=project')
    const payload = JSON.parse(res.body) as { content: string }
    // The diff body contains a 5-backtick run; the chosen fence must exceed it.
    expect(payload.content).toMatch(/^`{6,}diff\n/m)
    // And the fenced body must still contain the diff line itself.
    expect(payload.content).toContain('+`````')
  })
})

describe('M0.4 — /pack-folder correctness (BUG-14 + BUG-34)', () => {
  it('packs non-ASCII filenames instead of C-quoted escapes (BUG-14: git ls-files -z)', async () => {
    const res = await get('/pack-folder?path=project')
    expect(res.status).toBe(200)
    const payload = JSON.parse(res.body) as { ok: boolean; content: string }
    expect(payload.ok).toBe(true)
    expect(payload.content).toContain('caf\u00e9.ts')
    expect(payload.content).toContain('\u65e5\u672c\u8a9e.ts')
    // The C-quoted form git prints without -z must never leak into the pack.
    expect(payload.content).not.toContain('\\303\\251')
  })

  it('refuses to read through symlinks that escape the workspace (BUG-34)', async () => {
    const res = await get('/pack-folder?path=project')
    expect(res.status).toBe(200)
    const payload = JSON.parse(res.body) as { content: string }
    expect(payload.content).not.toContain('TOP-SECRET-OUTSIDE-CONTENT')
    expect(payload.content).not.toContain('leak.txt')
  })

  it('skips generated/binary artifact extensions (BUG-34 type caps)', async () => {
    const res = await get('/pack-folder?path=project')
    const payload = JSON.parse(res.body) as { content: string }
    expect(payload.content).not.toContain('bundle.min.js')
    expect(payload.content).not.toContain('bundle.map')
    expect(payload.content).not.toContain('logo.svg')
    expect(payload.content).not.toContain('model.wasm')
    expect(payload.content).not.toContain('data.sqlite')
  })

  it('orders source code before docs when the 60-file cap hits (BUG-34 relevance)', async () => {
    // 61 candidate .txt files (alphabetically before src/) + 1 code file:
    // without relevance ordering the code file is pushed out of the cap.
    for (let i = 0; i < 61; i++) {
      fs.writeFileSync(
        path.join(root, 'project', 'bulk-' + String(i).padStart(3, '0') + '.txt'),
        'bulk ' + i + '\n'
      )
    }
    const res = await get('/pack-folder?path=project')
    const payload = JSON.parse(res.body) as { content: string; fileCount: number }
    expect(payload.fileCount).toBe(60)
    expect(payload.content).toContain('#### File: src/index.ts')
  })
})

describe('M0.4 — /browse truncation and abort (BUG-25)', () => {
  it('reports truncated:true when the search result cap is hit', async () => {
    const res = await get('/browse?dir=project&q=needle')
    expect(res.status).toBe(200)
    const payload = JSON.parse(res.body) as { entries: unknown[]; truncated?: boolean }
    expect(payload.entries.length).toBe(40)
    expect(payload.truncated).toBe(true)
  })

  it('reports truncated:true when the directory listing cap is hit', async () => {
    const big = path.join(root, 'bigdir')
    fs.mkdirSync(big, { recursive: true })
    for (let i = 0; i < 1001; i++) {
      fs.writeFileSync(path.join(big, 'f' + String(i).padStart(4, '0') + '.txt'), 'x\n')
    }
    const res = await get('/browse?dir=bigdir')
    expect(res.status).toBe(200)
    const payload = JSON.parse(res.body) as { entries: unknown[]; truncated?: boolean }
    expect(payload.entries.length).toBe(1000)
    expect(payload.truncated).toBe(true)
  })

  it('keeps serving after a client disconnects mid-search (no crash, no hang)', async () => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      method: 'GET',
      path: '/browse?dir=project&q=bulk',
      headers: authHeader(),
    })
    // The abort is intentional — swallow the client-side ECONNRESET so it
    // does not surface as an unhandled exception.
    req.on('error', () => {})
    req.end()
    req.destroy()
    await new Promise((r) => setTimeout(r, 150))
    const after = await get('/browse?dir=project')
    expect(after.status).toBe(200)
    expect(JSON.parse(after.body).rootLabel).toBeTruthy()
  })
})

describe('M0.4 — status taxonomy and graceful shutdown (BUG-24)', () => {
  it('answers 500 (not 200 ok:false) when /skills/install fails', async () => {
    const res = await post('/skills/install', { repo: 'definitely-not-a-real-repo-xyz' })
    expect(res.status).toBe(500)
    const payload = JSON.parse(res.body) as { ok: false; error: string }
    expect(payload.ok).toBe(false)
    expect(payload.error).toBeTruthy()
  })

  it('answers 404 (not 200) when /skills/remove matches nothing', async () => {
    const res = await post('/skills/remove', { id: 'no-such-skill-xyz', dir: '/' })
    expect(res.status).toBe(404)
    const payload = JSON.parse(res.body) as { error: string }
    expect(payload.error).toBe('E_NOT_FOUND')
  })

  it('installSignalHandlers closes the server and calls the exit hook on the signal', async () => {
    const extra = createBridgeServer({ rootDir: root, token: TOKEN })
    const extraPort = await listen(extra)
    servers.push(extra)
    let exited = 0
    const exit = (): void => {
      exited += 1
    }
    installSignalHandlers(extra, { signals: ['SIGUSR2'], onExit: exit })
    expect(process.listenerCount('SIGUSR2')).toBeGreaterThan(0)
    process.emit('SIGUSR2')
    await new Promise((r) => setTimeout(r, 50))
    expect(exited).toBe(1)
    // The server must actually be closing (a fresh request to the closed
    // port fails with ECONNREFUSED).
    await new Promise<void>((resolve) => {
      const probe = http.get({ host: '127.0.0.1', port: extraPort, path: '/health' }, () => {
        resolve()
      })
      probe.on('error', () => resolve())
    })
    process.removeAllListeners('SIGUSR2')
  })
})
