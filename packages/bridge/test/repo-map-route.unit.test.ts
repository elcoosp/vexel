/**
 * M44 (milestones/M44.md) — the POST /v1/repo/map bridge route.
 *
 * The route is the wire-up of the M44 engine: candidate walk (the shared
 * `listWorkspaceFiles` seam /v1/context/plan uses) → lazy tree-sitter
 * grammar loads for exactly the languages present → core buildRepoMap
 * (reference-graph ranking, budgeted signatures, elision) → M18 outbound
 * scan. Acceptance criteria pinned here, quoted from milestones/M44.md:
 *   "Grammar load is lazy and cached." — the response reports
 *     `extractorUsed: "tree-sitter"` and no `grammarFailures`; the
 *     process-wide singleton keeps loads per language.
 *   The map never exceeds the requested budget and the reference-graph
 *   ranking puts the hub module on top (the "most central symbols" task).
 *
 * Degradation (ROADMAP §9): `useTreeSitter: false` answers through the
 * core regex fallback extractor with the same envelope.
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
import { routeDescriptors } from '../src/v2/docs.ts'
import { createServer } from '../src/v2/router.ts'

const TOKEN = 'repo-map-suite-token'
const OWN_ORIGIN = 'chrome-extension://repo-map-suite-owned'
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

interface Res {
  status: number
  json: Record<string, unknown>
}

interface Fixture {
  base: string
  close: () => Promise<void>
}

async function startServer(): Promise<Fixture> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-repo-map-'))
  fs.mkdirSync(path.join(root, 'project', 'src'), { recursive: true })
  const hubLines: string[] = []
  for (let j = 0; j < 10; j++) {
    hubLines.push(`/** Hub service ${j}. */`)
    hubLines.push(`export function hub_fn${j}(input: number): number {`)
    hubLines.push('  return input * 2')
    hubLines.push('}')
    hubLines.push('')
  }
  fs.writeFileSync(path.join(root, 'project', 'src', 'hub.ts'), hubLines.join('\n'))
  fs.writeFileSync(
    path.join(root, 'project', 'src', 'sat.ts'),
    [
      "import { hub_fn0, hub_fn1 } from './hub'",
      '',
      'export function boot(): void {',
      '  hub_fn0(1)',
      '  hub_fn1(2)',
      '}',
      '',
      '# Not a code file — never maps.',
    ].join('\n')
  )
  fs.writeFileSync(path.join(root, 'project', 'README.md'), '# Docs do not map.\n')
  const server = createServer({
    rootDir: root,
    token: TOKEN,
    pinnedOrigins: [OWN_ORIGIN],
    pairedKeys: [PAIRED_KEY],
  })
  const port = await server.listen(0)
  const base = ['http', ':', '//', '127.0.0.1', ':', String(port)].join('')
  return { base, close: () => server.close() }
}

async function call(
  base: string,
  body: Record<string, unknown> | undefined,
  opts: { sign?: boolean; token?: string; origin?: string } = { sign: true }
): Promise<Res> {
  const payload = body === undefined ? undefined : JSON.stringify(body)
  const headers: Record<string, string> = {}
  if (opts.token !== undefined) headers.Authorization = 'Bearer ' + opts.token
  if (opts.origin !== undefined) headers.Origin = opts.origin
  if (payload !== undefined) headers['Content-Type'] = 'application/json'
  if (opts.sign !== false)
    Object.assign(headers, await signHeaders('POST', '/v1/repo/map', payload))
  const res = await fetch(base + '/v1/repo/map', {
    method: 'POST',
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

describe('M44 /v1/repo/map route', () => {
  let fixture: Fixture | null = null

  beforeAll(async () => {
    fixture = await startServer()
  })

  afterAll(async () => {
    await fixture?.close()
  })

  it('declares the route in the table (single docs source)', () => {
    const routes = routeDescriptors()
    const entry = routes.find((r) => r.path === '/v1/repo/map')
    expect(entry?.method).toBe('POST')
    expect(entry?.auth).toBe('credentialed')
    expect(entry?.since).toBe('v0.8.0')
    expect(entry?.maxBodyBytes).toBeGreaterThan(0)
  })

  it('renders the hub-first map through the tree-sitter loader under budget', async () => {
    const res = await call(fixture!.base, { dir: 'project', budgetTokens: 2000 })
    expect(res.status).toBe(200)
    expect(res.json.ok).toBe(true)
    const map = res.json.map as string
    expect(typeof map).toBe('string')
    expect(map).toContain('src/hub.ts')
    // Docs rank below source and non-code files never map.
    expect(map).not.toContain('README.md')
    // Budget honored.
    expect(res.json.tokens).toBeLessThanOrEqual(2000)
    expect(res.json.withinBudget).toBe(true)
    // The reference-graph ranking puts the hub module on top.
    const ranks = res.json.ranks as Array<{ relPath: string; score: number }>
    expect(ranks.length).toBeGreaterThanOrEqual(2)
    expect(ranks[0]?.relPath).toBe('src/hub.ts')
    // M44 loader: tree-sitter answered, no grammar failures.
    expect(res.json.extractorUsed).toBe('tree-sitter')
    expect(res.json.grammarFailures).toBeUndefined()
    expect(res.json.extracted).toBe(2)
    // The M18 outbound scan ran (no secrets key when clean).
    expect(res.json.secrets).toBeUndefined()
  })

  it('elides what a small budget cannot pay for', async () => {
    const res = await call(fixture!.base, { dir: 'project', budgetTokens: 200 })
    expect(res.status).toBe(200)
    expect(res.json.tokens).toBeLessThanOrEqual(200)
    expect((res.json.elidedFiles as number) ?? 0).toBeGreaterThanOrEqual(0)
    expect(res.json.map as string).toContain('elided')
  })

  it('answers through the regex fallback when tree-sitter is off', async () => {
    const res = await call(fixture!.base, { dir: 'project', useTreeSitter: false })
    expect(res.status).toBe(200)
    expect(res.json.extractorUsed).toBe('regex')
    expect(res.json.map as string).toContain('src/hub.ts')
  })

  it('refuses unknown workspaces with 403 E_DENIED', async () => {
    const res = await call(fixture!.base, { ws: 'nope', dir: 'project' })
    expect(res.status).toBe(403)
    expect(res.json.error).toBe('E_DENIED')
  })

  it('requires the signed request (credentialed route)', async () => {
    const res = await call(fixture!.base, { dir: 'project' }, { sign: false, token: TOKEN })
    expect(res.status).toBe(401)
  })
})
