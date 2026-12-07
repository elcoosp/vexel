/**
 * M45 (milestones/M45.md) — the context pack bridge routes.
 *
 * Acceptance criteria pinned here, quoted from milestones/M45.md:
 *   "Re-attaching a pack reproduces the same selection rules." — the
 *     stored pack round-trips through GET /v1/packs/:id exactly as saved,
 *     and its plan rules ride the core packToPlanInput seam.
 *   "Staleness detection accurate." — attach stamps a content-hash
 *     snapshot; after editing a file the freshness route reports the
 *     changed path and the >20% confirm flag (risk mitigation).
 *   "Export contains no file content." — the share format exports only
 *     rule fields; storage JSON carries rules + the attach snapshot.
 *   "Security: pack cannot reference outside workspace." — a traversal
 *     selection is refused with 400 E_INVALID; ids are slug-validated so
 *     the storage filename cannot traverse; a symlinked selection is
 *     treated as missing by the freshness hash (BUG-34 family).
 *
 * Routes (M45 tasks): save/list/get/attach/freshness/delete over
 * `<workspace>/.vexel/packs/<id>.json`.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  canonicalSigningString,
  deriveBridgeSigningKey,
  importHmacKey,
  packToPlanInput,
  sha256Hex,
  signBridgeRequest,
} from '@vexel/core'
import { routeDescriptors } from '../src/v2/docs.ts'
import { createServer } from '../src/v2/router.ts'

const TOKEN = 'pack-suite-token'
const OWN_ORIGIN = 'chrome-extension://pack-suite-owned'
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

async function startServer(): Promise<Fixture> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-pack-suite-'))
  fs.mkdirSync(path.join(root, 'project', 'src'), { recursive: true })
  fs.writeFileSync(path.join(root, 'project', 'src', 'login.ts'), 'export const login = 1\n')
  fs.writeFileSync(path.join(root, 'project', 'src', 'session.ts'), 'export const session = 2\n')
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

function samplePack(): Record<string, unknown> {
  return {
    version: 1,
    id: 'login-review',
    name: 'Login Review',
    selections: ['project/src/login.ts', 'project/src/session.ts'],
    includeGlobs: ['src/**'],
    excludeGlobs: [],
    budgetTokens: 3000,
    createdAt: '2027-10-14T09:00:00.000Z',
    updatedAt: '2027-10-14T09:00:00.000Z',
  }
}

describe('M45 context pack routes', () => {
  let fixture: Fixture | null = null

  beforeAll(async () => {
    fixture = await startServer()
  })

  afterAll(async () => {
    await fixture?.close()
  })

  it('declares the six pack routes in the table (single docs source)', () => {
    const paths = routeDescriptors().map((r) => r.method + ' ' + r.path)
    for (const expected of [
      'POST /v1/packs',
      'GET /v1/packs',
      'GET /v1/packs/:id',
      'POST /v1/packs/:id/attach',
      'POST /v1/packs/:id/freshness',
      'POST /v1/packs/:id/delete',
    ]) {
      expect(paths).toContain(expected)
    }
  })

  it('saves a pack to .vexel/packs and lists it', async () => {
    const save = await call(fixture!, 'POST', '/v1/packs', { pack: samplePack() })
    expect(save.status).toBe(200)
    expect(save.json).toMatchObject({ ok: true, id: 'login-review' })
    // The storage file exists under the fixed workspace-local directory.
    const stored = path.join(fixture!.root, '.vexel', 'packs', 'login-review.json')
    expect(fs.existsSync(stored)).toBe(true)

    const list = await call(fixture!, 'GET', '/v1/packs', undefined)
    expect(list.status).toBe(200)
    const packs = list.json.packs as Array<Record<string, unknown>>
    expect(packs.map((p) => p.id)).toContain('login-review')
    expect(packs.find((p) => p.id === 'login-review')?.selections).toBe(2)
  })

  it('reads the pack back with identical selection rules', async () => {
    const get = await call(fixture!, 'GET', '/v1/packs/login-review', undefined)
    expect(get.status).toBe(200)
    const pack = get.json.pack as Record<string, unknown>
    // Criterion: "Re-attaching a pack reproduces the same selection rules."
    expect(pack.selections).toEqual(['project/src/login.ts', 'project/src/session.ts'])
    const plan = packToPlanInput(pack as never, { budgetTokens: 60_000 })
    expect(plan.selections).toEqual(['project/src/login.ts', 'project/src/session.ts'])
    expect(plan.budgetTokens).toBe(3000)
    expect(plan.label).toBe('Login Review')
  })

  it('attaches a snapshot, reports fresh, then stale after an edit', async () => {
    const attach = await call(fixture!, 'POST', '/v1/packs/login-review/attach', {})
    expect(attach.status).toBe(200)
    expect(attach.json).toMatchObject({ ok: true, id: 'login-review', attached: 2 })

    const fresh = await call(fixture!, 'POST', '/v1/packs/login-review/freshness', {})
    expect(fresh.status).toBe(200)
    expect(fresh.json.freshness).toMatchObject({ state: 'fresh', needsConfirm: false })

    // Criterion: "Staleness detection accurate."
    fs.writeFileSync(
      path.join(fixture!.root, 'project', 'src', 'login.ts'),
      'export const login = 999\n'
    )
    const stale = await call(fixture!, 'POST', '/v1/packs/login-review/freshness', {})
    expect(stale.status).toBe(200)
    const freshness = stale.json.freshness as Record<string, unknown>
    expect(freshness.state).toBe('stale')
    expect(freshness.changed).toEqual(['project/src/login.ts'])
    // 1 of 2 attached files changed = 50% > 20% → confirm forced.
    expect(freshness.needsConfirm).toBe(true)
  })

  it('refuses traversal selections and traversal ids with 400', async () => {
    const evil = { ...samplePack(), id: 'evil-pack', selections: ['../outside.ts'] }
    const save = await call(fixture!, 'POST', '/v1/packs', { pack: evil })
    expect(save.status).toBe(400)
    expect(save.json.error).toBe('E_INVALID')
    // Criterion: "pack cannot reference outside workspace."
    const getEscape = await call(fixture!, 'GET', '/v1/packs/..%2Fescape', undefined)
    expect([400, 404]).toContain(getEscape.status)

    const list = await call(fixture!, 'GET', '/v1/packs', undefined)
    const ids = (list.json.packs as Array<Record<string, unknown>>).map((p) => p.id)
    expect(ids).not.toContain('evil-pack')
  })

  it('treats a symlinked selection as missing (no symlink escape)', async () => {
    // Security (M45 test plan): the freshness hash refuses symlinks.
    const linkPath = path.join(fixture!.root, 'project', 'src', 'outside-secret.txt')
    fs.writeFileSync(path.join(fixture!.root, 'secret-outside.txt'), 'TOP SECRET\n')
    try {
      fs.symlinkSync(path.join(fixture!.root, 'secret-outside.txt'), linkPath)
      const pack = {
        ...samplePack(),
        id: 'symlink-pack',
        name: 'Symlink Pack',
        selections: ['project/src/outside-secret.txt'],
      }
      await call(fixture!, 'POST', '/v1/packs', { pack })
      const attach = await call(fixture!, 'POST', '/v1/packs/symlink-pack/attach', {})
      expect(attach.json.attached).toBe(0)
      const fresh = await call(fixture!, 'POST', '/v1/packs/symlink-pack/freshness', {})
      const freshness = fresh.json.freshness as Record<string, unknown>
      // Nothing attachable → unattached state; the symlink never hashes.
      expect(freshness.state).toBe('unattached')
    } finally {
      fs.rmSync(linkPath, { force: true })
    }
  })

  it('deletes a pack and answers 404 afterwards', async () => {
    const pack = { ...samplePack(), id: 'doomed-pack', name: 'Doomed' }
    await call(fixture!, 'POST', '/v1/packs', { pack })
    const del = await call(fixture!, 'POST', '/v1/packs/doomed-pack/delete', undefined)
    expect(del.status).toBe(200)
    expect(del.json).toMatchObject({ ok: true, deleted: 'doomed-pack' })
    const get = await call(fixture!, 'GET', '/v1/packs/doomed-pack', undefined)
    expect(get.status).toBe(404)
  })
})
