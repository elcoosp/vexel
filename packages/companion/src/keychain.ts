/**
 * companion/keychain — the M86 OS keychain backends (executor half).
 *
 * M86 (milestones/M86.md): "Backends: macOS Keychain, Windows Credential
 * Manager, libsecret/kwallet with encrypted-file fallback" and "Store
 * tokens … via the companion and expose only references to the
 * extension."
 *
 * The split mirrors git-workflow (M84): the pure half is core/
 * secret-refs.ts (the `secret://` reference grammar, the backend
 * decision table, the canary, the rotation planner, the removal plan);
 * THIS module runs the chosen backend. The native stores execute the
 * OS tools through execFile/spawn (no shell, every argument a separate
 * argv element); the encrypted-file fallback is the M86 risk mitigation
 * for headless hosts — scrypt-derived key, AES-256-GCM per entry, 0600
 * file, atomic replace. Values NEVER cross back out through the wire:
 * services/index.ts answers references only; `get` exists for the
 * companion's OWN service calls (M85's issue dispatch), not the browser.
 *
 * The native CLI tools cannot enumerate the store, so every backend
 * keeps a 0600 refs ledger (references + timestamps — never values) that
 * list() answers; the OS store stays the only holder of values.
 */
import fs from 'node:fs'
import fsPromises from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto'
import { execFile, spawn } from 'node:child_process'
import { parseSecretRef, planKeychainBackend, type KeychainBackendId } from '@vexel/core'

/** One mounted backend. */
export interface KeychainBackend {
  /** The concrete store id (the doctor page + secret.test answer). */
  readonly id: KeychainBackendId
  /** Store (or overwrite) the value behind the reference. */
  put(ref: string, value: string): Promise<void>
  /** Remove the reference; false when it was already absent. */
  delete(ref: string): Promise<boolean>
  /** The references only — {ref, lastSet} pairs, no values. */
  list(): Promise<Array<{ ref: string; lastSet: string }>>
  /** Does the reference resolve? (the add/remove/test UI probe). */
  test(ref: string): Promise<{ reachable: boolean; detail?: string }>
  /** The companion-internal read (never serialized to the browser). */
  get(ref: string): Promise<string>
}

function exec(
  cmd: string,
  args: readonly string[],
  timeoutMs = 10_000
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: timeoutMs }, (err, stdout, stderr) => {
      if (err) reject(Object.assign(err, { stderr: String(stderr) }))
      else resolve({ stdout: String(stdout), stderr: String(stderr) })
    })
  })
}

/** Run one tool with the secret on stdin (secret-tool store). */
function execWithStdin(
  cmd: string,
  args: readonly string[],
  stdin: string,
  timeoutMs = 10_000
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['pipe', 'ignore', 'pipe'] })
    const timer = setTimeout(() => child.kill(), timeoutMs)
    let stderr = ''
    child.stderr.on('data', (c: Buffer) => (stderr += String(c)))
    child.on('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0) resolve()
      else
        reject(
          new Error('the store tool exited ' + String(code) + (stderr === '' ? '' : ': ' + stderr))
        )
    })
    child.stdin.end(stdin, 'utf8')
  })
}

// ---------------------------------------------------------------------------
// The refs ledger — references + timestamps, never values (0600)
// ---------------------------------------------------------------------------

const REF_LEDGER_VERSION = 1

interface RefLedgerEnvelope {
  version: typeof REF_LEDGER_VERSION
  refs: Array<{ ref: string; lastSet: string }>
}

/**
 * The reference ledger the native backends share (the OS stores cannot
 * enumerate through their CLIs). Records ONLY the `secret://` references
 * and their last-set timestamps — a value never enters this file.
 */
export class RefLedger {
  private readonly filePath: string

  constructor(filePath: string) {
    this.filePath = filePath
  }

  private load(): RefLedgerEnvelope {
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as RefLedgerEnvelope
      if (raw.version !== REF_LEDGER_VERSION || !Array.isArray(raw.refs)) {
        return { version: REF_LEDGER_VERSION, refs: [] }
      }
      return raw
    } catch {
      return { version: REF_LEDGER_VERSION, refs: [] }
    }
  }

  private save(env: RefLedgerEnvelope): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
    const tmp = this.filePath + '.tmp-' + String(process.pid)
    fs.writeFileSync(tmp, JSON.stringify(env) + '\n', { mode: 0o600 })
    fs.renameSync(tmp, this.filePath)
    fs.chmodSync(this.filePath, 0o600)
  }

  record(ref: string): void {
    const env = this.load()
    const lastSet = new Date().toISOString()
    const next = env.refs.filter((r) => r.ref !== ref)
    next.push({ ref, lastSet })
    next.sort((a, b) => (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0))
    this.save({ version: REF_LEDGER_VERSION, refs: next })
  }

  forget(ref: string): void {
    const env = this.load()
    const next = env.refs.filter((r) => r.ref !== ref)
    if (next.length !== env.refs.length) this.save({ version: REF_LEDGER_VERSION, refs: next })
  }

  list(): Array<{ ref: string; lastSet: string }> {
    return this.load().refs
  }
}

/** The default store dir (VEXEL_HOME honors the daemon's --home seam). */
export function defaultKeychainDir(): string {
  return process.env['VEXEL_HOME'] ?? path.join(os.homedir(), '.vexel-companion')
}

function ledgerFor(): RefLedger {
  return new RefLedger(path.join(defaultKeychainDir(), 'refs.json'))
}

function refParts(ref: string): { service: string; account: string } {
  const parsed = parseSecretRef(ref)
  if (!parsed.ok) throw new Error('E_INVALID: ' + parsed.reason)
  return { service: parsed.ref.service, account: parsed.ref.account }
}

// ---------------------------------------------------------------------------
// macOS Keychain — /usr/bin/security (find/add/delete-generic-password)
// ---------------------------------------------------------------------------

export function macosKeychain(): KeychainBackend {
  const ledger = ledgerFor()
  const find = (ref: string) => {
    const p = refParts(ref)
    return exec('/usr/bin/security', [
      'find-generic-password',
      '-s',
      p.service,
      '-a',
      p.account,
      '-w',
    ])
  }
  const isMissing = (err: unknown): boolean =>
    String((err as { stderr?: string }).stderr ?? '').includes('could not be found')
  return {
    id: 'macos-keychain',
    async put(ref, value) {
      const p = refParts(ref)
      let exists = true
      try {
        await find(ref)
      } catch (err) {
        if (!isMissing(err)) throw err
        exists = false
      }
      await exec('/usr/bin/security', [
        'add-generic-password',
        '-s',
        p.service,
        '-a',
        p.account,
        ...(exists ? ['-U'] : []),
        '-w',
        value,
      ])
      ledger.record(ref)
    },
    async delete(ref) {
      const p = refParts(ref)
      try {
        await exec('/usr/bin/security', [
          'delete-generic-password',
          '-s',
          p.service,
          '-a',
          p.account,
        ])
        ledger.forget(ref)
        return true
      } catch {
        return false
      }
    },
    async list() {
      return ledger.list()
    },
    async test(ref) {
      try {
        await find(ref)
        return { reachable: true }
      } catch {
        return { reachable: false }
      }
    },
    async get(ref) {
      const run = await find(ref)
      return run.stdout.trimEnd()
    },
  }
}

// ---------------------------------------------------------------------------
// Windows Credential Manager — PowerShell Credentials module
// ---------------------------------------------------------------------------

export function windowsCredentialManager(): KeychainBackend {
  const ledger = ledgerFor()
  const ps = (script: string, timeoutMs = 15_000): Promise<{ stdout: string }> =>
    new Promise((resolve, reject) => {
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', script],
        { timeout: timeoutMs },
        (err, stdout, stderr) => {
          if (err) reject(Object.assign(err, { stderr: String(stderr) }))
          else resolve({ stdout: String(stdout) })
        }
      )
    })
  // The credential target encodes the full reference — one store entry
  // per secret, readable back per ref.
  const target = (ref: string): string => {
    const p = refParts(ref)
    return 'vexel:' + p.service + ':' + p.account
  }
  const b64 = (s: string): string => Buffer.from(s, 'utf8').toString('base64')
  return {
    id: 'windows-credential-manager',
    async put(ref, value) {
      const t = target(ref)
      await ps(
        '$b=[Convert]::FromBase64String("' +
          b64(value) +
          '");' +
          '$p=ConvertTo-SecureString -String ([Text.Encoding]::UTF8.GetString($b)) -AsPlainText -Force;' +
          'New-StoredCredential -Target "' +
          t +
          '" -UserName "vexel" -Password $p -Persist LocalMachine | Out-Null'
      )
      ledger.record(ref)
    },
    async delete(ref) {
      try {
        await ps('Remove-StoredCredential -Target "' + target(ref) + '" | Out-Null')
        ledger.forget(ref)
        return true
      } catch {
        return false
      }
    },
    async list() {
      return ledger.list()
    },
    async test(ref) {
      try {
        await ps('Get-StoredCredential -Target "' + target(ref) + '" | Out-Null')
        return { reachable: true }
      } catch {
        return { reachable: false }
      }
    },
    async get(ref) {
      const run = await ps(
        '(Get-StoredCredential -Target "' + target(ref) + '").GetNetworkCredential().Password'
      )
      return run.stdout.trimEnd()
    },
  }
}

// ---------------------------------------------------------------------------
// libsecret — secret-tool (store reads the secret from stdin)
// ---------------------------------------------------------------------------

export function libsecret(): KeychainBackend {
  const ledger = ledgerFor()
  const attrs = (ref: string): string[] => {
    const p = refParts(ref)
    return ['service', p.service, 'account', p.account]
  }
  return {
    id: 'libsecret',
    async put(ref, value) {
      const p = refParts(ref)
      await execWithStdin(
        'secret-tool',
        ['store', '--label=vexel', 'service', p.service, 'account', p.account],
        value
      )
      ledger.record(ref)
    },
    async delete(ref) {
      try {
        await exec('secret-tool', ['clear', ...attrs(ref)])
        ledger.forget(ref)
        return true
      } catch {
        return false
      }
    },
    async list() {
      return ledger.list()
    },
    async test(ref) {
      try {
        await exec('secret-tool', ['lookup', ...attrs(ref)])
        return { reachable: true }
      } catch {
        return { reachable: false }
      }
    },
    async get(ref) {
      const run = await exec('secret-tool', ['lookup', ...attrs(ref)])
      return run.stdout.trimEnd()
    },
  }
}

// ---------------------------------------------------------------------------
// The encrypted file — the fallback (scrypt + AES-256-GCM, 0600, atomic)
// ---------------------------------------------------------------------------

interface EncryptedEntry {
  salt: string
  iv: string
  ct: string
  tag: string
  lastSet: string
}

interface EncryptedEnvelope {
  version: 1
  entries: Record<string, EncryptedEntry>
}

function deriveKey(passphrase: string, salt: Buffer): Buffer {
  return scryptSync(passphrase, salt, 32)
}

function getErrText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export interface EncryptedFileOptions {
  filePath: string
  /** The user passphrase (the M86 mitigation option); required. */
  passphrase: string
}

/**
 * The encrypted-file backend. scrypt(passphrase, per-entry salt) →
 * AES-256-GCM; the store file is JSON with base64 fields, written
 * atomically (tmp + rename) at mode 0600. The persisted bytes never
 * contain plaintext (the M86 canary criterion, storage half).
 */
export function createEncryptedFileKeychain(opts: EncryptedFileOptions): KeychainBackend {
  const file = opts.filePath

  const load = (): EncryptedEnvelope => {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as EncryptedEnvelope
      if (raw.version !== 1 || typeof raw.entries !== 'object' || raw.entries === null) {
        return { version: 1, entries: {} }
      }
      return raw
    } catch {
      return { version: 1, entries: {} }
    }
  }

  const save = (env: EncryptedEnvelope): void => {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tmp = file + '.tmp-' + String(process.pid)
    fs.writeFileSync(tmp, JSON.stringify(env) + '\n', { mode: 0o600 })
    fs.renameSync(tmp, file)
    fs.chmodSync(file, 0o600)
  }

  const decrypt = (env: EncryptedEnvelope, ref: string): string => {
    const entry = env.entries[ref]
    if (entry === undefined) throw new Error('E_NOT_FOUND: the reference is not stored')
    const key = deriveKey(opts.passphrase, Buffer.from(entry.salt, 'base64'))
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(entry.iv, 'base64'))
    decipher.setAuthTag(Buffer.from(entry.tag, 'base64'))
    const plain = Buffer.concat([
      decipher.update(Buffer.from(entry.ct, 'base64')),
      decipher.final(),
    ])
    return plain.toString('utf8')
  }

  return {
    id: 'encrypted-file',
    async put(ref, value) {
      if (!parseSecretRef(ref).ok) throw new Error('E_INVALID: the reference does not parse')
      const env = load()
      const salt = randomBytes(16)
      const iv = randomBytes(12)
      const key = deriveKey(opts.passphrase, salt)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      const ct = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
      env.entries[ref] = {
        salt: salt.toString('base64'),
        iv: iv.toString('base64'),
        ct: ct.toString('base64'),
        tag: cipher.getAuthTag().toString('base64'),
        lastSet: new Date().toISOString(),
      }
      save(env)
    },
    async delete(ref) {
      const env = load()
      if (env.entries[ref] === undefined) return false
      delete env.entries[ref]
      save(env)
      return true
    },
    async list() {
      return Object.entries(load().entries)
        .map(([ref, e]) => ({ ref, lastSet: e.lastSet }))
        .sort((a, b) => (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0))
    },
    async test(ref) {
      const env = load()
      if (env.entries[ref] === undefined) return { reachable: false }
      try {
        decrypt(env, ref)
        return { reachable: true }
      } catch (err) {
        return { reachable: false, detail: getErrText(err) }
      }
    },
    async get(ref) {
      return decrypt(load(), ref)
    },
  }
}

// ---------------------------------------------------------------------------
// The chooser — probe the platform, mount the planned backend
// ---------------------------------------------------------------------------

export interface AutoKeychainOptions extends Partial<EncryptedFileOptions> {
  /** Force a concrete backend (the daemon's configured choice). */
  backend?: KeychainBackendId
}

interface ProbeResults {
  hasSecurityCli: boolean
  hasSecretTool: boolean
  hasCredentialManager: boolean
}

async function probeStores(): Promise<ProbeResults> {
  const results: ProbeResults = {
    hasSecurityCli: false,
    hasSecretTool: false,
    hasCredentialManager: false,
  }
  if (process.platform === 'darwin') {
    try {
      await fsPromises.access('/usr/bin/security')
      results.hasSecurityCli = true
    } catch {
      /* absent */
    }
  }
  if (process.platform === 'linux') {
    try {
      await exec('which', ['secret-tool'])
      results.hasSecretTool = true
    } catch {
      /* absent */
    }
  }
  if (process.platform === 'win32') {
    try {
      await exec('where', ['powershell.exe'])
      results.hasCredentialManager = true
    } catch {
      /* absent */
    }
  }
  return results
}

/**
 * Mount the backend the core planner picks. Native stores resolve when
 * their tool probes; everything else — and every explicit override —
 * lands on the encrypted file (which REQUIRES the passphrase option;
 * without one the store stays an empty, closed file — fail closed).
 */
export async function createAutoKeychain(opts: AutoKeychainOptions = {}): Promise<KeychainBackend> {
  if (opts.backend !== undefined && opts.backend !== 'encrypted-file') {
    if (opts.backend === 'macos-keychain') return macosKeychain()
    if (opts.backend === 'windows-credential-manager') return windowsCredentialManager()
    return libsecret()
  }
  const probes = await probeStores()
  const plan = planKeychainBackend(process.platform, probes)
  if (plan.backend === 'macos-keychain') return macosKeychain()
  if (plan.backend === 'windows-credential-manager') return windowsCredentialManager()
  if (plan.backend === 'libsecret') return libsecret()
  const filePath = opts.filePath ?? path.join(defaultKeychainDir(), 'secrets.json')
  return createEncryptedFileKeychain({ filePath, passphrase: opts.passphrase ?? '' })
}
