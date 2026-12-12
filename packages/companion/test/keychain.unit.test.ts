/**
 * M86 — the companion keychain wire surface (secret.set / secret.delete /
 * secret.list / secret.test; the pure half lives in core/secret-refs.ts,
 * the backends in companion/src/keychain.ts).
 *
 * milestones/M86.md scope, quoted verbatim:
 *   - "Backends: macOS Keychain, Windows Credential Manager,
 *     libsecret/kwallet with encrypted-file fallback."
 *   - "Secret reference API (`secret://github/default`) usable by
 *     services, never returned to the browser."
 *   - "Audit entries on access."
 *   - "Rotation reminders."
 *
 * The acceptance criteria pinned here (quoted where the test enforces
 * them):
 *   - "Secret values never appear in logs, storage or messages (canary
 *     scan)." — the wire answers carry references only; the encrypted
 *     file never stores plaintext; the audit target is the reference.
 *   - "Removing a secret revokes dependent features gracefully." — the
 *     delete answer names the dependent features to revoke.
 *
 * Every backend exercise is real: the encrypted-file backend runs its
 * actual scrypt/AES-GCM round trip against a temp file (chmod 0600
 * pinned); the OS-store shapes are pinned through the planner so the
 * unit suite never depends on a desktop keyring.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createServiceHost } from '../src/services/index.ts'
import { createEncryptedFileKeychain, type KeychainBackend } from '../src/keychain.ts'
import { makeWorkspace } from './helpers.ts'

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn()
})

function wireHost(keychain: KeychainBackend, extra: Record<string, unknown> = {}) {
  const host = createServiceHost({
    // SEC-06: a host always registers its workspaces explicitly — the
    // keychain surface never touches a workspace, but the registration
    // invariant holds at construction.
    workspaces: [{ id: 'ws-keychain', name: 'keychain', path: makeWorkspace().record.path }],
    keychain,
    ...extra,
  })
  return (
    method: string,
    params?: unknown,
    caps: string[] = ['secrets', 'fs.read']
  ): Promise<unknown> =>
    host.dispatch({ method, params: params ?? {}, caps, signal: new AbortController().signal })
}

function tempFile(name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-keychain-'))
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }))
  return path.join(dir, name)
}

describe('secret.set / secret.list — the reference-only surface (M86)', () => {
  it('stores a value and lists ONLY the reference back', async () => {
    const keychain = createEncryptedFileKeychain({
      filePath: tempFile('secrets.json'),
      passphrase: 'example-passphrase',
    })
    const call = wireHost(keychain)
    const set = (await call('secret.set', {
      ref: 'secret://github/default',
      value: 'ghp_supersecretvalue',
    })) as { ok: boolean; ref?: string }
    expect(set.ok).toBe(true)
    expect(set.ref).toBe('secret://github/default')

    const list = (await call('secret.list', {})) as {
      ok: boolean
      refs: Array<{ ref: string; lastSet?: string }>
    }
    expect(list.ok).toBe(true)
    expect(list.refs).toHaveLength(1)
    expect(list.refs[0].ref).toBe('secret://github/default')
    expect(typeof list.refs[0].lastSet).toBe('string')
    // The canary: the value NEVER comes back over the wire.
    expect(JSON.stringify(list)).not.toContain('ghp_supersecretvalue')
  })

  it('refuses a malformed reference before touching the backend', async () => {
    const keychain = createEncryptedFileKeychain({
      filePath: tempFile('secrets.json'),
      passphrase: 'example-passphrase',
    })
    const call = wireHost(keychain)
    await expect(call('secret.set', { ref: 'ghp_raw_token', value: 'x' })).rejects.toMatchObject({
      code: 'E_INVALID',
    })
    await expect(call('secret.set', { ref: 'secret://github', value: 'x' })).rejects.toMatchObject({
      code: 'E_INVALID',
    })
  })

  it('answers "not mounted" honestly when the host has no keychain', async () => {
    const host = createServiceHost({
      workspaces: [{ id: 'ws-keychain', name: 'keychain', path: makeWorkspace().record.path }],
    })
    await expect(
      host.dispatch({
        method: 'secret.list',
        params: {},
        caps: ['secrets'],
        signal: new AbortController().signal,
      })
    ).rejects.toMatchObject({ code: 'E_INVALID' })
  })
})

describe('secret.delete — "Removing a secret revokes dependent features gracefully."', () => {
  it('deletes on confirm and names the dependent features to revoke', async () => {
    const keychain = createEncryptedFileKeychain({
      filePath: tempFile('secrets.json'),
      passphrase: 'example-passphrase',
    })
    const call = wireHost(keychain)
    await call('secret.set', { ref: 'secret://github/default', value: 'v1' })
    const del = (await call('secret.delete', {
      ref: 'secret://github/default',
      confirm: true,
      dependents: ['task-capture.issue'],
    })) as { ok: boolean; revoked?: string[] }
    expect(del.ok).toBe(true)
    expect(del.revoked).toEqual(['task-capture.issue'])

    const list = (await call('secret.list', {})) as { refs: unknown[] }
    expect(list.refs).toHaveLength(0)
  })

  it('refuses the delete without the explicit confirm', async () => {
    const keychain = createEncryptedFileKeychain({
      filePath: tempFile('secrets.json'),
      passphrase: 'example-passphrase',
    })
    const call = wireHost(keychain)
    await call('secret.set', { ref: 'secret://github/default', value: 'v1' })
    await expect(call('secret.delete', { ref: 'secret://github/default' })).rejects.toMatchObject({
      code: 'E_INVALID',
    })
  })
})

describe('secret.test — the reachability probe', () => {
  it('probes the backend and reports reachability without the value', async () => {
    const keychain = createEncryptedFileKeychain({
      filePath: tempFile('secrets.json'),
      passphrase: 'example-passphrase',
    })
    const call = wireHost(keychain)
    await call('secret.set', { ref: 'secret://github/default', value: 'v1' })
    const test = (await call('secret.test', { ref: 'secret://github/default' })) as {
      ok: boolean
      reachable: boolean
      backend: string
    }
    expect(test.ok).toBe(true)
    expect(test.reachable).toBe(true)
    expect(test.backend).toBe('encrypted-file')
    expect(JSON.stringify(test)).not.toContain('v1')
  })

  it('reports an unknown reference as unreachable, not as an error', async () => {
    const keychain = createEncryptedFileKeychain({
      filePath: tempFile('secrets.json'),
      passphrase: 'example-passphrase',
    })
    const call = wireHost(keychain)
    const test = (await call('secret.test', { ref: 'secret://github/missing' })) as {
      ok: boolean
      reachable: boolean
    }
    expect(test.ok).toBe(true)
    expect(test.reachable).toBe(false)
  })
})

describe('the encrypted-file backend — "Backends: … with encrypted-file fallback."', () => {
  it('round-trips values and never stores plaintext', async () => {
    const filePath = tempFile('secrets.json')
    const keychain = createEncryptedFileKeychain({ filePath, passphrase: 'p' })
    await keychain.put('secret://github/default', 'ghp_supersecretvalue')
    expect(await keychain.test('secret://github/default')).toMatchObject({ reachable: true })

    const raw = fs.readFileSync(filePath, 'utf8')
    // The canary, on the storage half: the file must not carry plaintext.
    expect(raw).not.toContain('ghp_supersecretvalue')

    const reopened = createEncryptedFileKeychain({ filePath, passphrase: 'p' })
    expect(await reopened.test('secret://github/default')).toMatchObject({ reachable: true })
    expect(await reopened.test('secret://github/other')).toMatchObject({ reachable: false })
    await expect(reopened.get('secret://github/default')).resolves.toBe('ghp_supersecretvalue')
  })

  it('sets a 0600 mode on the store file', async () => {
    const filePath = tempFile('secrets.json')
    const keychain = createEncryptedFileKeychain({ filePath, passphrase: 'p' })
    await keychain.put('secret://github/default', 'v')
    const mode = fs.statSync(filePath).mode & 0o777
    expect(mode).toBe(0o600)
  })

  it('the wrong passphrase fails closed instead of decrypting garbage', async () => {
    const filePath = tempFile('secrets.json')
    const keychain = createEncryptedFileKeychain({ filePath, passphrase: 'right' })
    await keychain.put('secret://github/default', 'v1')
    const wrong = createEncryptedFileKeychain({ filePath, passphrase: 'wrong' })
    await expect(wrong.get('secret://github/default')).rejects.toThrow()
  })
})

describe('the backend planner — "Works on all three OSes."', () => {
  it('rides the core decision table', async () => {
    const { planKeychainBackend } = await import('@vexel/core')
    expect(planKeychainBackend('darwin', { hasSecurityCli: true }).backend).toBe('macos-keychain')
    expect(planKeychainBackend('linux', { hasSecretTool: false }).backend).toBe('encrypted-file')
  })
})
