/**
 * M14 (milestones/M14.md) — docs generation from the route table.
 *
 * "Generate `docs/bridge-api.md` from the route table; docs-match-code
 *  test." The committed `docs/bridge-api.md` must equal a fresh render of
 * `routeDescriptors()` — the test (packages/bridge/test/v2-server.unit.test.ts)
 * fails on any drift, so the table stays the single source of truth.
 */
import { routeDescriptors, type RouteDescriptor } from './routes.ts'

export { routeDescriptors }

function bodyCap(bytes: number): string {
  if (bytes === 0) return '—'
  if (bytes >= 1024 * 1024)
    return (bytes / (1024 * 1024)).toFixed(bytes % (1024 * 1024) === 0 ? 0 : 1) + ' MB'
  if (bytes >= 1024) return Math.round(bytes / 1024) + ' KB'
  return bytes + ' B'
}

function descriptorRow(r: RouteDescriptor): string {
  return (
    '| ' +
    r.method +
    ' | `' +
    r.path +
    '` | ' +
    r.auth +
    ' | ' +
    bodyCap(r.maxBodyBytes) +
    ' | ' +
    r.since +
    ' | ' +
    r.summary +
    ' |'
  )
}

/**
 * Render the operator-facing API document. Pure function of the route
 * table — regenerate `docs/bridge-api.md` whenever a route changes:
 *
 *   node scripts/generate-bridge-api-docs.ts
 */
export function renderBridgeApiMarkdown(routes?: readonly RouteDescriptor[]): string {
  const table = routes ?? routeDescriptors()
  const rows = table.map(descriptorRow)
  return [
    '# Vexel Bridge API (v1)',
    '',
    'Generated from the bridge route table — the single source of truth is',
    '`packages/bridge/src/v2/routes.ts` (M14). The docs-match-code test',
    '(`packages/bridge/test/v2-server.unit.test.ts`) fails when this file',
    'drifts from the table, so do not edit by hand: change a route',
    'descriptor and regenerate with `node scripts/generate-bridge-api-docs.ts`.',
    '',
    'The legacy v0.3.x paths (`/health`, `/skills`, `/browse`, `/file`,',
    '`/write-file`, `/pack-folder`, `/git-diff`, `/format`, `/skills/*`) stay',
    'served behind the `VEXEL_LEGACY_PATHS` flag for one minor release with a',
    '`Deprecation` response header; new clients use `/v1/*` only.',
    '',
    '## Routes',
    '',
    '| Method | Path | Auth | Body cap | Since | Summary |',
    '|---|---|---|---|---|---|',
    ...rows,
    '',
    '`Auth: public` routes are reachable without a credential; every other',
    '/v1 route requires a signed request (M15: HMAC-SHA256 over',
    '`method\\nurl\\nsha256(body)\\nts\\nnonce`, 30 s skew window, 10k-nonce',
    'replay cache, keys provisioned by the one-time pairing code). The',
    'legacy aliases keep the M0.1 bearer shim until the flag flips.',
    '`Body cap` is the enforced JSON body limit — `—` marks routes that',
    'take no JSON body.',
    '',
    '## Status taxonomy',
    '',
    'Every route answers errors with a stable code and the correct HTTP',
    'status — there is no 200-with-error.',
    '',
    '| Code | HTTP | Meaning |',
    '|---|---|---|',
    '| `E_AUTH` | 401 | Missing or invalid credential (`WWW-Authenticate: Bearer`) |',
    '| `E_ORIGIN` | 403 | Origin header present but not a pinned extension origin |',
    '| `E_HOST` | 421 | `Host` header outside the loopback allowlist (DNS rebinding) |',
    '| `E_DENIED` | 403 | Path/policy denial (traversal, symlink escape, write-deny matrix, extension allowlist) |',
    '| `E_NOT_FOUND` | 404 | Unknown route or missing resource |',
    '| `E_TOO_LARGE` | 413 | Body or file exceeds the route cap |',
    '| `E_INVALID` | 400 | Malformed JSON body or missing required field |',
    '| `E_INTERNAL` | 500 | Unexpected failure; detail only in the server log |',
    '',
    '## Lifecycle',
    '',
    '- `createServer(opts)` returns `{listen, close}` and never binds a port',
    '  at import time (PAT-09); tests start on `--port 0`.',
    '- EADDRINUSE fails with a remedy message pointing at `--port`.',
    '- A pidfile in the state directory refuses a second live bridge and is',
    '  replaced when stale.',
    '- SIGINT/SIGTERM drain: stop accepting, close, exit 0.',
    '- Work cancels on client disconnect (`req.close`) for browse/search.',
    '',
  ].join('\n')
}
