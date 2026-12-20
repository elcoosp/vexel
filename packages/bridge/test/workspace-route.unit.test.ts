/**
 * M16 (milestones/M16.md) — the workspace discovery route the picker rides.
 *
 * Scope line pinned here (quoted verbatim):
 *   "Extension UI: workspace picker in palette and popup; paths are always
 *    workspace-relative."
 *
 * The picker needs the registered-workspace list from the same HTTP bridge
 * the palette's fs.* routes already use: `GET /v1/workspaces` answers the
 * registry rows (id, name, readonly — never the absolute path; the
 * confinement boundary is the daemon's secret, the popup and the palette
 * only need a stable selector and a label). The migration prompt rides the
 * public health probe: a `legacyRoot` flag (single-root boot whose root IS
 * `$HOME` — the M0 SEC-05/06 default that M16 retired) plus the workspace
 * count, so the popup can say "register workspaces with `vexel-bridge add`"
 * without any path leaving the daemon.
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

const TOKEN = 'ws-suite-token'
const OWN_ORIGIN = 'chrome-extension://ws-suite-owned'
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

interface Fixture {
  base: string
  close: () => Promise<void>
}

async function startWorkspacesServer(): Promise<Fixture & { alpha: string; beta: string }> {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-ws-suite-'))
  const alpha = path.join(base, 'alpha')
  const beta = path.join(base, 'beta')
  fs.mkdirSync(path.join(alpha, 'src'), { recursive: true })
  fs.mkdirSync(beta, { recursive: true })
  fs.writeFileSync(path.join(alpha, 'src', 'app.ts'), 'export const app = 1\n')
  fs.writeFileSync(path.join(beta, 'notes.md'), 'beta notes\n')
  const server = createServer({
    workspaces: [
      { id: 'w-alpha', name: 'alpha', path: alpha },
      { id: 'w-beta', name: 'beta', path: beta },
    ],
    token: TOKEN,
    pinnedOrigins: [OWN_ORIGIN],
    pairedKeys: [PAIRED_KEY],
  })
  const port = await server.listen(0)
  return { base: 'http://127.0.0.1:' + String(port), close: () => server.close(), alpha, beta }
}

async function call(
  fixture: Fixture,
  method: 'GET' | 'POST',
  urlPath: string,
  body?: Record<string, unknown>
): Promise<{ status: number; json: Record<string, unknown> }> {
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

describe('M16 workspace discovery route', () => {
  let fixture: (Fixture & { alpha: string; beta: string }) | null = null

  beforeAll(async () => {
    fixture = await startWorkspacesServer()
  })

  afterAll(async () => {
    await fixture?.close()
  })

  it('declares GET /v1/workspaces in the route table (single docs source)', () => {
    const paths = routeDescriptors().map((r) => r.method + ' ' + r.path)
    expect(paths).toContain('GET /v1/workspaces')
  })

  it('answers the registry rows without ever exposing absolute paths', async () => {
    const res = await call(fixture!, 'GET', '/v1/workspaces')
    expect(res.status).toBe(200)
    expect(res.json['ok']).toBe(true)
    expect(res.json['count']).toBe(2)
    const rows = res.json['workspaces'] as Array<Record<string, unknown>>
    expect(rows).toHaveLength(2)
    expect(rows.map((r) => r.id)).toEqual(['w-alpha', 'w-beta'])
    expect(rows.map((r) => r.name)).toEqual(['alpha', 'beta'])
    for (const row of rows) {
      expect(row).not.toHaveProperty('path')
      expect(JSON.stringify(row)).not.toContain(fixture!.alpha)
      expect(JSON.stringify(row)).not.toContain(fixture!.beta)
    }
  })

  it('a workspace-only boot reports legacyRoot:false on the public health probe', async () => {
    const res = await call(fixture!, 'GET', '/v1/health')
    expect(res.status).toBe(200)
    expect(res.json['ok']).toBe(true)
    expect(res.json['workspaces']).toBe(2)
    expect(res.json['legacyRoot']).toBe(false)
  })

  it('a single-root boot whose root IS $HOME reports legacyRoot:true (the M16 migration prompt trigger)', async () => {
    const server = createServer({
      rootDir: os.homedir(),
      token: TOKEN,
      pinnedOrigins: [OWN_ORIGIN],
      pairedKeys: [PAIRED_KEY],
    })
    const port = await server.listen(0)
    try {
      const res = await call(
        { base: 'http://127.0.0.1:' + String(port), close: server.close },
        'GET',
        '/v1/health'
      )
      expect(res.status).toBe(200)
      expect(res.json['workspaces']).toBe(1)
      expect(res.json['legacyRoot']).toBe(true)
    } finally {
      await server.close()
    }
  })

  it('an unauthenticated caller gets the health flags but never the registry rows', async () => {
    const health = await fetch(fixture!.base + '/v1/health')
    expect(health.status).toBe(200)
    const list = await fetch(fixture!.base + '/v1/workspaces')
    expect([401, 403]).toContain(list.status)
  })

  it('the selector rides the existing fs routes end-to-end (?ws=w-beta lists beta)', async () => {
    const res = await call(fixture!, 'GET', '/v1/fs/browse?dir=&ws=w-beta')
    expect(res.status).toBe(200)
    const entries = (res.json['entries'] as Array<Record<string, unknown>>) ?? []
    expect(entries.map((e) => e.name)).toContain('notes.md')
    expect(entries.map((e) => e.name)).not.toContain('app.ts')
    expect(res.json['rootLabel']).toBe('beta')
  })
})
