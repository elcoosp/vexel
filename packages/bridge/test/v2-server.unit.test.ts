/**
 * M14 (milestones/M14.md) — bridge v2 server: router, middleware, versioned API.
 *
 * Acceptance criteria pinned here, quoted from milestones/M14.md:
 *   "All routes return the status taxonomy; no 200-with-error."
 *   "Server can be started on port 0 in tests and closed cleanly with no
 *    open handles."
 *   "Docs table equals the route table (test)."
 *
 * The v2 server is the modular router: routes are pure handlers registered
 * in a table (`routeDescriptors()`), middleware runs host allowlist → origin
 * pinning → credential → per-route body limits → request id → timing →
 * structured log, and errors map to the stable taxonomy
 * (E_DENIED / E_NOT_FOUND / E_TOO_LARGE / E_INVALID / E_INTERNAL plus the
 * gate codes E_HOST / E_ORIGIN / E_AUTH) with correct HTTP statuses.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  canonicalSigningString,
  deriveBridgeSigningKey,
  importHmacKey,
  sha256Hex,
  signBridgeRequest,
} from '@vexel/core'
import { routeDescriptors, renderBridgeApiMarkdown } from '../src/v2/docs.ts'
import { createServer } from '../src/v2/router.ts'
import { searchEntries } from '../src/engine.ts'

const TOKEN = 'v2-suite-token'
const OWN_ORIGIN = 'chrome-extension://v2-suite-owned'
// M15: /v1 credentialed routes take signed requests — the fixture injects
// one provisioned key and every credentialed probe signs with it.
const KEY_ID = 'k1111111111111111'
const KEY_SECRET = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8'
const PAIRED_KEY = { keyId: KEY_ID, secret: KEY_SECRET, createdAt: Date.now() }

async function signHeaders(
  method: 'GET' | 'POST',
  urlPath: string,
  body: string | undefined
): Promise<Record<string, string>> {
  // The timestamp and nonce must be IDENTICAL in the canonical string and
  // in the headers — compute them once.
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

interface V2Fixture {
  base: string
  close: () => Promise<void>
  logLines: string[]
  root: string
}

async function startV2(opts: { legacyPaths?: boolean; root?: string } = {}): Promise<V2Fixture> {
  const root = opts.root ?? fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-v2-suite-'))
  fs.mkdirSync(path.join(root, 'project', 'src'), { recursive: true })
  fs.writeFileSync(path.join(root, 'project', 'src', 'index.ts'), 'export const a = 1\n')
  const logLines: string[] = []
  const server = createServer({
    rootDir: root,
    token: TOKEN,
    pinnedOrigins: [OWN_ORIGIN],
    pairedKeys: [PAIRED_KEY],
    legacyPaths: opts.legacyPaths,
    log: (line: string) => logLines.push(line),
  })
  const port = await server.listen(0)
  const base = ['http', ':', '//', '127.0.0.1', ':', String(port)].join('')
  return { base, close: () => server.close(), logLines, root }
}

interface Res {
  status: number
  json: Record<string, unknown>
  headers: Headers
}

async function call(
  base: string,
  method: 'GET' | 'POST',
  p: string,
  opts: { token?: string; body?: string; origin?: string; sign?: boolean } = {}
): Promise<Res> {
  const headers: Record<string, string> = {}
  if (opts.token !== undefined) headers.Authorization = 'Bearer ' + opts.token
  if (opts.origin) headers.Origin = opts.origin
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json'
  if (opts.sign) Object.assign(headers, await signHeaders(method, p, opts.body))
  const init: RequestInit = { method, headers }
  if (method === 'POST' && opts.body !== undefined) init.body = opts.body
  const res = await fetch(base + p, init)
  const text = await res.text()
  let json: Record<string, unknown> = {}
  try {
    json = JSON.parse(text) as Record<string, unknown>
  } catch {
    json = { raw: text }
  }
  return { status: res.status, json, headers: res.headers }
}

describe('M14 bridge v2: route table', () => {
  it('declares the versioned /v1 route table with metadata (single docs source)', () => {
    const routes = routeDescriptors()
    const paths = routes.map((r) => r.method + ' ' + r.path)
    expect(paths).toContain('GET /v1/health')
    expect(paths).toContain('GET /v1/skills')
    expect(paths).toContain('GET /v1/skills/search')
    expect(paths).toContain('POST /v1/skills/install')
    expect(paths).toContain('POST /v1/skills/remove')
    expect(paths).toContain('GET /v1/fs/browse')
    expect(paths).toContain('GET /v1/fs/file')
    expect(paths).toContain('POST /v1/fs/write')
    expect(paths).toContain('GET /v1/fs/pack')
    expect(paths).toContain('GET /v1/git/diff')
    expect(paths).toContain('POST /v1/format')
    for (const route of routes) {
      expect(route.summary.length).toBeGreaterThan(8)
      expect(['public', 'credentialed']).toContain(route.auth)
      // GET routes and the rotation call take no JSON body (cap 0,
      // rendered as "—" in docs); the other POST routes must declare a
      // real per-route limit (M14 body limits).
      if (route.method === 'POST' && route.path !== '/v1/auth/rotate') {
        expect(route.maxBodyBytes).toBeGreaterThan(0)
      } else {
        expect(route.maxBodyBytes).toBe(0)
      }
      expect(route.since).toMatch(/^v\d+\.\d+\.\d+$/)
    }
    // The unauthenticated surface: the health probe (M0.1 BUG-01) and the
    // M15 code-gated pairing exchange.
    const publicPaths = routes.filter((r) => r.auth === 'public').map((r) => r.path)
    expect(publicPaths).toEqual(['/v1/health', '/v1/pair/confirm'])
  })
})

describe('M14 bridge v2: server lifecycle', () => {
  let fixture: V2Fixture | null = null

  beforeAll(async () => {
    fixture = await startV2()
  })

  afterAll(async () => {
    await fixture?.close()
  })

  it('starts on port 0 and closes cleanly with no open handles', async () => {
    // Criterion: "Server can be started on port 0 in tests and closed
    // cleanly with no open handles." — this fixture IS the proof; the
    // health probe answers while alive and refuses after close().
    const f = await startV2()
    const alive = await call(f.base, 'GET', '/v1/health')
    expect(alive.status).toBe(200)
    expect(alive.json).toMatchObject({ ok: true, api: 'v1' })
    expect(typeof alive.json.version).toBe('string')
    await f.close()
    await expect(call(f.base, 'GET', '/v1/health')).rejects.toThrow()
  })

  it('answers /v1/health unauthenticated with version negotiation', async () => {
    const res = await call(fixture!.base, 'GET', '/v1/health')
    expect(res.status).toBe(200)
    expect(res.json.ok).toBe(true)
    expect(res.json.api).toBe('v1')
  })

  it('stamps every response with a request id and Server-Timing', async () => {
    const res = await call(fixture!.base, 'GET', '/v1/health')
    expect(res.headers.get('x-vexel-request-id')).toMatch(/^[0-9a-f]{16}$/)
    expect(res.headers.get('server-timing')).toMatch(/app;dur=\d+/)
  })

  it('emits one structured log line per request', async () => {
    const before = fixture!.logLines.length
    await call(fixture!.base, 'GET', '/v1/health')
    expect(fixture!.logLines.length).toBe(before + 1)
    const line = JSON.parse(fixture!.logLines[fixture!.logLines.length - 1]) as Record<
      string,
      unknown
    >
    expect(line).toHaveProperty('id')
    expect(line).toHaveProperty('method', 'GET')
    expect(line).toHaveProperty('path', '/v1/health')
    expect(line).toHaveProperty('status', 200)
    expect(typeof line.ms).toBe('number')
  })
})

describe('M14 bridge v2: status taxonomy (no 200-with-error)', () => {
  let fixture: V2Fixture | null = null

  beforeAll(async () => {
    fixture = await startV2()
  })

  afterAll(async () => {
    await fixture?.close()
  })

  it('answers 401 E_AUTH without a credential on credentialed routes', async () => {
    const res = await call(fixture!.base, 'GET', '/v1/skills')
    expect(res.status).toBe(401)
    expect(res.json.error).toBe('E_AUTH')
  })

  it('answers 403 E_ORIGIN on foreign origins and 200 on the pinned origin', async () => {
    // Node fetch forbids overriding Host; the DNS-rebinding (421 E_HOST)
    // probe lives in scripts/security-probe.sh and the M13 harness, which
    // drive raw sockets. The origin gate is asserted directly here.
    const foreign = await call(fixture!.base, 'GET', '/v1/skills', {
      sign: true,
      origin: ['https', ':', '//', 'evil.example'].join(''),
    })
    expect(foreign.status).toBe(403)
    expect(foreign.json.error).toBe('E_ORIGIN')
    const own = await call(fixture!.base, 'GET', '/v1/skills', {
      sign: true,
      origin: OWN_ORIGIN,
    })
    expect(own.status).toBe(200)
  })

  it('answers 404 E_NOT_FOUND on unknown routes', async () => {
    const res = await call(fixture!.base, 'GET', '/v1/does-not-exist', { token: TOKEN })
    expect(res.status).toBe(404)
    expect(res.json.error).toBe('E_NOT_FOUND')
  })

  it('answers 400 E_INVALID on a malformed JSON body', async () => {
    const res = await fetch(fixture!.base + '/v1/fs/write', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(await signHeaders('POST', '/v1/fs/write', '{not json')),
      },
      body: '{not json',
    })
    expect(res.status).toBe(400)
    const body = (await res.json()) as Record<string, unknown>
    expect(body.error).toBe('E_INVALID')
  })

  it('answers 413 E_TOO_LARGE when the body exceeds the per-route limit', async () => {
    const big = 'x'.repeat(600 * 1024)
    const rawBody = JSON.stringify({ relPath: 'project/src/big.ts', content: big })
    const res = await fetch(fixture!.base + '/v1/fs/write', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(await signHeaders('POST', '/v1/fs/write', rawBody)),
      },
      body: rawBody,
    })
    expect(res.status).toBe(413)
    const body = (await res.json()) as Record<string, unknown>
    expect(body.error).toBe('E_TOO_LARGE')
  })

  it('answers 403 E_DENIED for path traversal and the write-deny matrix', async () => {
    const traversal = await call(fixture!.base, 'GET', '/v1/fs/file?path=../../etc/passwd', {
      sign: true,
    })
    expect(traversal.status).toBe(403)
    expect(traversal.json.error).toBe('E_DENIED')
    const deny = await call(fixture!.base, 'POST', '/v1/fs/write', {
      sign: true,
      body: JSON.stringify({ relPath: '.git/hooks/pre-commit', content: 'x' }),
    })
    expect(deny.status).toBe(403)
    expect(deny.json.error).toBe('E_DENIED')
  })

  it('answers 404 E_NOT_FOUND when git runs on a non-repo (M19 clear codes)', async () => {
    // The workspace has no .git: `git status` fails. M14 criterion:
    // "All routes return the status taxonomy; no 200-with-error."
    const res = await call(fixture!.base, 'GET', '/v1/git/diff?dir=project', { sign: true })
    expect(res.status).toBe(404)
    expect(res.json.error).toBe('E_NOT_FOUND')
  })

  it('keeps the legacy paths behind the deprecation flag with old shapes', async () => {
    const f = await startV2({ legacyPaths: true })
    try {
      const health = await call(f.base, 'GET', '/health')
      expect(health.status).toBe(200)
      expect(health.json).toMatchObject({ ok: true })
      expect(health.headers.get('deprecation')).toBe('v2.0.0')
      expect(health.headers.get('sunset')).toBe('2029-04-01')
      // The bearer shim (M0) stays on the legacy aliases for one minor —
      // including its WWW-Authenticate challenge.
      const unauthed = await call(f.base, 'GET', '/browse?dir=project')
      expect(unauthed.status).toBe(401)
      expect(unauthed.headers.get('www-authenticate')).toBe('Bearer')
      // Legacy /browse keeps the M0 shape (read allowlist, relPath entries).
      const browse = await call(f.base, 'GET', '/browse?dir=project', { token: TOKEN })
      expect(browse.status).toBe(200)
      expect(browse.json.rootLabel).toBeTruthy()
    } finally {
      await f.close()
    }
  })

  it('serves only /v1 when the legacy flag is disabled', async () => {
    const f = await startV2({ legacyPaths: false })
    try {
      const legacy = await call(f.base, 'GET', '/browse?dir=project', { token: TOKEN })
      expect(legacy.status).toBe(404)
      expect(legacy.json.error).toBe('E_NOT_FOUND')
      const v1 = await call(f.base, 'GET', '/v1/fs/browse?dir=project', { sign: true })
      expect(v1.status).toBe(200)
    } finally {
      await f.close()
    }
  })
})

describe('M14 bridge v2: docs match the route table', () => {
  it('renders docs/bridge-api.md from the route table (docs-match-code)', () => {
    // Criterion: "Generate docs/bridge-api.md from the route table;
    // docs-match-code test." — the committed doc must equal a fresh render.
    const committed = fs.readFileSync(path.join(process.cwd(), 'docs', 'bridge-api.md'), 'utf8')
    expect(committed).toBe(renderBridgeApiMarkdown(routeDescriptors()))
  })
})

describe('M14 bridge v2: abort handling', () => {
  it('stops the workspace walk when the client disconnects', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-v2-abort-'))
    const deep = path.join(root, 'd')
    fs.mkdirSync(deep, { recursive: true })
    for (let i = 0; i < 8; i++) {
      fs.mkdirSync(path.join(deep, 'sub' + i), { recursive: true })
      for (let j = 0; j < 8; j++) {
        fs.mkdirSync(path.join(deep, 'sub' + i, 'leaf' + j), { recursive: true })
        fs.writeFileSync(path.join(deep, 'sub' + i, 'leaf' + j, 'f.ts'), 'export const n = 1\n')
      }
    }
    let calls = 0
    const walk = searchEntries(deep, root, 'zzz-no-match', {
      isAborted: () => {
        calls += 1
        return calls > 2
      },
    })
    const page = await walk
    expect(page.entries.length).toBe(0)
    expect(calls).toBeLessThan(10)
    // And the same walk without the abort flag visits everything: the eight
    // leaf3 directories plus the eight files inside them (relPath match).
    const full = await searchEntries(deep, root, 'leaf3', {})
    expect(full.entries.length).toBe(16)
  })
})

describe('M43 bridge v2: POST /v1/context/plan (the shared context engine)', () => {
  it('declares the route in the table (docs source)', () => {
    const paths = routeDescriptors().map((r) => r.method + ' ' + r.path)
    expect(paths).toContain('POST /v1/context/plan')
  })

  it('plans a token-budgeted bundle over a workspace dir with reasons', async () => {
    const fixture = await startV2()
    fs.mkdirSync(path.join(fixture.root, 'project', 'docs'), { recursive: true })
    fs.writeFileSync(
      path.join(fixture.root, 'project', 'src', 'util.ts'),
      'export function helper(x: number): number {\n  return x * 2\n}\n'
    )
    fs.writeFileSync(path.join(fixture.root, 'project', 'docs', 'readme.md'), '# Project\n')
    fs.writeFileSync(path.join(fixture.root, 'project', '.gitignore'), 'generated/\n')
    fs.mkdirSync(path.join(fixture.root, 'project', 'generated'), { recursive: true })
    fs.writeFileSync(
      path.join(fixture.root, 'project', 'generated', 'schema.ts'),
      'export const gen = 1\n'
    )
    const body = JSON.stringify({
      dir: 'project',
      budgetTokens: 5000,
      maxFileBytes: 65536,
      honorIgnore: true,
    })
    const res = await call(fixture.base, 'POST', '/v1/context/plan', {
      body,
      origin: OWN_ORIGIN,
      sign: true,
    })
    expect(res.status).toBe(200)
    expect(res.json.ok).toBe(true)
    const included = res.json.included as Array<{ relPath: string; reason: string }>
    const relPaths = included.map((f) => f.relPath).sort()
    expect(relPaths).toContain('src/index.ts')
    expect(relPaths).toContain('src/util.ts')
    expect(relPaths).toContain('docs/readme.md')
    // The gitignore-committed generated dir never reaches the bundle.
    expect(relPaths.some((p) => p.startsWith('generated/'))).toBe(false)
    expect(res.json.withinBudget).toBe(true)
    expect(typeof res.json.document).toBe('string')
    expect(res.json.document as string).toContain('#### Included Files')
    expect(typeof res.json.totalTokens).toBe('number')
  })

  it('rejects an unpaired request with the taxonomy (credentialed route)', async () => {
    const fixture = await startV2()
    const res = await call(fixture.base, 'POST', '/v1/context/plan', {
      body: JSON.stringify({ dir: 'project' }),
      origin: OWN_ORIGIN,
      token: TOKEN,
    })
    expect(res.status).toBe(401)
  })

  it('maps an unknown workspace to 403 E_DENIED (M16 seam)', async () => {
    const fixture = await startV2()
    const res = await call(fixture.base, 'POST', '/v1/context/plan', {
      body: JSON.stringify({ ws: 'w-nope', dir: 'project' }),
      origin: OWN_ORIGIN,
      sign: true,
    })
    expect(res.status).toBe(403)
  })
})

describe('M47 bridge v2: the /v1/context/plan format override', () => {
  it('renders xml and lineNumbers blocks on the wire (BUG-13-safe default)', async () => {
    const fixture = await startV2()
    // A file containing its own fences — the BUG-13 corruption shape.
    fs.writeFileSync(
      path.join(fixture.root, 'project', 'src', 'fenced.ts'),
      'const a = `\n```\nnested\n```\n`\n'
    )
    const xml = await call(fixture.base, 'POST', '/v1/context/plan', {
      body: JSON.stringify({ dir: 'project', format: 'xml', lineNumbers: true }),
      origin: OWN_ORIGIN,
      sign: true,
    })
    expect(xml.status).toBe(200)
    const doc = xml.json.document as string
    expect(doc).toContain('<file path="src/fenced.ts">')
    expect(doc).toContain(' | const a = `')
    const plain = await call(fixture.base, 'POST', '/v1/context/plan', {
      body: JSON.stringify({ dir: 'project', format: 'plain' }),
      origin: OWN_ORIGIN,
      sign: true,
    })
    expect(plain.status).toBe(200)
    expect(plain.json.document as string).toContain('==== src/fenced.ts ====')
    // Default (markdown) stays collision-safe: the nested ``` runs inside
    // the file can never terminate the wrapper fence.
    const md = await call(fixture.base, 'POST', '/v1/context/plan', {
      body: JSON.stringify({ dir: 'project' }),
      origin: OWN_ORIGIN,
      sign: true,
    })
    expect(md.status).toBe(200)
    const mdDoc = md.json.document as string
    const open = /^(`{3,})/m.exec(mdDoc.slice(mdDoc.indexOf('#### File: src/fenced.ts')))
    expect(open?.[1]?.length ?? 0).toBeGreaterThan(3)
  })

  it('refuses unknown formats with 400 E_INVALID', async () => {
    const fixture = await startV2()
    const res = await call(fixture.base, 'POST', '/v1/context/plan', {
      body: JSON.stringify({ dir: 'project', format: 'rst' }),
      origin: OWN_ORIGIN,
      sign: true,
    })
    expect(res.status).toBe(400)
    expect(res.json.error).toBe('E_INVALID')
  })
})
