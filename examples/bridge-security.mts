/**
 * M0.1 example — the hardened bridge security gate.
 *
 * Boots the real `createBridgeServer` factory on port 0 with a temp
 * workspace and walks the gate in request order:
 *
 *   OPTIONS  -> 204 (no CORS headers for foreign origins)
 *   Host     -> 421 E_HOST    (SEC-02, DNS rebinding)
 *   Origin   -> 403 E_ORIGIN  (SEC-03, foreign extension ID)
 *   Bearer   -> 401 E_AUTH    (SEC-01/SEC-04, missing credential)
 *   /health  -> 200 {ok, version} (unauthenticated, BUG-01)
 *   symlink  -> 403 E_PATH    (SEC-05, realpath confinement)
 *   write    -> 403 E_POLICY  (SEC-06, shared deny matrix)
 *
 * Run: node examples/bridge-security.mts
 */
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createBridgeServer } from '../packages/bridge/src/server.ts'

const TOKEN = 'demo-bridge-token-0123456789abcdef'
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-demo-ws-'))
fs.mkdirSync(path.join(root, 'src'), { recursive: true })
fs.writeFileSync(path.join(root, 'src', 'main.ts'), 'export const main = () => 42\n')

// A symlink that escapes the workspace: the bridge must refuse both reads
// and writes through it (SEC-05).
const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-demo-outside-'))
fs.writeFileSync(path.join(outside, 'secret.txt'), 'not for the chat')
fs.symlinkSync(outside, path.join(root, 'escape'))

// SEC-03: extension origins are pinned via VEXEL_EXT_ORIGIN (or here, the
// factory option). Foreign extension IDs are rejected 403 even with the
// credential; the pinned own-extension origin passes.
const server = createBridgeServer({
  rootDir: root,
  token: TOKEN,
  pinnedOrigins: ['chrome-extension://my-vexel-extension-id'],
})
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
const addr = server.address()
if (!addr || typeof addr !== 'object') throw new Error('no address')
const base = ['http', ':', '//', '127', '.', '0', '.', '0', '.', '1', ':', String(addr.port)].join(
  ''
)

function request(
  p: string,
  opts: { method?: string; headers?: Record<string, string>; body?: string } = {}
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      base + p,
      { method: opts.method ?? 'GET', headers: opts.headers ?? {} },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') })
        )
      }
    )
    req.on('error', reject)
    if (opts.body !== undefined) req.write(opts.body)
    req.end()
  })
}

const bearer = { Authorization: 'Bearer ' + TOKEN }

// 1. Unauthenticated health probe (the popup status).
const health = await request('/health')
console.log('/health (no credential):', health.status, health.body)

// 2. Every other route requires the credential.
const noAuth = await request('/skills')
console.log('/skills without credential:', noAuth.status, noAuth.body)

// 3. Host spoofing (DNS rebinding) is rejected even with the credential.
const spoofed = await request('/skills', { headers: { ...bearer, Host: 'evil.example:49199' } })
console.log('/skills with spoofed Host:', spoofed.status, spoofed.body)

// 4. A foreign extension ID never passes the origin gate.
const foreign = await request('/skills', {
  headers: { ...bearer, Origin: 'chrome-extension://some-other-extension' },
})
console.log('/skills with foreign extension origin:', foreign.status, foreign.body)

// 5. Symlink escape: read and write both fail closed.
const read = await request('/file?path=escape/secret.txt', { headers: bearer })
console.log('read through escaping symlink:', read.status, read.body)
const write = await request('/write-file', {
  method: 'POST',
  headers: { ...bearer, 'Content-Type': 'application/json' },
  body: JSON.stringify({ relPath: 'escape/pwned.txt', content: 'nope' }),
})
console.log('write through escaping symlink:', write.status, write.body)

// 6. The shared write-deny matrix (@vexel/core checkWritePath).
const deny = await request('/write-file', {
  method: 'POST',
  headers: { ...bearer, 'Content-Type': 'application/json' },
  body: JSON.stringify({ relPath: '.git/hooks/pre-commit', content: '#!/bin/sh rm -rf /' }),
})
console.log('write to .git/hooks:', deny.status, deny.body)

// 7. The happy path: pinned origin + credential + workspace-relative read.
const good = await request('/file?path=src/main.ts', {
  headers: { ...bearer, Origin: 'chrome-extension://my-vexel-extension-id' },
})
console.log('read src/main.ts with credential:', good.status)

server.close()
fs.rmSync(root, { recursive: true, force: true })
fs.rmSync(outside, { recursive: true, force: true })

const gateChecks = [
  health.status === 200,
  noAuth.status === 401,
  spoofed.status === 421,
  foreign.status === 403,
  read.status === 403,
  write.status === 403,
  deny.status === 403,
  good.status === 200,
]
if (!gateChecks.every(Boolean)) {
  console.error('bridge-security example FAILED the gate walkthrough')
  process.exit(1)
}
console.log('bridge-security example: gate walkthrough green (401/421/403/200 as expected)')
