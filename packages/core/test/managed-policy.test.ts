/**
 * M149 — enterprise managed policy (pure half).
 *
 * milestones/M149.md scope, quoted verbatim:
 *   - "Managed schema covering all policy-relevant settings."
 *   - "ADMX/ADML, macOS plist, Linux JSON templates and docs."
 *   - "Locked-setting UI states with explanation."
 *   - "Audit log export for compliance."
 *   - "Companion honors the same policy file."
 *
 * Plan acceptance criteria pinned here (quoted verbatim):
 *   - "Managed values override user settings and are shown as locked." —
 *     the parsed policy pins ONLY paths from the curated
 *     MANAGED_POLICY_FIELDS vocabulary (only settings with
 *     security/compliance value — the milestone's own risk mitigation),
 *     type/enum-checked fail-closed; describeManagedLocks carries the
 *     exact {path, value, explanation} rows the locked UI renders.
 *   - "Policy changes apply live." — the decision inputs are pure; the
 *     extension re-runs the M4 overlay on the managed store change
 *     (settings/store.ts watch). The core pins the doc schema the live
 *     re-read parses.
 *   - "Templates validated in CI." — validatePolicyTemplates structurally
 *     checks the generated ADMX/ADML/plist/JSON round-trip in the unit
 *     suite (the CI test projects), fail-closed on any drift.
 */
import { describe, expect, it } from 'vitest'
import {
  MANAGED_POLICY_FIELDS,
  describeManagedLocks,
  exportAuditArchive,
  parseManagedPolicyFile,
  renderPolicyTemplates,
  validatePolicyTemplates,
} from '../src/managed-policy.ts'
import type { AuditEntry } from '../src/audit-log.ts'

const VALID_DOC = {
  schema: 'vexel.managed-policy/v1',
  values: {
    'features.palette': false,
    'features.export': false,
    'secrets.scanMode': 'block',
    'voice.cloudAllowed': false,
    'privacy.threadCacheOptIn': false,
    'piiRestore.exportMode': 'keep-placeholders',
  },
}

// ---------------------------------------------------------------------------
// "Managed schema covering all policy-relevant settings." — the parse
// ---------------------------------------------------------------------------

describe('parseManagedPolicyFile — the fail-closed policy file', () => {
  it('parses a valid policy doc with typed, known paths only', () => {
    const verdict = parseManagedPolicyFile(VALID_DOC)
    expect(verdict.ok).toBe(true)
    if (!verdict.ok) return
    expect(verdict.policy.values).toEqual(VALID_DOC.values)
    expect(verdict.policy.pinnedPaths).toContain('secrets.scanMode')
    expect(verdict.policy.pinnedPaths).toHaveLength(6)
  })

  it('refuses unknown paths — only curated policy-relevant settings', () => {
    const verdict = parseManagedPolicyFile({
      schema: 'vexel.managed-policy/v1',
      values: { 'audio.rate': 2, 'general.theme': 'dark' },
    })
    expect(verdict.ok).toBe(false)
    if (verdict.ok) return
    expect(verdict.reason).toContain('audio.rate')
  })

  it('refuses wrong types and off-vocabulary enum values', () => {
    const badType = parseManagedPolicyFile({
      schema: 'vexel.managed-policy/v1',
      values: { 'features.palette': 'yes' },
    })
    expect(badType.ok).toBe(false)

    const badEnum = parseManagedPolicyFile({
      schema: 'vexel.managed-policy/v1',
      values: { 'secrets.scanMode': 'never' },
    })
    expect(badEnum.ok).toBe(false)
    if (!badEnum.ok) expect(badEnum.reason).toContain('secrets.scanMode')
  })

  it('refuses a wrong schema id and a missing values object', () => {
    expect(parseManagedPolicyFile({ schema: 'vexel.managed-policy/v9', values: {} }).ok).toBe(false)
    expect(parseManagedPolicyFile({ schema: 'vexel.managed-policy/v1' }).ok).toBe(false)
    expect(parseManagedPolicyFile('not an object' as unknown).ok).toBe(false)
  })

  it('the curated vocabulary covers the security-relevant surface', () => {
    // The risk mitigation: "only expose settings with security/compliance
    // value" — the vocabulary is curated, every row typed and documented.
    const paths = MANAGED_POLICY_FIELDS.map((f) => f.path)
    expect(paths).toContain('features.palette')
    expect(paths).toContain('secrets.scanMode')
    expect(paths).toContain('voice.cloudAllowed')
    expect(paths).toContain('piiRestore.exportMode')
    for (const field of MANAGED_POLICY_FIELDS) {
      expect(['boolean', 'string', 'number']).toContain(field.type)
      expect(field.description.length).toBeGreaterThan(0)
    }
  })
})

// ---------------------------------------------------------------------------
// "Locked-setting UI states with explanation."
// ---------------------------------------------------------------------------

describe('describeManagedLocks — the locked-UI rows', () => {
  it('carries path, locked value and explanation for every pin', () => {
    const verdict = parseManagedPolicyFile(VALID_DOC)
    if (!verdict.ok) throw new Error('fixture must parse')
    const locks = describeManagedLocks(verdict.policy)
    expect(locks).toHaveLength(6)
    const byPath = new Map(locks.map((l) => [l.path, l]))
    expect(byPath.get('features.palette')?.value).toBe(false)
    expect(byPath.get('features.palette')?.explanation).toContain('managed')
    expect(byPath.get('secrets.scanMode')?.value).toBe('block')
  })
})

// ---------------------------------------------------------------------------
// "ADMX/ADML, macOS plist, Linux JSON templates and docs." + "Templates
// validated in CI."
// ---------------------------------------------------------------------------

describe('renderPolicyTemplates + validatePolicyTemplates', () => {
  it('renders deterministic ADMX/ADML/plist/JSON for the same policy', () => {
    const verdict = parseManagedPolicyFile(VALID_DOC)
    if (!verdict.ok) throw new Error('fixture must parse')
    const a = renderPolicyTemplates(verdict.policy)
    const b = renderPolicyTemplates(verdict.policy)
    expect(a.admx).toBe(b.admx)
    expect(a.adml).toBe(b.adml)
    expect(a.plist).toBe(b.plist)
    expect(a.linuxJson).toBe(b.linuxJson)
    // The ADMX declares one policy element per pinned path.
    expect(a.admx).toContain('<policy class="both" name="features.palette"')
    expect(a.admx).toContain('<enabledValue>') // the enable/disable value pair
    // The plist carries the same values under the chrome policy root.
    expect(a.plist).toContain('<key>features.palette</key>')
    // The Linux JSON is the chromium policy JSON with the same values.
    const parsed = JSON.parse(a.linuxJson) as Record<string, unknown>
    expect(parsed['features.palette']).toBe(false)
    expect(parsed['secrets.scanMode']).toBe('block')
  })

  it('validates the generated templates structurally (CI gate)', () => {
    const verdict = parseManagedPolicyFile(VALID_DOC)
    if (!verdict.ok) throw new Error('fixture must parse')
    const templates = renderPolicyTemplates(verdict.policy)
    expect(validatePolicyTemplates(templates)).toEqual({ ok: true, violations: [] })
  })

  it('the validator fails drift: broken XML, unbalanced plist, mismatched JSON', () => {
    expect(
      validatePolicyTemplates({ admx: '<policyDefinitions>', adml: '', plist: '', linuxJson: '{}' })
        .ok
    ).toBe(false)
    expect(
      validatePolicyTemplates({
        admx: '<policyDefinitions><policy class="both" name="x"></policyDefinitions>',
        adml: '',
        plist: '<?xml version="1.0"?><!DOCTYPE plist><plist version="1.0"><dict></dict></plist>',
        linuxJson: '{}',
      }).ok
    ).toBe(false)
    expect(
      validatePolicyTemplates({
        admx: '<policyDefinitions><policy class="both" name="features.palette"><enableList/></policy></policyDefinitions>',
        adml: '',
        plist: '<?xml version="1.0"?><!DOCTYPE plist><plist version="1.0"><dict></dict></plist>',
        linuxJson: '{"other":1}',
      }).ok
    ).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// "Audit log export for compliance."
// ---------------------------------------------------------------------------

describe('exportAuditArchive — the compliance archive', () => {
  const entry = (n: number, prev: string): AuditEntry =>
    ({
      actor: 'extension',
      capability: 'index',
      action: 'fs.read',
      target: 'attachment:' + String(n),
      outcome: 'ok',
      seq: n,
      ts: new Date(1_700_000_000_000 + n * 1_000).toISOString(),
      prev,
      hash: 'hash-' + String(n),
    }) as AuditEntry

  it('wraps the JSONL chain with metadata and the chain head', () => {
    const entries = [entry(0, '0'.repeat(64)), entry(1, 'hash-0')]
    const archive = exportAuditArchive(entries, {
      scope: 'companion',
      exportedAt: 1_700_100_000_000,
    })
    expect(archive.schema).toBe('vexel.audit-archive/v1')
    expect(archive.entryCount).toBe(2)
    expect(archive.chainHead).toBe('hash-1')
    expect(archive.jsonl.split('\n').filter(Boolean)).toHaveLength(2)
    expect(archive.scope).toBe('companion')
  })

  it('refuses a broken chain (prev/hash links must connect)', () => {
    const broken = [entry(0, '0'.repeat(64)), entry(1, 'wrong-prev')]
    expect(() => exportAuditArchive(broken, { scope: 'x', exportedAt: 1 })).toThrow(/chain/)
  })

  it('an empty log exports an honest empty archive', () => {
    const archive = exportAuditArchive([], { scope: 'companion', exportedAt: 1 })
    expect(archive.entryCount).toBe(0)
    expect(archive.chainHead).toBeNull()
  })
})
