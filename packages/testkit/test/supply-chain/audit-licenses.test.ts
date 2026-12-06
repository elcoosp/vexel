/**
 * M22 (milestones/M22.md) — the audit and license gates.
 *
 * Acceptance criterion pinned (quoted from the milestone):
 * - "CI fails on unpinned action or high-severity advisory."
 * - Scope: "`pnpm audit --prod` + OSV scanner gate; license allowlist check
 *   (SPDX)."
 *
 * Both gates are pure verdict functions over the tool outputs (`pnpm audit
 * --prod --json`, `pnpm licenses list --prod --json`) so CI runs the real
 * tools while the tests pin the exact verdict semantics — including failing
 * closed on malformed input.
 */
import { describe, expect, it } from 'vitest'
import { auditVerdict, parsePnpmAuditJson } from '../../src/supply-chain/audit.ts'
import {
  DEFAULT_LICENSE_ALLOWLIST,
  licenseVerdict,
  type LicenseEntry,
} from '../../src/supply-chain/licenses.ts'

const AUDIT_REPORT = JSON.stringify({
  advisories: {
    '1001': {
      id: 1001,
      module_name: 'lodash',
      severity: 'low',
      title: 'Prototype pollution (low)',
      url: 'https://github.com/advisories/GHSA-x',
      vulnerable_versions: '<4.17.21',
      patched_versions: '>=4.17.21',
    },
    '1002': {
      id: 1002,
      module_name: 'tar-fs',
      severity: 'high',
      title: 'Path traversal (high)',
      url: 'https://github.com/advisories/GHSA-y',
      vulnerable_versions: '<3.1.1',
      patched_versions: '>=3.1.1',
    },
  },
})

describe('M22 — parsePnpmAuditJson + auditVerdict', () => {
  it('fails the gate on high severity advisories (AC)', () => {
    const advisories = parsePnpmAuditJson(AUDIT_REPORT)
    const verdict = auditVerdict(advisories, { failOn: ['high', 'critical'] })
    expect(verdict.ok).toBe(false)
    expect(verdict.failing.map((a) => a.module)).toEqual(['tar-fs'])
    expect(verdict.failing[0]).toMatchObject({ severity: 'high', title: 'Path traversal (high)' })
  })

  it('low/moderate advisories alone keep the gate green', () => {
    const advisories = parsePnpmAuditJson(AUDIT_REPORT).filter((a) => a.severity === 'low')
    expect(auditVerdict(advisories, { failOn: ['high', 'critical'] }).ok).toBe(true)
  })

  it('an empty report is green', () => {
    const advisories = parsePnpmAuditJson(JSON.stringify({ advisories: {} }))
    expect(auditVerdict(advisories, { failOn: ['high', 'critical'] })).toMatchObject({
      ok: true,
      failing: [],
    })
  })

  it('fails closed on malformed audit output', () => {
    expect(() => parsePnpmAuditJson('gateway timeout <html>')).toThrow(/malformed|parse/i)
  })
})

describe('M22 — licenseVerdict (SPDX allowlist)', () => {
  const entry = (name: string, license: string | null): LicenseEntry => ({
    name,
    version: '1.0.0',
    license,
  })

  it('green when every package license is on the allowlist', () => {
    const verdict = licenseVerdict(
      [entry('a', 'MIT'), entry('b', 'Apache-2.0'), entry('c', 'ISC')],
      DEFAULT_LICENSE_ALLOWLIST
    )
    expect(verdict.ok).toBe(true)
    expect(verdict.offenders).toEqual([])
  })

  it('flags non-allowlisted licenses with the SPDX id', () => {
    const verdict = licenseVerdict([entry('agpl-thing', 'AGPL-3.0')], DEFAULT_LICENSE_ALLOWLIST)
    expect(verdict.ok).toBe(false)
    expect(verdict.offenders[0]).toMatchObject({ name: 'agpl-thing', license: 'AGPL-3.0' })
  })

  it('fails closed on unknown licenses (null / empty / "UNLICENSED")', () => {
    const verdict = licenseVerdict(
      [entry('mystery', null), entry('private', 'UNLICENSED'), entry('blank', '')],
      DEFAULT_LICENSE_ALLOWLIST
    )
    expect(verdict.ok).toBe(false)
    expect(verdict.offenders.map((o) => o.reason)).toEqual([
      'license unknown',
      'license unknown',
      'license unknown',
    ])
  })

  it('custom allowlists extend the default rather than replacing it', () => {
    const verdict = licenseVerdict(
      [entry('a', 'MIT'), entry('b', 'Zlib')],
      DEFAULT_LICENSE_ALLOWLIST,
      {
        extra: ['Zlib'],
      }
    )
    expect(verdict.ok).toBe(true)
  })
})
