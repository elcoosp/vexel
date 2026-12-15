/**
 * license — the M150 companion licensing service (the executor half;
 * core/licensing.ts owns the decision tables).
 *
 * M150 (milestones/M150.md) scope, quoted verbatim:
 *   - "Ed25519 offline-verified license files with expiry and seat
 *     metadata."
 *   - "License UI and graceful degradation of paid features."
 *
 * Plan acceptance criteria pinned here (quoted verbatim):
 *   - "No network call is required to validate a license." — activation
 *     and status run Ed25519 verification over the canonical bytes
 *     through node:crypto (the M69 update-manifest precedent) with the
 *     caller-supplied clock: no fetch, no socket, no DNS — the file is
 *     verified entirely offline.
 *   - "Tampered licenses rejected." — an invalid license never lands in
 *     the state dir: activation verifies FIRST, then writes atomically
 *     (tmp + rename, 0600, the M74 policy.json discipline); a corrupted
 *     file on disk answers the honest unlicensed verdict, never a crash.
 *
 * Trusted keys: `LICENSE_TRUSTED_KEY_IDS` is EMPTY until the maintainer
 * publishes the first license key (the certificates are the ROADMAP
 * §11.3 human decision, like the M68 signing keys) — `license activate
 * --trust-key-id <id>` records the operator's explicit opt-in in the
 * trust file (0600), mirroring the M67 opt-in dev ids. The CLI: `license
 * status | activate <file> [--trust-key-id ID] | deactivate`.
 */
import { createPublicKey, verify as cryptoVerify } from 'node:crypto'
import fsSync from 'node:fs'
import path from 'node:path'
import {
  LICENSE_SCHEMA,
  describeLicenseStatus,
  parseLicenseFile,
  verifyLicense,
  type LicenseDoc,
  type LicenseStatusRow,
  type LicenseVerifyPort,
  type LicenseVerdict,
} from '@vexel/core'

export const LICENSE_FILE = 'license.json'
export const LICENSE_TRUST_FILE = 'license-keys.json'
export const LICENSE_SEATS_FILE = 'license-seats.json'

/**
 * The trusted license keys. EMPTY by design (ADR 0114): the first key
 * id is published by the maintainer (ROADMAP §11.3), operators opt in
 * explicitly through `license activate --trust-key-id`.
 */
export const LICENSE_TRUSTED_KEY_IDS: readonly string[] = []

export interface LicenseFs {
  exists(p: string): boolean
  read(p: string): string | null
  write(p: string, contents: string, mode?: number): void
  remove(p: string): void
}

export const nodeLicenseFs: LicenseFs = {
  exists: (p) => fsSync.existsSync(p),
  read: (p) => (fsSync.existsSync(p) ? fsSync.readFileSync(p, 'utf8') : null),
  write: (p, contents, mode = 0o600) => {
    fsSync.mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 })
    const tmp = p + '.tmp'
    fsSync.writeFileSync(tmp, contents, { mode })
    fsSync.renameSync(tmp, p)
  },
  remove: (p) => {
    if (fsSync.existsSync(p)) fsSync.unlinkSync(p)
  },
}

/** The real Ed25519 verify port over node:crypto (detached, Ed25519). */
export function nodeLicenseVerifyPort(publicKeyPem: string): LicenseVerifyPort {
  const key = createPublicKey({ key: publicKeyPem, format: 'pem' })
  return {
    verify(data: Uint8Array, signature: string): boolean {
      try {
        return cryptoVerify(null, Buffer.from(data), key, Buffer.from(signature, 'base64'))
      } catch {
        return false
      }
    },
  }
}

// ---------------------------------------------------------------------------
// The trust file — the operator's explicit key opt-ins
// ---------------------------------------------------------------------------

export function trustedKeyIds(stateDir: string, fs: LicenseFs): readonly string[] {
  const trusted = [...LICENSE_TRUSTED_KEY_IDS]
  const raw = fs.read(path.join(stateDir, LICENSE_TRUST_FILE))
  if (raw !== null) {
    try {
      const parsed: unknown = JSON.parse(raw)
      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        !Array.isArray(parsed) &&
        Array.isArray((parsed as Record<string, unknown>)['keyIds'])
      ) {
        for (const id of (parsed as { keyIds: unknown[] }).keyIds) {
          if (typeof id === 'string' && id !== '' && !trusted.includes(id)) trusted.push(id)
        }
      }
    } catch {
      // A corrupted trust file contributes nothing — never a crash.
    }
  }
  return trusted
}

// ---------------------------------------------------------------------------
// Activation + status — verify FIRST, then write atomically
// ---------------------------------------------------------------------------

export type LicenseActivation =
  | { readonly ok: true; readonly license: LicenseDoc }
  | { readonly ok: false; readonly reason: string }

/**
 * Activate a license file: parse → verify OFFLINE (signature, trusted
 * key, window, expiry, feature bounds) → write atomically (0600) with
 * the key id opted into the trust file. An invalid license writes
 * NOTHING.
 */
export async function activateLicense(input: {
  readonly stateDir: string
  readonly raw: unknown
  readonly now: number
  readonly publicKeyPem: string
  readonly trustKeyIds?: readonly string[]
  readonly fs?: LicenseFs
}): Promise<LicenseActivation> {
  const fs = input.fs ?? nodeLicenseFs
  const parsed = parseLicenseFile(input.raw)
  if (!parsed.ok) return { ok: false, reason: parsed.reason }
  const trustKeyIds = [...trustedKeyIds(input.stateDir, fs)]
  for (const id of input.trustKeyIds ?? []) {
    if (!trustKeyIds.includes(id)) trustKeyIds.push(id)
  }
  const verdict = await runVerify(parsed.doc, input.publicKeyPem, trustKeyIds, input.now)
  if (!verdict.ok) return { ok: false, reason: verdict.code + ': ' + verdict.reason }
  fs.write(path.join(input.stateDir, LICENSE_FILE), JSON.stringify(parsed.doc, null, 2) + '\n')
  if (input.trustKeyIds !== undefined && input.trustKeyIds.length > 0) {
    fs.write(
      path.join(input.stateDir, LICENSE_TRUST_FILE),
      JSON.stringify({ schema: 'vexel.license-keys/v1', keyIds: trustKeyIds }, null, 2) + '\n'
    )
  }
  return { ok: true, license: parsed.doc }
}

function runVerify(
  doc: LicenseDoc,
  publicKeyPem: string,
  trustKeyIds: readonly string[],
  now: number
): Promise<LicenseVerdict> {
  return verifyLicense(doc, {
    verifyPort: nodeLicenseVerifyPort(publicKeyPem),
    trustedKeyIds: trustKeyIds,
    now,
  })
}

/** The honest unlicensed verdict shape for missing/corrupted files. */
function unlicensed(reason: string): LicenseVerdict {
  return { ok: false, code: 'TAMPERED', reason }
}

/**
 * The license status: verify the persisted file offline and render the
 * status rows (the license UI's data). A missing license is the honest
 * unlicensed default; a corrupted one never crashes the daemon.
 */
export async function licenseStatus(input: {
  readonly stateDir: string
  readonly now: number
  readonly publicKeyPem: string
  readonly fs?: LicenseFs
}): Promise<{ readonly verdict: LicenseVerdict; readonly rows: readonly LicenseStatusRow[] }> {
  const fs = input.fs ?? nodeLicenseFs
  const raw = fs.read(path.join(input.stateDir, LICENSE_FILE))
  if (raw === null) {
    const verdict = unlicensed('no license file — the free tier covers every existing feature')
    return { verdict, rows: describeLicenseStatus(verdict, []) }
  }
  let parsedRaw: unknown
  try {
    parsedRaw = JSON.parse(raw)
  } catch {
    const verdict = unlicensed('corrupted license file — treated as unlicensed')
    return { verdict, rows: describeLicenseStatus(verdict, []) }
  }
  const withSchema = { schema: LICENSE_SCHEMA, ...(parsedRaw as Record<string, unknown>) }
  const parsed = parseLicenseFile(withSchema)
  const verdict = parsed.ok
    ? await runVerify(parsed.doc, input.publicKeyPem, trustedKeyIds(input.stateDir, fs), input.now)
    : unlicensed(parsed.reason)
  return { verdict, rows: describeLicenseStatus(verdict, licenseSeats(input.stateDir, fs)) }
}

// ---------------------------------------------------------------------------
// Seat ledger — the device-local records
// ---------------------------------------------------------------------------

export interface SeatRecord {
  readonly seatId: string
  readonly activatedAt: string
}

export function licenseSeats(stateDir: string, fs: LicenseFs): readonly SeatRecord[] {
  const raw = fs.read(path.join(stateDir, LICENSE_SEATS_FILE))
  if (raw === null) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      Array.isArray((parsed as Record<string, unknown>)['seats'])
    ) {
      return ((parsed as { seats: unknown[] }).seats as Record<string, unknown>[])
        .filter(
          (s) =>
            typeof s['seatId'] === 'string' &&
            typeof s['activatedAt'] === 'string' &&
            s['seatId'] !== '' &&
            s['activatedAt'] !== ''
        )
        .map((s) => ({
          seatId: s['seatId'] as string,
          activatedAt: s['activatedAt'] as string,
        }))
    }
  } catch {
    // Corrupted ledger → honest empty.
  }
  return []
}

// ---------------------------------------------------------------------------
// The CLI verb — status | activate <file> [--trust-key-id ID] | deactivate
// ---------------------------------------------------------------------------

function parseArgs(argv: readonly string[]): Record<string, string | boolean> {
  const args: Record<string, string | boolean> = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === undefined) continue
    if (arg.startsWith('--')) {
      const value = argv[i + 1]
      if (value !== undefined && !value.startsWith('--')) {
        args[arg.slice(2)] = value
        i++
      } else {
        args[arg.slice(2)] = true
      }
    } else {
      args['file'] = arg
    }
  }
  return args
}

/**
 * The `vexel-companion license` verb. The public key comes from
 * `--public-key <pem-file>` (the maintainer-published key) or the
 * VEXEL_LICENSE_PUBLIC_KEY env path; without one the activation refuses
 * honestly (no key = no verification = no license).
 */
export async function runLicenseCommand(
  argv: readonly string[],
  io: {
    readonly stateDir: string
    readonly log: (line: string) => void
    readonly error: (line: string) => void
  }
): Promise<number> {
  const [verb, ...rest] = argv
  const fs = nodeLicenseFs
  const args = parseArgs(rest)
  const now = Date.now()
  const publicKeyPath =
    (typeof args['public-key'] === 'string' ? args['public-key'] : undefined) ??
    process.env['VEXEL_LICENSE_PUBLIC_KEY']
  if (verb === 'status') {
    if (publicKeyPath === undefined || !fs.exists(publicKeyPath)) {
      io.log('license: no public key configured — set --public-key <pem file>')
      io.log('  state: the free tier covers every existing feature (ADR 0114)')
      return 0
    }
    const pem = fs.read(publicKeyPath) ?? ''
    const { rows } = await licenseStatus({ stateDir: io.stateDir, now, publicKeyPem: pem, fs })
    for (const row of rows) io.log('  ' + row.label + ': ' + row.value)
    return 0
  }
  if (verb === 'activate') {
    const file = typeof args['file'] === 'string' ? args['file'] : undefined
    if (file === undefined || !fs.exists(file)) {
      io.error('license activate <file> — the license file is required')
      return 1
    }
    if (publicKeyPath === undefined || !fs.exists(publicKeyPath)) {
      io.error('license: no public key configured — pass --public-key <pem file>')
      return 1
    }
    const pem = fs.read(publicKeyPath) ?? ''
    let raw: unknown
    try {
      raw = JSON.parse(fs.read(file) ?? 'null')
    } catch (err) {
      io.error('license: not a JSON license file — ' + String(err))
      return 1
    }
    const trustKeyIds =
      typeof args['trust-key-id'] === 'string' ? [args['trust-key-id']] : undefined
    const result = await activateLicense({
      stateDir: io.stateDir,
      raw,
      now,
      publicKeyPem: pem,
      ...(trustKeyIds !== undefined ? { trustKeyIds } : {}),
      fs,
    })
    if (!result.ok) {
      io.error('license refused: ' + result.reason)
      return 1
    }
    io.log(
      'license active: ' +
        result.license.licensee +
        ' (' +
        result.license.tier +
        ', ' +
        String(result.license.seats) +
        ' seats)'
    )
    return 0
  }
  if (verb === 'deactivate') {
    fs.remove(path.join(io.stateDir, LICENSE_FILE))
    fs.remove(path.join(io.stateDir, LICENSE_SEATS_FILE))
    io.log('license removed — the free tier covers every existing feature')
    return 0
  }
  io.error(
    'usage: vexel-companion license status | activate <file> [--trust-key-id ID] | deactivate'
  )
  return 1
}
