/**
 * M14 example — the bridge v2 router, versioned API and status taxonomy.
 *
 * Boots the new `createServer` factory (milestones/M14.md) on port 0 with
 * a temp workspace and walks the surface it introduces:
 *
 *   GET  /v1/health      -> 200 {ok, version, api:'v1'} (public)
 *   GET  /v1/fs/file     -> 401 E_AUTH without a credential
 *   GET  /v1/fs/browse   -> 200 entry listing (credentialed)
 *   GET  /v1/fs/file     -> 404 E_NOT_FOUND on a missing file
 *   POST /v1/fs/write    -> 400 E_INVALID on a malformed body
 *   GET  /v1/git/diff    -> 403 E_DENIED (rejected dir, SEC-08)
 *   response headers     -> X-Vexel-Request-Id + Server-Timing
 *   legacy /browse       -> still served, with Deprecation header
 *   docs                 -> docs/bridge-api.md rendered from the table
 *
 * Run: node examples/bridge-v2-api.mts
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { routeDescriptors, renderBridgeApiMarkdown } from '../packages/bridge/src/v2/docs.ts'
import { createServer } from '../packages/bridge/src/v2/router.ts'

const TOKEN = 'demo-v2-token-0123456789abcdef'
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-v2-demo-'))
fs.mkdirSync(path.join(root, 'src'), { recursive: true })
fs.writeFileSync(path.join(root, 'src', 'main.ts'), 'export const main = () => 42\n')

// The route table is the single source for dispatch AND for docs.
const routes = routeDescriptors()
console.log('[v2] route table (' + routes.length + ' routes, docs rendered from it):')
for (const r of routes) console.log('  ' + r.method.padEnd(5) + ' ' + r.path)

const server = createServer({
  rootDir: root,
  token: TOKEN,
  pinnedOrigins: ['chrome-extension://my-vexel-extension-id'],
  // The v1 aliases stay reachable for one minor; the flag can retire them.
  legacyPaths: true,
  log: (line) => console.log('[v2] ' + line),
})
const port = await server.listen(0)
const base = ['http', ':', '//', '127.0.0.1', ':', String(port)].join('')
console.log('[v2] listening on ' + base + '\n')

async function call(
  method: 'GET' | 'POST',
  p: string,
  headers: Record<string, string> = {},
  body?: string
): Promise<void> {
  const opts: RequestInit = { method, headers }
  if (method === 'POST' && body !== undefined) {
    opts.headers = { ...headers, 'Content-Type': 'application/json' }
    opts.body = body
  }
  const res = await fetch(base + p, opts)
  const json = (await res.json()) as Record<string, unknown>
  console.log(method + ' ' + p + ' -> ' + res.status + ' ' + JSON.stringify(json).slice(0, 90))
}

// Public liveness probe with API version negotiation.
await call('GET', '/v1/health')
// Credentialed surface without a credential: the stable taxonomy.
await call('GET', '/v1/fs/browse')
// Credentialed surface with the credential.
await call('GET', '/v1/fs/browse', { Authorization: 'Bearer ' + TOKEN })
await call('GET', '/v1/fs/file?path=' + encodeURIComponent('src/main.ts'), {
  Authorization: 'Bearer ' + TOKEN,
})
await call('GET', '/v1/fs/file?path=' + encodeURIComponent('src/missing.ts'), {
  Authorization: 'Bearer ' + TOKEN,
})
// Malformed body: 400 E_INVALID — never a 200-with-error.
await call('POST', '/v1/fs/write', { Authorization: 'Bearer ' + TOKEN }, '{not json')
// SEC-08: rejected git dir stays a 403 under the new taxonomy.
await call('GET', '/v1/git/diff?dir=.ssh', { Authorization: 'Bearer ' + TOKEN })

// Request id + timing middleware on every response.
const probed = await fetch(base + '/v1/health')
console.log(
  '\n[v2] headers: X-Vexel-Request-Id=' +
    probed.headers.get('x-vexel-request-id') +
    ' Server-Timing=' +
    probed.headers.get('server-timing')
)

// Legacy alias: same engine, old shape, Deprecation header.
const legacy = await fetch(base + '/health')
console.log(
  '[v2] legacy GET /health -> ' +
    legacy.status +
    ' Deprecation=' +
    legacy.headers.get('deprecation')
)

// The docs-match-code contract: the committed doc equals this render.
console.log(
  '\n[v2] docs/bridge-api.md first lines:\n' +
    renderBridgeApiMarkdown(routes).split('\n').slice(0, 3).join('\n')
)

await server.close()
fs.rmSync(root, { recursive: true, force: true })
console.log('[v2] closed cleanly (port 0 + close(): no open handles)')
