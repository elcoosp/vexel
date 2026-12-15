/**
 * M149 — enterprise managed policy (companion half).
 *
 * milestones/M149.md acceptance pinned here (quoted verbatim):
 *   - "Managed values override user settings and are shown as locked." —
 *     the EXTENSION half rides the M4 overlay (settings-store.test.ts
 *     pins the merge); here the companion half honors the SAME policy
 *     file: a valid doc engages the M74 managed lock at apply time, and
 *     every grant afterwards answers E_LOCKED.
 *   - "Templates validated in CI." → packages/core/test/managed-policy.test.ts.
 *
 * Fail-closed discipline pinned here: a missing file honors nothing; a
 * malformed file answers the honest error and NEVER locks (a broken
 * admin file must not become an accidental denial-of-service).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createPolicyStore } from '../src/policy.ts'
import {
  MANAGED_POLICY_FILE,
  applyManagedPolicyFile,
  managedPolicyFilePath,
  readManagedPolicyFile,
} from '../src/services/managed-policy.ts'

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn()
})

function stateDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m149-state-'))
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

const VALID_POLICY = {
  schema: 'vexel.managed-policy/v1',
  values: {
    'features.export': false,
    'secrets.scanMode': 'block',
    'voice.cloudAllowed': false,
  },
}

describe('M149 — the companion honors the managed policy file', () => {
  it('a valid file engages the M74 managed lock at apply time', () => {
    const dir = stateDir()
    const store = createPolicyStore(null)
    expect(store.managedLock()).toBe(false)

    fs.writeFileSync(managedPolicyFilePath(dir), JSON.stringify(VALID_POLICY), { mode: 0o600 })
    const applied = applyManagedPolicyFile(store, dir)
    expect(applied.applied).toBe(true)
    expect(applied.locks).toHaveLength(3)
    expect(store.managedLock()).toBe(true)

    // The lock refuses new capability grants (the M74 E_LOCKED contract).
    expect(() =>
      store.grant({
        cap: 'fs.write',
        wsId: 'ws-1',
        scope: { kind: 'workspace' },
        duration: 'always',
      })
    ).toThrow(/E_LOCKED/)
  })

  it('a missing file honors nothing (normal, unlocked operation)', () => {
    const dir = stateDir()
    const store = createPolicyStore(null)
    const applied = applyManagedPolicyFile(store, dir)
    expect(applied).toEqual({ applied: false })
    expect(store.managedLock()).toBe(false)
  })

  it('a malformed file answers the honest error and stays UNLOCKED', () => {
    const dir = stateDir()
    fs.writeFileSync(managedPolicyFilePath(dir), '{"schema": "bogus"', { mode: 0o600 })
    const store = createPolicyStore(null)
    const applied = applyManagedPolicyFile(store, dir)
    expect(applied.applied).toBe(false)
    expect(applied.error).toContain('not valid JSON')
    expect(store.managedLock()).toBe(false)

    // A schema-valid but unknown-path doc refuses the same way.
    fs.writeFileSync(
      managedPolicyFilePath(dir),
      JSON.stringify({ schema: 'vexel.managed-policy/v1', values: { 'audio.rate': 2 } }),
      { mode: 0o600 }
    )
    const refused = applyManagedPolicyFile(store, dir)
    expect(refused.applied).toBe(false)
    expect(refused.error).toContain('audio.rate')
    expect(store.managedLock()).toBe(false)
  })

  it('the file rides the documented state-dir name', () => {
    expect(MANAGED_POLICY_FILE).toBe('vexel-managed-policy.json')
    expect(managedPolicyFilePath('/state').endsWith('/state/vexel-managed-policy.json')).toBe(true)
    expect(readManagedPolicyFile('/no/such/dir').present).toBe(false)
  })

  it('the compliance archive export wraps the audit chain', async () => {
    const { exportAuditArchive } = await import('@vexel/core')
    void exportAuditArchive
    const { exportCompanionAuditArchive } = await import('../src/services/managed-policy.ts')
    const entries = [
      {
        actor: 'companion' as const,
        capability: 'fs.write',
        action: 'fs.write',
        target: '/tmp/a',
        outcome: 'ok' as const,
        seq: 0,
        ts: '2026-12-15T00:00:00.000Z',
        prev: '0'.repeat(64),
        hash: 'h0',
      },
      {
        actor: 'companion' as const,
        capability: 'fs.write',
        action: 'fs.writeConfirm',
        target: '/tmp/a',
        outcome: 'ok' as const,
        seq: 1,
        ts: '2026-12-15T00:00:01.000Z',
        prev: 'h0',
        hash: 'h1',
      },
    ]
    const archive = exportCompanionAuditArchive(entries, { exportedAt: 1_700_000_000_000 })
    expect(archive.schema).toBe('vexel.audit-archive/v1')
    expect(archive.scope).toBe('companion')
    expect(archive.chainHead).toBe('h1')
    expect(archive.entryCount).toBe(2)
  })
})
