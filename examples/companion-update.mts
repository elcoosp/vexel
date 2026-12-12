/**
 * M69 example — the companion auto-update channel end to end, without a
 * real daemon: key generation, manifest construction, canonical-bytes
 * signing, the two-stage decision (download → digest verify → swap), the
 * atomic swap + restart handoff over a REAL temp binary, the automatic
 * rollback on a failed health check, the quarantine memory and the
 * version-mismatch messages the extension renders — all over node:crypto
 * and in-memory channel ports.
 *
 * Run: node examples/companion-update.mts
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash, generateKeyPairSync, sign as cryptoSign } from 'node:crypto'
import {
  canonicalUpdateManifestBytes,
  describeVersionMismatch,
  formatUpdateSemVer,
} from '../packages/core/src/update-plan.ts'
import {
  createCompanionUpdater,
  ed25519UpdateVerifyPort,
} from '../packages/companion/src/update.ts'

const section = (title: string): void => console.log('\n== ' + title + ' ==')

// ---------------------------------------------------------------------------
// 1. The maintainer's signing keypair (the public half is pinned in production).
section('1. the signing keypair')
const pair = generateKeyPairSync('ed25519')
const keyId = 'vexel-2027'
const verify = ed25519UpdateVerifyPort({
  [keyId]: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
})
console.log('keyId:', keyId, '(ed25519, canonical bytes discipline)')

// ---------------------------------------------------------------------------
// 2. The release: build the manifest, sign the CANONICAL bytes, serve it.
section('2. the signed release')
const newBinary = Buffer.from('#!/bin/sh\necho vexel-companion 1.3.0\n')
const manifest = {
  v: 1 as const,
  channel: 'stable' as const,
  version: { major: 1, minor: 3, patch: 0 },
  releasedAt: '2027-04-01T09:00:00.000Z',
  sha256: createHash('sha256').update(newBinary).digest('hex'),
  sizeBytes: newBinary.byteLength,
}
const signature = cryptoSign(null, canonicalUpdateManifestBytes(manifest), pair.privateKey)
const envelopeText = JSON.stringify({
  manifest,
  signature: Buffer.from(signature).toString('base64'),
  keyId,
})
console.log(
  'release 1.3.0:',
  manifest.sizeBytes,
  'bytes, sha256',
  manifest.sha256.slice(0, 12) + '…'
)

// ---------------------------------------------------------------------------
// 3. The updater over a REAL temp binary: swap → restart → health → rollback.
section('3. the happy path (health check passes)')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-example-update-'))
const binaryPath = path.join(dir, 'vexel-companion.bin')
const oldBinary = Buffer.from('#!/bin/sh\necho vexel-companion 1.2.0\n')
fs.writeFileSync(binaryPath, oldBinary, { mode: 0o755 })

let restarts = 0
let healthy = true
const makeUpdater = (): ReturnType<typeof createCompanionUpdater> =>
  createCompanionUpdater({
    currentVersion: '1.2.0',
    policy: { disabled: false, pinnedVersion: null, channel: 'stable' },
    trustedKeyIds: [keyId],
    verify,
    fetchEnvelope: async () => envelopeText,
    fetchPayload: async () => new Uint8Array(newBinary),
    binaryPath,
    statePath: path.join(dir, 'update-state.json'),
    healthCheck: async () => healthy,
    restart: async () => {
      restarts += 1
    },
  })

const first = makeUpdater()
console.log('check():', JSON.stringify(await first.check(), null, 2).slice(0, 200) + '…')
const applied = await first.apply()
console.log('apply():', { ok: applied.ok, version: applied.version })
console.log(
  'binary content now:',
  fs.readFileSync(binaryPath, 'utf8').trim(),
  '| restarts:',
  restarts,
  '| backup:',
  fs.existsSync(binaryPath + '.previous')
)
console.log('status():', JSON.stringify(await first.status()))

// ---------------------------------------------------------------------------
// 4. "Failed update rolls back automatically." — health check says no.
// Reset the stage to the 1.2.0 state first (section 3 left 1.3.0 running).
section('4. the failed health check (automatic rollback)')
fs.writeFileSync(binaryPath, oldBinary, { mode: 0o755 })
fs.rmSync(binaryPath + '.previous', { force: true })
fs.rmSync(path.join(dir, 'update-state.json'), { force: true })
healthy = false
const bad = makeUpdater()
const failed = await bad.apply()
console.log({
  ok: failed.ok,
  rolledBack: failed.rolledBack,
  error: failed.error?.slice(0, 90) + '…',
})
console.log(
  'binary restored:',
  fs.readFileSync(binaryPath, 'utf8') === oldBinary.toString(),
  '| restarts now:',
  restarts
)
const state = JSON.parse(fs.readFileSync(path.join(dir, 'update-state.json'), 'utf8')) as {
  quarantined: string[]
}
console.log('quarantined:', state.quarantined, '— the channel never offers it again')
healthy = true

// ---------------------------------------------------------------------------
// 5. The quarantine is honored on the next check.
section('5. the quarantined version is skipped')
const after = makeUpdater()
console.log('check():', JSON.stringify(await after.check()))

// ---------------------------------------------------------------------------
// 6. Tamper rejection: a signature that does not verify never swaps.
section('6. the tampered manifest')
const beforeTamper = fs.readFileSync(binaryPath)
const other = generateKeyPairSync('ed25519')
const tampered = JSON.parse(envelopeText) as Record<string, unknown>
const badSignature = cryptoSign(null, canonicalUpdateManifestBytes(manifest), other.privateKey)
tampered['signature'] = Buffer.from(badSignature).toString('base64')
const attacker = createCompanionUpdater({
  currentVersion: '1.2.0',
  policy: { disabled: false, pinnedVersion: null, channel: 'stable' },
  trustedKeyIds: [keyId],
  verify,
  fetchEnvelope: async () => JSON.stringify(tampered),
  fetchPayload: async () => new Uint8Array(newBinary),
  binaryPath,
  statePath: path.join(dir, 'update-state.json'),
  healthCheck: async () => true,
  restart: async () => {
    restarts += 1
  },
})
const rejected = await attacker.apply()
console.log({
  ok: rejected.ok,
  error: rejected.error?.slice(0, 80),
  binaryUnchanged: fs.readFileSync(binaryPath).equals(beforeTamper),
})

// ---------------------------------------------------------------------------
// 7. "Mismatched versions show a specific fix, never a generic error."
section('7. the handshake mismatch messages')
const cases = [
  {
    label: 'daemon older than the extension',
    input: { local: { major: 1, minor: 1 }, peer: { major: 1, minor: 0 } },
  },
  {
    label: 'extension below the advertised minExtension floor',
    input: {
      local: { major: 1, minor: 0 },
      peer: { major: 1, minor: 1 },
      minExtension: 1,
    },
  },
  {
    label: 'the session needs a capability the daemon does not provide',
    input: {
      local: { major: 1, minor: 1 },
      peer: { major: 1, minor: 1 },
      missingCapability: 'search',
    },
  },
]
for (const c of cases) {
  const msg = describeVersionMismatch(c.input)
  console.log('\n' + c.label + ' → ' + msg.code)
  console.log('  summary:', msg.summary)
  console.log('  fix:    ', msg.fix, msg.command ? '(run: ' + msg.command + ')' : '')
}

// ---------------------------------------------------------------------------
// 8. The enterprise opt-out: no fetch, no swap, ever.
section('8. the enterprise opt-out')
let fetched = 0
const lockedDown = createCompanionUpdater({
  currentVersion: '1.2.0',
  policy: { disabled: true, pinnedVersion: null, channel: 'stable' },
  trustedKeyIds: [keyId],
  verify,
  fetchEnvelope: async () => {
    fetched += 1
    return envelopeText
  },
  fetchPayload: async () => new Uint8Array(newBinary),
  binaryPath,
  statePath: path.join(dir, 'update-state.json'),
  healthCheck: async () => true,
  restart: async () => {
    restarts += 1
  },
})
const optOut = await lockedDown.apply()
console.log({
  ok: optOut.ok,
  error: optOut.error,
  channelFetches: fetched,
  binaryUnchanged: fs.readFileSync(binaryPath).equals(beforeTamper),
})

console.log(
  '\nversions touched: 1.2.0 → ' +
    formatUpdateSemVer(manifest.version) +
    ' (rolled back to 1.2.0, quarantine recorded)'
)
fs.rmSync(dir, { recursive: true, force: true })
