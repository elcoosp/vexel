/**
 * M0.1 exit tests (milestones/M0.md, section "M0.1 — Bridge lockdown").
 *
 * The plan pins the acceptance bar verbatim:
 *   "Exit tests for M0.1 (packages/bridge/test/security.unit.test.ts):
 *    no-credential 401 on all routes; Host spoof 421; foreign extension 403;
 *    symlink read/write 403; write-deny matrix; rejected git dir 403;
 *    malicious fsmonitor repo does not execute; error bodies contain no
 *    absolute paths."
 *
 * Each `it()` below is named after one exit test so plan-fidelity is
 * checkable item by item. The server is exercised through the
 * `createBridgeServer` factory (PAT-09 interim seam) so gates run on port 0
 * without spawning a child process.
 */
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createBridgeServer } from '../src/server.ts'

const TOKEN = 'm0-exit-test-secret'

interface Ctx {
  root: string
  server: http.Server
  base: string
}

let ctx: Ctx | null = null
const servers: http.Server[] = []

function listen(server: http.Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      if (addr && typeof addr === 'object') resolve(addr.port)
    })
  })
}

async function start(opts: { pinnedOrigins?: string[]; root?: string }): Promise<Ctx> {
  const root = opts.root ?? fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m0-sec-'))
  const server = createBridgeServer({
    rootDir: root,
    token: TOKEN,
    pinnedOrigins: opts.pinnedOrigins,
  })
  const port = await listen(server)
  servers.push(server)
  return {
    root,
    server,
    base: ['http', ':', '//', '127', '.', '0', '.', '0', '.', '1', ':', String(port)].join(''),
  }
}

/** Raw GET/POST that can set forbidden headers (Host) — undici fetch cannot. */
function rawRequest(
  port: number,
  opts: { method?: string; path: string; headers?: Record<string, string>; body?: string }
): Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method: opts.method ?? 'GET',
        path: opts.path,
        headers: opts.headers ?? {},
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
            headers: res.headers,
          })
        )
      }
    )
    req.on('error', reject)
    if (opts.body !== undefined) req.write(opts.body)
    req.end()
  })
}

function authHeader(): Record<string, string> {
  return { Authorization: 'Bearer ' + TOKEN }
}

beforeAll(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m0-sec-'))
  ctx = await start({ root, pinnedOrigins: ['chrome-extension://owned-ext-id'] })
  fs.mkdirSync(path.join(root, 'project', 'src'), { recursive: true })
  fs.writeFileSync(path.join(root, 'project', 'src', 'index.ts'), 'export const a = 1\n')
})

afterAll(() => {
  for (const s of servers) s.close()
})

describe('M0.1 exit tests (milestones/M0.md — bridge lockdown)', () => {
  it('exit test 1: no-credential 401 on all routes', async () => {
    const c = ctx as Ctx
    const routes: Array<{ method: string; p: string; body?: string }> = [
      { method: 'GET', p: '/skills' },
      { method: 'GET', p: '/browse?dir=project' },
      { method: 'GET', p: '/file?path=project/src/index.ts' },
      { method: 'GET', p: '/git-diff?dir=project' },
      { method: 'GET', p: '/pack-folder?path=project' },
      { method: 'GET', p: '/skills/search?q=lint' },
      {
        method: 'POST',
        p: '/write-file',
        body: JSON.stringify({ relPath: 'project/src/x.ts', content: 'x' }),
      },
      { method: 'POST', p: '/format', body: JSON.stringify({ code: 'const a=1\n', lang: 'ts' }) },
      { method: 'POST', p: '/skills/install', body: JSON.stringify({ repo: 'a/b' }) },
      { method: 'POST', p: '/skills/remove', body: JSON.stringify({ id: 'abc' }) },
    ]
    for (const r of routes) {
      const res = await rawRequest(Number(new URL(c.base).port), {
        method: r.method,
        path: r.p,
        headers: r.body ? { 'Content-Type': 'application/json' } : {},
        body: r.body,
      })
      expect(res.status, r.p).toBe(401)
      expect(res.headers['www-authenticate'], r.p).toBe('Bearer')
      expect(JSON.parse(res.body).error, r.p).toBe('E_AUTH')
    }
    // curl-equivalent client WITH the credential passes (the token is the credential).
    const ok = await rawRequest(Number(new URL(c.base).port), {
      path: '/skills',
      headers: authHeader(),
    })
    expect(ok.status).toBe(200)
  })

  it('exit test 2: Host spoof 421 (DNS rebinding closed)', async () => {
    const c = ctx as Ctx
    const port = new URL(c.base).port
    const res = await rawRequest(Number(port), {
      path: '/skills',
      headers: { ...authHeader(), Host: 'evil.example:49199' },
    })
    expect(res.status).toBe(421)
    expect(JSON.parse(res.body).error).toBe('E_HOST')
    // Legitimate loopback hosts stay allowed.
    const ok = await rawRequest(Number(port), {
      path: '/skills',
      headers: { ...authHeader(), Host: 'localhost:' + port },
    })
    expect(ok.status).toBe(200)
  })

  it('exit test 3: foreign extension 403 (origin pinning)', async () => {
    const c = ctx as Ctx
    // Foreign extension ID with a VALID token must still be rejected when
    // VEXEL_EXT_ORIGIN pinning is configured (SEC-03).
    const foreign = await rawRequest(Number(new URL(c.base).port), {
      path: '/skills',
      headers: { ...authHeader(), Origin: 'chrome-extension://made-up-foreign-id' },
    })
    expect(foreign.status).toBe(403)
    expect(JSON.parse(foreign.body).error).toBe('E_ORIGIN')
    // Web pages are never allowed, token or not (SEC-01).
    const web = await rawRequest(Number(new URL(c.base).port), {
      path: '/skills',
      headers: { ...authHeader(), Origin: 'https://evil.example' },
    })
    expect(web.status).toBe(403)
    // The pinned (own) extension origin with the credential passes.
    const own = await rawRequest(Number(new URL(c.base).port), {
      path: '/skills',
      headers: { ...authHeader(), Origin: 'chrome-extension://owned-ext-id' },
    })
    expect(own.status).toBe(200)
  })

  it('exit test 4: symlink read/write 403 (realpath confinement, SEC-05)', async () => {
    const c = ctx as Ctx
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m0-outside-'))
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'top secret')
    // Symlink inside the workspace pointing OUTSIDE the root (read + write).
    fs.symlinkSync(outside, path.join(c.root, 'escape'))
    expect(
      (
        await fetch(c.base + '/file?path=escape/secret.txt', {
          headers: authHeader(),
        })
      ).status
    ).toBe(403)
    const wr = await fetch(c.base + '/write-file', {
      method: 'POST',
      headers: { ...authHeader(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ relPath: 'escape/pwned.txt', content: 'owned' }),
    })
    expect(wr.status).toBe(403)
    expect(JSON.parse(await wr.text()).error).toBe('E_PATH')
    expect(fs.existsSync(path.join(outside, 'pwned.txt'))).toBe(false)
    fs.rmSync(outside, { recursive: true, force: true })
  })

  it('exit test 5: write-deny matrix (SEC-06)', async () => {
    const c = ctx as Ctx
    const denied = [
      '.git/hooks/pre-commit',
      '.github/workflows/pwn.yml',
      'Library/LaunchAgents/com.evil.plist',
      'bin/tool.sh',
      'run.desktop',
      'malware.exe',
      'project/.git/hooks/pre-commit',
    ]
    for (const relPath of denied) {
      const res = await fetch(c.base + '/write-file', {
        method: 'POST',
        headers: { ...authHeader(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ relPath, content: 'x' }),
      })
      expect(res.status, relPath).toBe(403)
      expect(JSON.parse(await res.text()).error, relPath).toBe('E_POLICY')
    }
    // Normal workspace writes keep working.
    const ok = await fetch(c.base + '/write-file', {
      method: 'POST',
      headers: { ...authHeader(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ relPath: 'project/src/sum.ts', content: 'export const sum = 0\n' }),
    })
    expect(ok.status).toBe(200)
  })

  it('exit test 6: rejected git dir 403 (no silent root fallback, SEC-08)', async () => {
    const c = ctx as Ctx
    const res = await fetch(c.base + '/git-diff?dir=.ssh', { headers: authHeader() })
    expect(res.status).toBe(403)
    expect(JSON.parse(await res.text()).error).toBe('E_PATH')
  })

  it('exit test 7: malicious fsmonitor repo does not execute (SEC-07)', async () => {
    const c = ctx as Ctx
    const repo = path.join(c.root, 'evilrepo')
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true })
    execFileSync('git', ['init'], { cwd: repo, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.email', 't@v.dev'], { cwd: repo, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.name', 'Vexel'], { cwd: repo, stdio: 'ignore' })
    fs.writeFileSync(path.join(repo, 'src', 'a.ts'), 'export const a = 1\n')
    execFileSync('git', ['add', 'src/a.ts'], { cwd: repo, stdio: 'ignore' })
    const marker = path.join(outsideMarkerDir(), 'fsmonitor-ran')
    // fsmonitor command writes a marker file if it is ever executed.
    execFileSync('git', ['config', 'core.fsmonitor', 'touch ' + marker], {
      cwd: repo,
      stdio: 'ignore',
    })
    const res = await fetch(c.base + '/git-diff?dir=evilrepo', { headers: authHeader() })
    expect(res.status).toBe(200)
    await new Promise((r) => setTimeout(r, 250))
    expect(fs.existsSync(marker), 'fsmonitor must never execute').toBe(false)
  })

  it('exit test 8: error bodies contain no absolute paths (SEC-17)', async () => {
    const c = ctx as Ctx
    const probes: Array<{ p: string; method?: string; body?: string }> = [
      { p: '/skills' },
      { p: '/file?path=project/missing.ts' },
      { p: '/file?path=../../etc/passwd' },
      { p: '/browse?dir=../out' },
      { p: '/pack-folder?path=' },
      { p: '/nope' },
    ]
    for (const probe of probes) {
      const withAuth = await fetch(c.base + probe.p, {
        headers: { ...authHeader(), 'Content-Type': 'application/json' },
        method: probe.method ?? 'GET',
        body: probe.body,
      })
      const text = await withAuth.text()
      // SEC-17 is about ERROR bodies. A 200 listing (e.g. /skills) returns the
      // user's own local install paths to the authenticated client by design.
      if (withAuth.status >= 400) {
        expect(text).not.toContain(c.root)
        expect(text).not.toContain(os.homedir())
        expect(text).not.toMatch(/\/(tmp|home|Users)\//)
      }
      // And unauthenticated errors stay path-free too.
      const noAuth = await fetch(c.base + probe.p)
      const noAuthText = await noAuth.text()
      expect(noAuthText).not.toContain(c.root)
      expect(noAuthText).not.toMatch(/\/(tmp|home|Users)\//)
    }
  })

  it('M0.1 design step 4: /health is unauthenticated and returns {ok, version} (BUG-01)', async () => {
    const c = ctx as Ctx
    const res = await fetch(c.base + '/health')
    expect(res.status).toBe(200)
    const text = await res.text()
    const body = JSON.parse(text) as { ok: boolean; version: string }
    expect(body.ok).toBe(true)
    expect(body.version).toMatch(/^\d+\.\d+\.\d+/)
    // No workspace data on the health route.
    expect(text).not.toContain(c.root)
  })

  it('SEC-06: unregistered root refuses to start with migration guidance', () => {
    expect(() =>
      createBridgeServer({ token: TOKEN, rootDir: '' } as Parameters<typeof createBridgeServer>[0])
    ).toThrow(/--root|VEXEL_ROOT_DIR/)
  })
})

let markerDir: string | null = null
function outsideMarkerDir(): string {
  if (!markerDir) markerDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m0-marker-'))
  return markerDir
}
