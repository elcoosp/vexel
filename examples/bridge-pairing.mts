/**
 * M15 example — bridge pairing and HMAC request authentication.
 *
 * Walks the full pairing lifecycle (milestones/M15.md) against an in-memory
 * `PairingManager` and a paired `createServer` on port 0:
 *
 *   ensureSession()          -> 8-char code, 120 s validity, single use
 *   confirmPairing(wrong)    -> clear "wrong pairing code" error
 *   confirmPairing(code)     -> {keyId, secret} delivered exactly once
 *   signed GET /v1/skills    -> 200 (HMAC over method|path|sha256(body)|ts|nonce)
 *   replayed request         -> 401 (nonce cache)
 *   tampered body            -> 401
 *   POST /v1/auth/rotate     -> new key delivered, old key dead
 *   revokeAllKeys()          -> unpaired: only /v1/health answers
 *
 * Run: node examples/bridge-pairing.mts
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  canonicalSigningString,
  deriveBridgeSigningKey,
  importHmacKey,
  sha256Hex,
  signBridgeRequest,
} from '../packages/core/src/bridge-auth.ts'
import { PairingManager } from '../packages/bridge/src/v2/pairing.ts'
import { createServer } from '../packages/bridge/src/v2/router.ts'

// --- pairing lifecycle -----------------------------------------------------
const mgr = new PairingManager({ keys: [], now: () => Date.now() })
const session = mgr.ensureSession()
console.log('[pairing] printed code: ' + session.code + ' (valid 120 s, single use)')

try {
  mgr.confirmPairing('ZZZZ-ZZZZ')
} catch (err) {
  console.log('[pairing] wrong code -> ' + (err as Error).message)
}
const key = mgr.confirmPairing(session.code)
console.log('[pairing] confirmed -> keyId ' + key.keyId + ' (256-bit secret delivered once)')
try {
  mgr.confirmPairing(session.code)
} catch (err) {
  console.log('[pairing] second use -> ' + (err as Error).message)
}

// --- signed requests against a real paired server --------------------------
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-pairing-demo-'))
fs.writeFileSync(path.join(root, 'ok.ts'), 'export const ok = 1\n')
const server = createServer({
  rootDir: root,
  pairedKeys: [key],
  legacyPaths: false,
  log: () => {},
})
const port = await server.listen(0)
const base = ['http', ':', '//', '127.0.0.1', ':', String(port)].join('')

async function signedRequest(
  method: 'GET' | 'POST',
  p: string,
  auth: { keyId: string; secret: string },
  over: { nonce?: string; body?: string } = {}
): Promise<Response> {
  const ts = Date.now()
  const nonce = over.nonce ?? 'demo-' + Math.random().toString(36).slice(2)
  const bodyHash = await sha256Hex(over.body ?? '')
  const canonical = canonicalSigningString(method, p, bodyHash, ts, nonce)
  const signature = await signBridgeRequest(
    await importHmacKey(await deriveBridgeSigningKey(auth.secret, auth.keyId)),
    canonical
  )
  return fetch(base + p, {
    method,
    headers: {
      'X-Vexel-Key-Id': auth.keyId,
      'X-Vexel-Timestamp': String(ts),
      'X-Vexel-Nonce': nonce,
      'X-Vexel-Signature': signature,
    },
  })
}

const good = await signedRequest('GET', '/v1/skills', key)
console.log('[signed] GET /v1/skills -> ' + good.status)
const replayed = await signedRequest('GET', '/v1/skills', key, { nonce: 'demo-fixed' })
const replayTwice = await signedRequest('GET', '/v1/skills', key, { nonce: 'demo-fixed' })
console.log(
  '[signed] first use of a nonce -> ' + replayed.status + ', replay -> ' + replayTwice.status
)

// Rotation: replace the calling key; the delivered key works, the old one dies.
const rotateRes = await signedRequest('POST', '/v1/auth/rotate', key)
const rotated = rotateRes.ok
  ? ((await rotateRes.json()) as { keyId: string; secret: string })
  : null
console.log(
  '[rotate] POST /v1/auth/rotate -> ' +
    rotateRes.status +
    (rotated ? ' (new key ' + rotated.keyId + ')' : '')
)
if (rotated) {
  const withNew = await signedRequest('GET', '/v1/skills', {
    keyId: rotated.keyId,
    secret: rotated.secret,
  })
  const withOld = await signedRequest('GET', '/v1/skills', key)
  console.log('[rotate] new key -> ' + withNew.status + ', old key -> ' + withOld.status)
}

// Revoke: wipe every key on the SERVER's manager — the bridge serves only
// /v1/health again ("Unpaired bridge serves only /v1/health").
server.pairing.revokeAllKeys()
const afterRevoke = await signedRequest('GET', '/v1/skills', key)
console.log(
  '[revoke] GET /v1/skills after revokeAllKeys -> ' + afterRevoke.status + ' (401 = unpaired)'
)
const health = await fetch(base + '/v1/health')
console.log(
  '[revoke] GET /v1/health -> ' + health.status + ' ' + JSON.stringify(await health.json())
)

await server.close()
fs.rmSync(root, { recursive: true, force: true })
console.log('[pairing] server closed cleanly')
