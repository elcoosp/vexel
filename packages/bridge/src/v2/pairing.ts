/**
 * M15 (milestones/M15.md) — pairing flow and key store.
 *
 * "Pairing: bridge prints 8-char code (valid 120 s, single use); popup
 *  submits; both derive a 256-bit key via HKDF; extension stores the key
 *  only in `chrome.storage.local`." / "Key rotation every 30 days or on
 *  demand; revoke-all command `vexel-bridge revoke`."
 *
 * Flow: the unpaired bridge prints a one-time code bound to a 120 s
 * session. The popup POSTs the code to `/v1/pair/confirm` (public but
 * code-gated, ≤ 5 attempts per session); on success the bridge provisions
 * a fresh 256-bit secret and delivers it once over loopback. The signing
 * key itself is then derived on BOTH ends with HKDF (core/bridge-auth) —
 * the stored secret is never used directly as a key. Keys live in the
 * 0600 state file `bridge-auth.json`, die at 30 days (re-pair required)
 * and can be wiped with `vexel-bridge revoke`.
 */
import { randomBytes } from 'node:crypto'
import fsSync from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { generatePairingCode, normalizePairingCode } from '@vexel/core'
import { BridgeError } from './errors.ts'

export interface PairedKey {
  keyId: string
  /** 256-bit secret, base64url. The signing key derives from this. */
  secret: string
  createdAt: number
  label?: string
}

export interface PairingSession {
  /** Display form: XXXX-XXXX (unambiguous alphabet). */
  code: string
  expiresAt: number
}

interface AuthStoreFile {
  version: 1
  keys: PairedKey[]
}

export interface PairingManagerOptions {
  /** State directory for the store file (defaults like bridge.json). */
  stateDir?: string
  /** Explicit keys (tests) — in-memory only, never persisted. */
  keys?: readonly PairedKey[]
  now?: () => number
  codeTtlMs?: number
  maxKeyAgeMs?: number
  /** Explicit store path (tests). */
  storePath?: string
}

export const DEFAULT_CODE_TTL_MS = 120_000
export const DEFAULT_MAX_KEY_AGE_MS = 30 * 24 * 3600 * 1000
const MAX_ATTEMPTS = 5

export function authStoreFilePath(stateDir?: string, storePath?: string): string {
  if (storePath) return storePath
  const dir = stateDir ?? process.env.VEXEL_STATE_DIR ?? path.join(os.homedir(), '.local', 'state')
  return path.join(dir, 'vexel', 'bridge-auth.json')
}

export class PairingManager {
  private readonly keys: PairedKey[]
  private session: { code: string; expiresAt: number; consumed: boolean; attempts: number } | null =
    null
  private readonly now: () => number
  private readonly codeTtlMs: number
  private readonly maxKeyAgeMs: number
  private readonly storePath: string | null

  constructor(opts: PairingManagerOptions = {}) {
    this.now = opts.now ?? (() => Date.now())
    this.codeTtlMs = opts.codeTtlMs ?? DEFAULT_CODE_TTL_MS
    this.maxKeyAgeMs = opts.maxKeyAgeMs ?? DEFAULT_MAX_KEY_AGE_MS
    this.keys = opts.keys ? [...opts.keys] : []
    // Explicit keys are an in-memory fixture: writes never hit the disk.
    this.storePath = opts.keys ? null : authStoreFilePath(opts.stateDir, opts.storePath)
    if (!opts.keys) this.load()
  }

  private load(): void {
    if (!this.storePath) return
    try {
      const parsed = JSON.parse(fsSync.readFileSync(this.storePath, 'utf8')) as AuthStoreFile
      if (parsed && parsed.version === 1 && Array.isArray(parsed.keys)) {
        for (const key of parsed.keys) {
          if (typeof key?.keyId === 'string' && typeof key?.secret === 'string') {
            this.keys.push({
              keyId: key.keyId,
              secret: key.secret,
              createdAt: Number(key.createdAt) || 0,
            })
          }
        }
      }
    } catch {
      // First start: no store yet.
    }
  }

  private persist(): void {
    if (!this.storePath) return
    const payload: AuthStoreFile = { version: 1, keys: this.keys.map((k) => ({ ...k })) }
    fsSync.mkdirSync(path.dirname(this.storePath), { recursive: true, mode: 0o700 })
    fsSync.writeFileSync(this.storePath, JSON.stringify(payload, null, 2) + '\n', { mode: 0o600 })
  }

  /** Live key list for the verifier (rotations apply immediately). */
  listKeys(): readonly PairedKey[] {
    return this.keys
  }

  hasKeys(): boolean {
    return this.keys.length > 0
  }

  /** The key only if it exists AND is inside the 30-day rotation window. */
  verifyKey(keyId: string): PairedKey | null {
    const key = this.keys.find((k) => k.keyId === keyId)
    if (!key) return null
    if (this.now() - key.createdAt > this.maxKeyAgeMs) return null
    return key
  }

  /** The active pairing session, refreshed when expired (M15: 120 s). */
  ensureSession(): PairingSession {
    if (
      this.session &&
      !this.session.consumed &&
      this.session.expiresAt > this.now() &&
      this.session.attempts < MAX_ATTEMPTS
    ) {
      return { code: this.session.code, expiresAt: this.session.expiresAt }
    }
    this.session = {
      code: generatePairingCode((n) => randomBytes(n)),
      expiresAt: this.now() + this.codeTtlMs,
      consumed: false,
      attempts: 0,
    }
    return { code: this.session.code, expiresAt: this.session.expiresAt }
  }

  /**
   * Exchange the printed code for a provisioned signing key. Single use,
   * ≤ 5 wrong attempts per session, clear errors for wrong/expired codes
   * (M15 acceptance criterion).
   */
  confirmPairing(rawCode: string): PairedKey {
    const session = this.session
    if (!session || session.consumed || session.attempts >= MAX_ATTEMPTS) {
      throw new BridgeError(
        'E_INVALID',
        undefined,
        'No valid pairing session — generate a new code (`vexel-bridge pair`) and try again (invalid).'
      )
    }
    if (session.expiresAt <= this.now()) {
      throw new BridgeError(
        'E_INVALID',
        undefined,
        'Pairing code expired — generate a new one (`vexel-bridge pair`).'
      )
    }
    session.attempts += 1
    if (normalizePairingCode(rawCode) !== session.code) {
      if (session.attempts >= MAX_ATTEMPTS) {
        // Brute-force cap: the session dies even for the correct code.
        session.consumed = true
        throw new BridgeError(
          'E_INVALID',
          undefined,
          'Too many wrong pairing attempts — session invalidated.'
        )
      }
      throw new BridgeError('E_INVALID', undefined, 'Wrong pairing code.')
    }
    session.consumed = true
    const key = this.provisionKey()
    return key
  }

  /** Provision a fresh 256-bit key (keyId `k` + 16 hex chars) and persist. */
  provisionKey(label?: string): PairedKey {
    const key: PairedKey = {
      keyId: 'k' + randomBytes(8).toString('hex'),
      secret: randomBytes(32).toString('base64url'),
      createdAt: this.now(),
      ...(label ? { label } : {}),
    }
    this.keys.push(key)
    this.persist()
    return key
  }

  /** M15: rotation on demand — the calling key is replaced immediately. */
  rotateKey(currentKeyId: string): PairedKey {
    const index = this.keys.findIndex((k) => k.keyId === currentKeyId)
    if (index === -1) {
      throw new BridgeError('E_AUTH', 401, 'Unknown key id — nothing to rotate.')
    }
    this.keys.splice(index, 1)
    const key = this.provisionKey()
    return key
  }

  /** `vexel-bridge revoke`: wipe every paired key (and the session). */
  revokeAllKeys(): void {
    this.keys.length = 0
    this.session = null
    this.persist()
    if (this.storePath) {
      try {
        fsSync.rmSync(this.storePath, { force: true })
      } catch {
        // Already gone.
      }
    }
  }
}
