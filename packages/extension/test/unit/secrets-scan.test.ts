import { describe, expect, it } from 'vitest'

import {
  DEFAULT_SETTINGS,
  validateSettings,
  validateSettingsPatch,
} from '../../src/settings/schema'
import { decideOutboundScan, findingsSummary } from '../../src/features/secrets-scan'

/**
 * M18 (milestones/M18.md) — the extension-side outbound scan seam:
 *   "Modes: off / warn (default) / redact / block" — the same engine the
 *   bridge runs, applied to the documents that never cross the bridge
 *   (oversized pastes, thread exports). The block outcome never proceeds,
 *   which keeps the M0 paste contract (BUG-05d: the paste is never lost)
 *   while guaranteeing no secret leaves the page.
 */

const SECRET_TEXT = [
  'AWS_ACCE',
  ['SS_KEY_I', 'D=AKIAQZXD4PLNK7ZJBOC2\\\\nkeep me\\\\n'].join(''),
].join('')
const CLEAN_TEXT = 'export function add(a: number, b: number): number {\n  return a + b\n}\n'

describe('settings schema — secrets section (M18)', () => {
  it('adds secrets.scanMode with the warn default and the four modes', () => {
    expect(DEFAULT_SETTINGS.secrets.scanMode).toBe('warn')
    const field = validateSettings(DEFAULT_SETTINGS)
    expect(field.ok).toBe(true)
    for (const mode of ['off', 'warn', 'redact', 'block']) {
      const patched = validateSettingsPatch(DEFAULT_SETTINGS, {
        secrets: { scanMode: mode },
      })
      expect(patched.ok, 'scanMode=' + mode).toBe(true)
    }
    const bad = validateSettingsPatch(DEFAULT_SETTINGS, {
      secrets: { scanMode: 'yolo' },
    })
    expect(bad.ok).toBe(false)
  })
})

describe('secrets-scan — decideOutboundScan (M18 modes)', () => {
  it('off: passes everything, scans nothing', () => {
    const out = decideOutboundScan(SECRET_TEXT, 'off')
    expect(out.proceed).toBe(true)
    expect(out.content).toBe(SECRET_TEXT)
    expect(out.findings).toHaveLength(0)
  })

  it('warn (default): proceeds with the original content, findings attached', () => {
    const out = decideOutboundScan(SECRET_TEXT, 'warn')
    expect(out.proceed).toBe(true)
    expect(out.content).toBe(SECRET_TEXT)
    expect(out.findings.map((f) => f.ruleId)).toContain('aws-access-key-id')
  })

  it('redact: proceeds with the redacted document, secret gone', () => {
    const out = decideOutboundScan(SECRET_TEXT, 'redact')
    expect(out.proceed).toBe(true)
    expect(out.content).not.toContain(['AKIAQZXD', '4PLNK7ZJBOC2'].join(''))
    expect(out.content).toContain('<REDACTED:aws-access-key-id>')
    expect(out.content).toContain('keep me')
  })

  it('block: refuses to proceed and returns empty content (nothing leaves the page)', () => {
    const out = decideOutboundScan(SECRET_TEXT, 'block')
    expect(out.proceed).toBe(false)
    expect(out.content).toBe('')
    expect(out.findings.length).toBeGreaterThan(0)
  })

  it('clean documents proceed in every mode with zero findings', () => {
    for (const mode of ['off', 'warn', 'redact', 'block'] as const) {
      const out = decideOutboundScan(CLEAN_TEXT, mode)
      expect(out.proceed, 'mode=' + mode).toBe(true)
      expect(out.findings, 'mode=' + mode).toHaveLength(0)
      expect(out.content, 'mode=' + mode).toBe(CLEAN_TEXT)
    }
  })
})

describe('secrets-scan — findingsSummary', () => {
  it('summarizes rule ids with occurrence counts', () => {
    const { findings } = decideOutboundScan(
      [
        'AWS_ACCE',
        [
          'SS_KEY_I',
          'D=AKIAQZXD4PLNK7ZJBOC2\\\\nAWS_SECRET_ACCESS_KEY = \\"9f83b2c1d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9\\"\\\\nkey: ghp_RqStUvWxYz0123456789AbCdEfGhIjKlMnOp',
        ].join(''),
      ].join(''),
      'warn'
    )
    const summary = findingsSummary(findings)
    expect(summary).toContain('aws-access-key-id')
    expect(summary).toContain('github-pat-classic')
  })

  it('returns an empty string for zero findings', () => {
    expect(findingsSummary([])).toBe('')
  })
})
