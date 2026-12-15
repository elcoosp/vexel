/**
 * M150 — the companion licensing service (executor half).
 *
 * milestones/M150.md acceptance criteria pinned here (quoted verbatim):
 *   - "No network call is required to validate a license." — the tests
 *     run REAL Ed25519 verification vectors over node:crypto
 *     (generateKeyPairSync('ed25519') → sign the canonical bytes →
 *     verify) with no socket, no fetch, no network of any kind.
 *   - "Tampered licenses rejected." — a flipped payload byte, a flipped
 *     signature, an unknown key, an expired window and a corrupted file
 *     on disk each answer the honest refusal; an invalid license writes
 *     NOTHING into the state dir.
 *   - "Free features remain unaffected." — a missing license is the
 *     honest default and every row names the free-tier boundary.
 */
import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto'
import fsSync from 'node:fs'
import path from 'node:path'
import { tempDir } from './helpers.ts'
import { describe, expect, it } from 'vitest'
import { LICENSE_SCHEMA, licenseSigningBytes, type LicenseUnsigned } from '@vexel/core'
import {
  LICENSE_FILE,
  activateLicense,
  licenseStatus,
  nodeLicenseFs,
  runLicenseCommand,
} from '../src/license.ts'

const NOW = Date.parse('2026-12-15T00:00:00.000Z')

/** A real Ed25519 keypair + the signed license envelope. */
function licensedFixture(overrides: Partial<LicenseUnsigned> = {}): {
  stateDir: string
  publicKeyPem: string
  doc: Record<string, unknown>
} {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const publicKeyPem = publicKey.export({ format: 'pem', type: 'spki' }).toString()
  const unsigned: LicenseUnsigned = {
    keyId: 'vexel-license-2026',
    licensee: 'Acme Corp',
    tier: 'team',
    seats: 5,
    issuedAt: '2026-01-01T00:00:00.000Z',
    expiresAt: '2027-01-01T00:00:00.000Z',
    features: [],
    ...overrides,
  }
  const signature = cryptoSign(null, Buffer.from(licenseSigningBytes(unsigned)), privateKey)
  const doc = {
    schema: LICENSE_SCHEMA,
    ...unsigned,
    signature: signature.toString('base64'),
  }
  const stateDir = tempDir('vexel-license-state-')
  return { stateDir, publicKeyPem, doc }
}

describe('activateLicense — verify first, then write (real Ed25519 vectors)', () => {
  it('activates a genuine license with the operator trust opt-in and persists it', async () => {
    const { stateDir, publicKeyPem, doc } = licensedFixture()
    const result = await activateLicense({
      stateDir,
      raw: doc,
      now: NOW,
      publicKeyPem,
      trustKeyIds: ['vexel-license-2026'],
    })
    expect(result.ok).toBe(true)
    const persisted = nodeLicenseFs.read(path.join(stateDir, LICENSE_FILE))
    expect(persisted).not.toBeNull()
    expect(persisted).toContain('Acme Corp')
    const trust = nodeLicenseFs.read(path.join(stateDir, 'license-keys.json'))
    expect(trust).toContain('vexel-license-2026')
  })

  it('refuses an untrusted key before verification and writes NOTHING', async () => {
    const { stateDir, publicKeyPem, doc } = licensedFixture()
    const result = await activateLicense({ stateDir, raw: doc, now: NOW, publicKeyPem })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.reason).toContain('UNKNOWN_KEY')
      expect(result.reason).toContain('vexel-license-2026')
    }
    expect(nodeLicenseFs.exists(path.join(stateDir, LICENSE_FILE))).toBe(false)
    // The trust file records nothing without an explicit opt-in.
    expect(nodeLicenseFs.exists(path.join(stateDir, 'license-keys.json'))).toBe(false)
  })

  it('refuses a tampered payload and writes NOTHING (tampered licenses rejected)', async () => {
    const { stateDir, publicKeyPem, doc } = licensedFixture()
    const tampered = { ...doc, seats: 500 } // any payload flip breaks the signature
    const result = await activateLicense({
      stateDir,
      raw: tampered,
      now: NOW,
      publicKeyPem,
      trustKeyIds: ['vexel-license-2026'],
    })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toContain('TAMPERED')
    expect(nodeLicenseFs.exists(path.join(stateDir, LICENSE_FILE))).toBe(false)
  })

  it('refuses a signature made by a different key (wrong signer)', async () => {
    const { stateDir, publicKeyPem, doc } = licensedFixture()
    const otherKey = generateKeyPairSync('ed25519').publicKey
    const result = await activateLicense({
      stateDir,
      raw: doc,
      now: NOW,
      publicKeyPem: otherKey.export({ format: 'pem', type: 'spki' }).toString(),
      trustKeyIds: ['vexel-license-2026'],
    })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toMatch(/TAMPERED/)
    void publicKeyPem
  })

  it('refuses an expired license naming the window', async () => {
    const { stateDir, publicKeyPem, doc } = licensedFixture({
      issuedAt: '2026-01-01T00:00:00.000Z',
      expiresAt: '2026-06-01T00:00:00.000Z',
    })
    const result = await activateLicense({
      stateDir,
      raw: doc,
      now: NOW,
      publicKeyPem,
      trustKeyIds: ['vexel-license-2026'],
    })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toContain('EXPIRED')
  })
})

describe('licenseStatus — the offline status surface', () => {
  it('answers the honest unlicensed default when no license exists', async () => {
    const stateDir = tempDir('vexel-license-state-')
    const { rows } = await licenseStatus({
      stateDir,
      now: NOW,
      publicKeyPem: 'unused',
      fs: nodeLicenseFs,
    })
    expect(rows[0]?.value).toBe('unlicensed')
    expect(rows.some((r) => r.value.match(/free/))).toBe(true)
  })

  it('verifies the persisted license offline and renders the licensed rows', async () => {
    const { stateDir, publicKeyPem, doc } = licensedFixture()
    await activateLicense({
      stateDir,
      raw: doc,
      now: NOW,
      publicKeyPem,
      trustKeyIds: ['vexel-license-2026'],
    })
    const { verdict, rows } = await licenseStatus({ stateDir, now: NOW, publicKeyPem })
    expect(verdict.ok).toBe(true)
    const byLabel = new Map(rows.map((r) => [r.label, r.value]))
    expect(byLabel.get('state')).toBe('licensed')
    expect(byLabel.get('validation')).toMatch(/offline/)
  })

  it('a corrupted license file degrades honestly instead of crashing', async () => {
    const stateDir = tempDir('vexel-license-state-')
    fsSync.mkdirSync(stateDir, { recursive: true })
    fsSync.writeFileSync(path.join(stateDir, LICENSE_FILE), '{not json', { mode: 0o600 })
    const { verdict, rows } = await licenseStatus({ stateDir, now: NOW, publicKeyPem: 'x' })
    expect(verdict.ok).toBe(false)
    expect(rows[0]?.value).toBe('unlicensed')
  })
})

describe('runLicenseCommand — the CLI verb', () => {
  it('activates through the CLI and reports status (no network involved)', async () => {
    const { stateDir, publicKeyPem, doc } = licensedFixture()
    const keyPath = path.join(stateDir, 'license-pub.pem')
    fsSync.writeFileSync(keyPath, publicKeyPem, { mode: 0o600 })
    const licensePath = path.join(stateDir, 'incoming-license.json')
    fsSync.writeFileSync(licensePath, JSON.stringify(doc), { mode: 0o600 })
    const log: string[] = []
    const errors: string[] = []
    const io = {
      stateDir,
      log: (line: string) => log.push(line),
      error: (line: string) => errors.push(line),
    }
    const activated = await runLicenseCommand(
      ['activate', licensePath, '--public-key', keyPath, '--trust-key-id', 'vexel-license-2026'],
      io
    )
    expect(activated).toBe(0)
    expect(errors).toHaveLength(0)
    const status = await runLicenseCommand(['status', '--public-key', keyPath], io)
    expect(status).toBe(0)
    expect(log.join('\n')).toMatch(/licensed/)
  })

  it('refuses activation without a public key (no key = no verification)', async () => {
    const { stateDir, doc } = licensedFixture()
    const licensePath = path.join(stateDir, 'incoming-license.json')
    fsSync.writeFileSync(licensePath, JSON.stringify(doc), { mode: 0o600 })
    const errors: string[] = []
    const code = await runLicenseCommand(['activate', licensePath], {
      stateDir,
      log: () => {},
      error: (line: string) => errors.push(line),
    })
    expect(code).toBe(1)
    expect(errors.join('\n')).toMatch(/public key/)
  })
})
