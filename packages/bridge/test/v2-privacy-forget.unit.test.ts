/**
 * M20 (milestones/M20.md) — the bridge half of Forget-everything:
 *
 *   "Popup/options: 'Clear all Vexel data' (storage, IDB, journals, caches,
 *    bridge key) with confirmation." — the journals live HERE (the M17
 *   write-pipeline rings under <workspace>/.vexel/journal/), so the
 *   extension asks the paired bridge to purge them via POST
 *   /v1/privacy/forget. The runtime secret-scan allowlist (M18 entries are
 *   user data) resets with it.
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
import { createServer, type BridgeServerOptions } from '../src/v2/router.ts'

const TOKEN = 'forget-suite-token'
const OWN_ORIGIN = 'chrome-extension://forget-suite-owned'
const KEY_ID = 'k2222222222222222'
const KEY_SECRET = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8'
const PAIRED_KEY = { keyId: KEY_ID, secret: KEY_SECRET, createdAt: Date.now() }

async function signHeaders(
  method: 'POST',
  urlPath: string,
  body: string
): Promise<Record<string, string>> {
  const ts = Date.now()
  const nonce = 'nonce-' + Math.random().toString(36).slice(2)
  const bodyHash = await sha256Hex(body)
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

async function call(base: string, method: 'POST', p: string, body: string): Promise<Res> {
  const headers: Record<string, string> = {
    Origin: OWN_ORIGIN,
    Authorization: 'Bearer ' + TOKEN,
    'Content-Type': 'application/json',
  }
  Object.assign(headers, await signHeaders(method, p, body))
  const res = await fetch(base + p, { method, headers, body })
  const text = await res.text()
  let json: Record<string, unknown> = {}
  try {
    json = JSON.parse(text) as Record<string, unknown>
  } catch {
    json = { raw: text }
  }
  return { status: res.status, json }
}

let fixture: { base: string; root: string; close: () => Promise<void> }

beforeAll(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-forget-suite-'))
  fs.mkdirSync(path.join(root, 'project', 'src'), { recursive: true })
  fs.writeFileSync(path.join(root, 'project', 'src', 'index.ts'), 'export const a = 1\n')
  const server = createServer({
    rootDir: root,
    token: TOKEN,
    pinnedOrigins: [OWN_ORIGIN],
    pairedKeys: [PAIRED_KEY],
    legacyPaths: false,
  } satisfies BridgeServerOptions)
  const port = await server.listen(0)
  const base = ['http', ':', '//', '127', '.', '0', '.', '0', '.', '1:', String(port)].join('')
  fixture = { base, root, close: () => server.close() }
})

afterAll(async () => {
  await fixture.close()
})

describe('M20 — POST /v1/privacy/forget purges bridge-side user data', () => {
  it('purges the write journal ring and resets the secret allowlist', async () => {
    // 1. A journaled write exists (create is applied immediately).
    const planned = await call(
      fixture.base,
      'POST',
      '/v1/fs/write',
      JSON.stringify({ relPath: 'src/new-file.ts', content: 'export const fresh = true\n' })
    )
    expect(planned.status).toBe(200)
    expect(planned.json.ok).toBe(true)
    const journalId = planned.json.journalId
    expect(typeof journalId).toBe('string')

    // 2. The journal ring physically exists under the workspace root
    //    (single-root boot: the tmpdir IS the default workspace).
    const journalDir = path.join(fixture.root, '.vexel', 'journal')
    expect(fs.existsSync(journalDir)).toBe(true)
    expect(fs.readdirSync(journalDir).length).toBeGreaterThan(0)

    // 3. An allowlist entry exists.
    const allowed = await call(
      fixture.base,
      'POST',
      '/v1/secrets/allow',
      JSON.stringify({ path: 'src/*.env', justification: 'fixture fixture fixture' })
    )
    expect(allowed.status).toBe(200)

    // 4. Forget: purge journals + allowlist.
    const forget = await call(fixture.base, 'POST', '/v1/privacy/forget', '{}')
    expect(forget.status).toBe(200)
    expect(forget.json.ok).toBe(true)
    expect(forget.json.allowlistCleared).toBe(true)
    expect(Array.isArray(forget.json.journalsPurged)).toBe(true)

    // 5. The journal ring is gone and the entry no longer undoes.
    expect(fs.existsSync(journalDir)).toBe(false)
    const undo = await call(fixture.base, 'POST', '/v1/fs/undo', JSON.stringify({ journalId }))
    expect(undo.status).toBe(404)
  })

  it('an absent journal is purged idempotently (second call answers ok)', async () => {
    const again = await call(fixture.base, 'POST', '/v1/privacy/forget', '{}')
    expect(again.status).toBe(200)
    expect(again.json.ok).toBe(true)
  })
})
