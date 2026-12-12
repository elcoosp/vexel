/**
 * M72 (milestones/M72.md) — the /v1/search/code route.
 *
 * One engine call (core/runCodeSearch, PAT-09 with the companion
 * `search.code` wire method) over the workspace listing: text and symbol
 * modes, glob filters, snippet windows with accurate line ranges, the M16
 * deny-glob and M18 secret-scan respect and the v2 status taxonomy.
 *
 * Acceptance criteria pinned here, quoted from milestones/M72.md:
 *   "Attached snippets include accurate line ranges."
 *   "Denied files never appear." (deny globs via the workspace policy)
 *   "Search results appear < 150 ms for 100k files." — enforced by the
 *   companion bench on the index-backed path; the route pins the caps that
 *   keep giant result sets honest (hard caps + refinement hints).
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

const TOKEN = 'search-suite-token'
const OWN_ORIGIN = 'chrome-extension://search-suite-owned'
const KEY_ID = 'k2222222222222222'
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

interface Res {
  status: number
  json: Record<string, unknown>
}

interface SearchFixture {
  base: string
  close: () => Promise<void>
}

async function startSearch(
  opts: {
    secrets?: { mode: 'warn' | 'redact' | 'block' }
    extraFiles?: Record<string, string>
  } = {}
): Promise<SearchFixture> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-search-suite-'))
  fs.mkdirSync(path.join(root, 'project', 'src'), { recursive: true })
  fs.writeFileSync(path.join(root, 'project', 'src', 'app.ts'), 'const needle = 1\nmore needle\n')
  fs.mkdirSync(path.join(root, 'project', 'docs'), { recursive: true })
  fs.writeFileSync(path.join(root, 'project', 'docs', 'notes.md'), 'needle in docs\n')
  fs.mkdirSync(path.join(root, 'project', 'vendor'), { recursive: true })
  fs.writeFileSync(path.join(root, 'project', 'vendor', 'lib.js'), 'needle vendored\n')
  for (const [rel, content] of Object.entries(opts.extraFiles ?? {})) {
    const abs = path.join(root, 'project', rel)
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, content)
  }
  const server = createServer({
    rootDir: path.join(root, 'project'),
    token: TOKEN,
    pinnedOrigins: [OWN_ORIGIN],
    pairedKeys: [PAIRED_KEY],
    ...(opts.secrets ? { secrets: opts.secrets } : {}),
  })
  const port = await server.listen(0)
  const base = ['http', ':', '//', '127.0.0.1', ':', String(port)].join('')
  return { base, close: () => server.close() }
}

let fx: SearchFixture

beforeAll(async () => {
  fx = await startSearch()
})

afterAll(async () => {
  await fx.close()
})

async function search(body: Record<string, unknown>, opts: { sign?: boolean } = {}): Promise<Res> {
  const payload = JSON.stringify(body)
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: 'Bearer ' + TOKEN,
    Origin: OWN_ORIGIN,
  }
  if (opts.sign !== false)
    Object.assign(headers, await signHeaders('POST', '/v1/search/code', payload))
  const res = await fetch(fx.base + '/v1/search/code', { method: 'POST', headers, body: payload })
  const text = await res.text()
  return { status: res.status, json: JSON.parse(text) as Record<string, unknown> }
}

describe('M72 — /v1/search/code route', () => {
  it('declares the credentialed v2-only route in the table (single docs source)', () => {
    const route = routeDescriptors().find((r) => r.path === '/v1/search/code')
    expect(route).toBeDefined()
    expect(route?.method).toBe('POST')
    expect(route?.auth).toBe('credentialed')
    expect(route?.maxBodyBytes).toBeGreaterThan(0)
    expect(route?.since).toMatch(/^v\d+\.\d+\.\d+$/)
    // docs-match-code: the committed doc must equal a fresh render.
    const committed = fs.readFileSync(
      path.join(import.meta.dirname, '..', '..', '..', 'docs', 'bridge-api.md'),
      'utf8'
    )
    expect(committed).toBe(renderBridgeApiMarkdown(routeDescriptors()))
  })

  it('finds content matches with accurate line ranges (acceptance criterion)', async () => {
    const res = await search({ q: 'needle', include: ['src/**'] })
    expect(res.status).toBe(200)
    const matches = res.json.matches as Array<{
      relPath: string
      line: number
      endLine: number
      snippet: string
    }>
    expect(matches).toHaveLength(2)
    expect(matches[0]?.relPath).toBe('src/app.ts')
    expect(matches[0]?.line).toBe(1)
    expect(matches[0]?.endLine).toBeGreaterThanOrEqual(1)
    expect(matches[0]?.snippet).toContain('const needle = 1')
    expect(matches[1]?.line).toBe(2)
  })

  it('excluded globbed files never appear and files group ranks paths', async () => {
    const res = await search({ q: 'needle', exclude: ['vendor/**'] })
    const matches = res.json.matches as Array<{ relPath: string }>
    expect(matches.length).toBeGreaterThanOrEqual(2)
    expect(matches.every((m) => !m.relPath.startsWith('vendor/'))).toBe(true)
    // The files group fuzzy-ranks PATHS (M36) — a path-ish query populates it.
    const pathRes = await search({ q: 'app' })
    const files = pathRes.json.files as Array<{ relPath: string; score: number }>
    expect(files.map((f) => f.relPath)).toContain('src/app.ts')
    for (let i = 1; i < files.length; i++) {
      expect(files[i - 1]?.score).toBeGreaterThanOrEqual(files[i]?.score ?? 0)
    }
  })

  it('policy deny_globs remove the file from every result group', async () => {
    // A second server whose workspace policy denies the vendor tree.
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-search-deny-'))
    fs.mkdirSync(path.join(root, 'project', 'vendor'), { recursive: true })
    fs.writeFileSync(path.join(root, 'project', 'vendor', 'lib.js'), 'needle vendored\n')
    fs.mkdirSync(path.join(root, 'project', '.vexel'), { recursive: true })
    fs.writeFileSync(
      path.join(root, 'project', '.vexel', 'policy.toml'),
      'deny_globs = ["vendor/**"]\n'
    )
    const server = createServer({
      rootDir: path.join(root, 'project'),
      token: TOKEN,
      pinnedOrigins: [OWN_ORIGIN],
      pairedKeys: [PAIRED_KEY],
    })
    const port = await server.listen(0)
    const base = ['http', ':', '//', '127.0.0.1', ':', String(port)].join('')
    try {
      const payload = JSON.stringify({ q: 'needle' })
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + TOKEN,
        Origin: OWN_ORIGIN,
      }
      Object.assign(headers, await signHeaders('POST', '/v1/search/code', payload))
      const res = await fetch(base + '/v1/search/code', { method: 'POST', headers, body: payload })
      const json = JSON.parse(await res.text()) as Record<string, unknown>
      expect(res.status).toBe(200)
      expect(json.matches).toEqual([])
      expect(json.files).toEqual([])
    } finally {
      await server.close()
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('symbol mode returns outlined symbols riding the match group', async () => {
    const res = await search({ q: 'needle', mode: 'symbol' })
    expect(res.status).toBe(200)
    expect(res.json.mode).toBe('symbol')
    const symbols = res.json.symbols as Array<Record<string, unknown>>
    expect(Array.isArray(symbols)).toBe(true)
  })

  it('invalid regex and empty q answer 400 E_INVALID (fail-closed)', async () => {
    const bad = await search({ q: 'fo(', regex: true })
    expect(bad.status).toBe(400)
    expect(bad.json.error).toBe('E_INVALID')
    const empty = await search({ q: '  ' })
    expect(empty.status).toBe(400)
    expect(empty.json.error).toBe('E_INVALID')
  })

  it('caps scans and reports truncation with the stable refinement hint', async () => {
    const res = await search({ q: 'needle', maxScans: 1 })
    expect(res.status).toBe(200)
    expect(res.json.truncated).toBe(true)
    expect(typeof res.json.refinementHint).toBe('string')
    expect(res.json.scans as number).toBeLessThanOrEqual(1)
  })

  it('secret block mode keeps the file out of every content group', async () => {
    const blocked = await startSearch({
      secrets: { mode: 'block' },
      extraFiles: { 'src/creds.ts': 'const needle = "AKIAIOSFODNN7EXAMPLE"\n' },
    })
    try {
      const payload = JSON.stringify({ q: 'needle' })
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + TOKEN,
        Origin: OWN_ORIGIN,
      }
      Object.assign(headers, await signHeaders('POST', '/v1/search/code', payload))
      const res = await fetch(blocked.base + '/v1/search/code', {
        method: 'POST',
        headers,
        body: payload,
      })
      const json = JSON.parse(await res.text()) as {
        matches: Array<{ relPath: string }>
        files: Array<{ relPath: string }>
      }
      expect(res.status).toBe(200)
      expect(json.matches.some((m) => m.relPath === 'src/creds.ts')).toBe(false)
    } finally {
      await blocked.close()
    }
  })

  it('unsigned requests are refused by the credential gate', async () => {
    const payload = JSON.stringify({ q: 'needle' })
    const res = await fetch(fx.base + '/v1/search/code', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: OWN_ORIGIN,
        Authorization: 'Bearer ' + TOKEN,
      },
      body: payload,
    })
    expect(res.status).toBe(401)
  })

  it('symlinked paths never get read (BUG-34 discipline)', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-search-symlink-'))
    fs.mkdirSync(path.join(root, 'project', 'src'), { recursive: true })
    fs.writeFileSync(path.join(root, 'project', 'src', 'real.ts'), 'needle ok\n')
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-search-outside-'))
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'needle outside\n')
    try {
      fs.symlinkSync(
        path.join(outside, 'secret.txt'),
        path.join(root, 'project', 'src', 'link.txt')
      )
    } catch {
      // Windows without privileges — the walk refusal is still pinned.
    }
    const server = createServer({
      rootDir: path.join(root, 'project'),
      token: TOKEN,
      pinnedOrigins: [OWN_ORIGIN],
      pairedKeys: [PAIRED_KEY],
    })
    const port = await server.listen(0)
    const base = ['http', ':', '//', '127.0.0.1', ':', String(port)].join('')
    try {
      const payload = JSON.stringify({ q: 'needle' })
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + TOKEN,
        Origin: OWN_ORIGIN,
      }
      Object.assign(headers, await signHeaders('POST', '/v1/search/code', payload))
      const res = await fetch(base + '/v1/search/code', { method: 'POST', headers, body: payload })
      const json = JSON.parse(await res.text()) as {
        matches: Array<{ relPath: string; snippet: string }>
      }
      expect(res.status).toBe(200)
      expect(json.matches.some((m) => m.relPath.includes('link.txt'))).toBe(false)
      expect(json.matches.some((m) => m.snippet.includes('needle outside'))).toBe(false)
    } finally {
      await server.close()
      fs.rmSync(root, { recursive: true, force: true })
      fs.rmSync(outside, { recursive: true, force: true })
    }
  })
})
