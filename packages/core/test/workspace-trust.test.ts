/**
 * M70 (milestones/M70.md) — the workspace trust ledger (pure half).
 *
 * "Workspace registry with trust prompts (like editor workspace trust)"
 * with the acceptance criterion "Untrusted workspaces cannot run commands
 * or write until trusted" — this module is the fail-closed decision table
 * the companion trust gate rides: the persisted ledger envelope, its
 * parse/serialize round trip and the per-action allow rules (reads stay
 * allowed; writes and commands wait for an explicit trust decision).
 */
import { describe, expect, it } from 'vitest'
import {
  WORKSPACE_TRUST_VERSION,
  parseTrustLedger,
  serializeTrustLedger,
  trustAllows,
  type WorkspaceTrustState,
} from '../src/workspace-trust.ts'

describe('M70 trust ledger envelope — fail-closed parse', () => {
  it('round-trips a ledger through serialize → parse', () => {
    const ledger = { 'w-alpha': 'trusted', 'w-beta': 'untrusted' } as Record<
      string,
      WorkspaceTrustState
    >
    const parsed = parseTrustLedger(serializeTrustLedger(ledger))
    expect(parsed['w-alpha']).toBe('trusted')
    expect(parsed['w-beta']).toBe('untrusted')
  })

  it('rejects an unsupported envelope version', () => {
    expect(() =>
      parseTrustLedger(JSON.stringify({ version: WORKSPACE_TRUST_VERSION + 1, trusts: [] }))
    ).toThrow(/version/)
  })

  it('rejects a non-object envelope, a missing trusts array and malformed records', () => {
    expect(() => parseTrustLedger('[]')).toThrow(/object/)
    expect(() => parseTrustLedger(JSON.stringify({ version: 1 }))).toThrow(/trusts/)
    expect(() =>
      parseTrustLedger(JSON.stringify({ version: 1, trusts: [{ id: 'w-a', state: 'trusted?' }] }))
    ).toThrow(/state/)
    expect(() =>
      parseTrustLedger(JSON.stringify({ version: 1, trusts: [{ id: 'nope', state: 'trusted' }] }))
    ).toThrow(/w-/)
  })

  it('rejects duplicate trust entries for one workspace', () => {
    const src = JSON.stringify({
      version: 1,
      trusts: [
        { id: 'w-a', state: 'trusted' },
        { id: 'w-a', state: 'untrusted' },
      ],
    })
    expect(() => parseTrustLedger(src)).toThrow(/duplicate/)
  })

  it('a corrupted ledger parse throws — the store must answer default-deny, never default-allow', () => {
    expect(() => parseTrustLedger('{not json')).toThrow(/trust.json/)
  })
})

describe('M70 acceptance: "Untrusted workspaces cannot run commands or write until trusted"', () => {
  it('denies write and exec for an unknown workspace (default-deny)', () => {
    expect(trustAllows(undefined, 'write')).toBe(false)
    expect(trustAllows(undefined, 'exec')).toBe(false)
  })

  it('denies write and exec while the ledger says untrusted', () => {
    expect(trustAllows('untrusted', 'write')).toBe(false)
    expect(trustAllows('untrusted', 'exec')).toBe(false)
  })

  it('allows write and exec once the workspace is trusted', () => {
    expect(trustAllows('trusted', 'write')).toBe(true)
    expect(trustAllows('trusted', 'exec')).toBe(true)
  })

  it('reads are never gated by trust (the registry stays visible)', () => {
    expect(trustAllows(undefined, 'read')).toBe(true)
    expect(trustAllows('untrusted', 'read')).toBe(true)
    expect(trustAllows('trusted', 'read')).toBe(true)
  })
})
