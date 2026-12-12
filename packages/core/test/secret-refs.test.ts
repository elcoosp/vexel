/**
 * M86 — OS keychain integration for secrets (core half: the `secret://`
 * reference API, the backend-selection table, the no-value canary, the
 * rotation reminders and the removal-revocation plan).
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
 *     scan)." — assertNoSecretValue flags every payload that carries a
 *     raw value; the reference format carries NO value field at all.
 *   - "Removing a secret revokes dependent features gracefully." — the
 *     removal plan names the dependent features to disable instead of
 *     leaving them pointing at a missing secret.
 *   - "Works on all three OSes." — the backend table resolves a concrete
 *     backend for darwin/win32/linux and falls back to the encrypted
 *     file when no OS store is reachable.
 */
import { describe, expect, it } from 'vitest'
import {
  assertNoSecretValue,
  formatSecretRef,
  maskSecret,
  parseSecretRef,
  planKeychainBackend,
  planRotationReminder,
  planSecretRemoval,
} from '../src/secret-refs.ts'

describe('parseSecretRef — "Secret reference API (`secret://github/default`)"', () => {
  it('parses the documented service/account shape', () => {
    const parsed = parseSecretRef('secret://github/default')
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.ref.service).toBe('github')
      expect(parsed.ref.account).toBe('default')
    }
  })

  it('round-trips through formatSecretRef', () => {
    const ref = formatSecretRef('gh-cli', 'elcoosp')
    expect(ref).toBe('secret://gh-cli/elcoosp')
    const parsed = parseSecretRef(ref)
    expect(parsed.ok).toBe(true)
  })

  it('refuses values that embed a raw secret (the ref never carries one)', () => {
    expect(parseSecretRef('ghp_abc123').ok).toBe(false)
    expect(parseSecretRef('secret://github').ok).toBe(false)
    expect(parseSecretRef('secret://github/a/b').ok).toBe(false)
    expect(parseSecretRef('secret:///default').ok).toBe(false)
    expect(parseSecretRef('secret://github/def ault').ok).toBe(false)
    expect(parseSecretRef('https://github/default').ok).toBe(false)
  })

  it('bounds the segments and the charset', () => {
    expect(parseSecretRef('secret://' + 'a'.repeat(65) + '/default').ok).toBe(false)
    expect(parseSecretRef('secret://github/../etc').ok).toBe(false)
    expect(parseSecretRef('secret://gh-CLI_1/v2.beta').ok).toBe(true)
  })
})

describe('planKeychainBackend — "Works on all three OSes."', () => {
  it('resolves the native store per platform', () => {
    expect(planKeychainBackend('darwin', { hasSecurityCli: true }).backend).toBe('macos-keychain')
    expect(planKeychainBackend('win32', { hasCredentialManager: true }).backend).toBe(
      'windows-credential-manager'
    )
    expect(planKeychainBackend('linux', { hasSecretTool: true }).backend).toBe('libsecret')
  })

  it('falls back to the encrypted file when the OS store is unreachable', () => {
    expect(planKeychainBackend('linux', { hasSecretTool: false }).backend).toBe('encrypted-file')
    expect(planKeychainBackend('darwin', { hasSecurityCli: false }).backend).toBe('encrypted-file')
    expect(planKeychainBackend('freebsd', {}).backend).toBe('encrypted-file')
  })

  it('explains the fallback honestly', () => {
    const plan = planKeychainBackend('linux', { hasSecretTool: false })
    expect(plan.backend).toBe('encrypted-file')
    expect(plan.reason).toContain('secret service')
  })
})

describe('assertNoSecretValue — "Secret values never appear in logs, storage or messages (canary scan)."', () => {
  it('passes payloads without the values', () => {
    const scan = assertNoSecretValue('{"ref":"secret://github/default"}', ['ghp_abc123'])
    expect(scan.ok).toBe(true)
  })

  it('flags any payload carrying a raw value', () => {
    const scan = assertNoSecretValue('{"token":"ghp_abc123"}', ['ghp_abc123'])
    expect(scan.ok).toBe(false)
    expect(scan.reason).toContain('secret value')
  })

  it('refuses to run with an empty probe set (fail closed)', () => {
    expect(assertNoSecretValue('anything', []).ok).toBe(false)
    expect(assertNoSecretValue('anything', ['']).ok).toBe(false)
  })
})

describe('planRotationReminder — "Rotation reminders."', () => {
  const NOW = '2028-07-01T00:00:00.000Z'

  it('stays quiet for a fresh secret', () => {
    const plan = planRotationReminder({ lastRotatedAt: '2028-06-20T00:00:00.000Z', now: NOW })
    expect(plan.action).toBe('ok')
    expect(plan.daysSince).toBe(11)
  })

  it('reminds inside the warning window and flags overdue past the policy', () => {
    const remind = planRotationReminder({ lastRotatedAt: '2028-04-12T00:00:00.000Z', now: NOW })
    expect(remind.action).toBe('remind')
    const overdue = planRotationReminder({ lastRotatedAt: '2027-01-01T00:00:00.000Z', now: NOW })
    expect(overdue.action).toBe('overdue')
  })

  it('treats an unknown rotation age as a reminder, never as healthy', () => {
    const plan = planRotationReminder({ now: NOW })
    expect(plan.action).toBe('remind')
    expect(plan.reason).toContain('unknown')
  })
})

describe('planSecretRemoval — "Removing a secret revokes dependent features gracefully."', () => {
  it('names the dependent features to revoke', () => {
    const plan = planSecretRemoval('secret://github/default', [
      'task-capture.issue',
      'git-workflow.pr',
    ])
    expect(plan.ok).toBe(true)
    expect(plan.revoke).toEqual(['task-capture.issue', 'git-workflow.pr'])
    expect(plan.notes?.[0]).toContain('task-capture.issue')
  })

  it('refuses when the caller cannot name what depends on it (fail closed)', () => {
    expect(planSecretRemoval('secret://github/default', []).ok).toBe(false)
  })
})

describe('maskSecret — the masked-input discipline', () => {
  it('never echoes the value', () => {
    expect(maskSecret()).toBe('••••••••')
    expect(maskSecret()).not.toContain('ghp')
  })
})
