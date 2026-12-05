/**
 * M4 (milestones/M4.md) — the typed settings schema.
 *
 * M4.md scope pins:
 *   "Define `Settings` schema: general (language, theme), input (paste
 *   threshold, trigger characters, trigger mode), context (default ignore,
 *   token budget), repair (enabled, auto-format), virtualization (enabled,
 *   keep-N turns), privacy (thread cache opt-in, TTL), bridge (pairing
 *   status), advanced (debug logging)."
 *
 * M4.md acceptance criteria pinned here:
 *   - "Every user-tunable constant has a setting, a default, a doc line and
 *     a test." (field-metadata completeness + the docs table below)
 *   - "Invalid imported settings are rejected with a precise error list;
 *     nothing is partially applied." (importSettings is all-or-nothing)
 *   - "Replace `MAX_SAFE_LENGTH`, scan intervals and thresholds with settings
 *     lookups; document each in `docs/settings.md` (generated from the
 *     schema)." (the markdown generator is compared against the committed doc)
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SETTINGS,
  LANGUAGE_OPTIONS,
  SETTINGS_FIELDS,
  applyManagedOverlay,
  diffSettings,
  importSettings,
  settingsToMarkdown,
  validateSettings,
  validateSettingsPatch,
  type VexelSettings,
} from '../../src/settings/schema'

const clone = (value: VexelSettings): VexelSettings => JSON.parse(JSON.stringify(value))

describe('M4 — settings schema: defaults cover every plan-listed section', () => {
  it('defaults derive from the constants M4 replaces (MAX_SAFE_LENGTH, keep-N turns)', () => {
    expect(DEFAULT_SETTINGS.input.pasteThreshold).toBe(8000)
    // M10 removed repair.scanIntervalMs with the 900 ms polling interval.
    expect(DEFAULT_SETTINGS.repair.enabled).toBe(true)
    expect(DEFAULT_SETTINGS.virtualization.enabled).toBe(true)
    expect(DEFAULT_SETTINGS.virtualization.keepRecentTurns).toBe(8)
    expect(DEFAULT_SETTINGS.privacy.threadCacheOptIn).toBe(false)
    expect(DEFAULT_SETTINGS.privacy.threadCacheTtlDays).toBe(7)
    expect(DEFAULT_SETTINGS.advanced.debugLogging).toBe(false)
    expect(DEFAULT_SETTINGS.bridge.pairingStatus).toBe('unpaired')
  })

  it('defines every section the plan names', () => {
    const sections = new Set(SETTINGS_FIELDS.map((f) => f.section))
    for (const section of [
      'general',
      'input',
      'context',
      'repair',
      'virtualization',
      'privacy',
      'bridge',
      'advanced',
    ]) {
      expect(sections.has(section), `missing section ${section}`).toBe(true)
    }
  })

  it('the language options stay in lockstep with SUPPORTED_LOCALES (drift guard)', async () => {
    const { SUPPORTED_LOCALES } = await import('../../src/i18n')
    expect([...LANGUAGE_OPTIONS].filter((l) => l !== 'auto').sort()).toEqual(
      [...SUPPORTED_LOCALES].sort()
    )
  })

  it('every field carries a default, a doc line, a since and a stability (acceptance: setting+default+doc line)', () => {
    for (const field of SETTINGS_FIELDS) {
      expect(field.path.length, `field ${field.path} has an empty path`).toBeGreaterThan(0)
      expect(field.description.length, `field ${field.path} missing doc line`).toBeGreaterThan(8)
      expect(field.since).toBe('0.4.0')
      expect(['stable', 'experimental']).toContain(field.stability)
      // The default must round-trip through validation (a default can never
      // be an invalid value).
      const doc = clone(DEFAULT_SETTINGS)
      const validated = validateSettings(doc)
      expect(validated.ok, `default doc must validate (${field.path})`).toBe(true)
    }
  })

  it('the replaced constants keep their identity: threshold/turns are positive numbers with ranges', () => {
    const fields = new Map(SETTINGS_FIELDS.map((f) => [f.path, f]))
    for (const path of ['input.pasteThreshold', 'virtualization.keepRecentTurns']) {
      const field = fields.get(path)
      expect(field, `${path} is a declared field`).toBeTruthy()
      expect(field?.min).toBeGreaterThan(0)
      expect(field?.max).toBeGreaterThan((field?.min ?? 0) + 1)
    }
  })
})

describe('M4 — validateSettings produces a precise error list', () => {
  it('accepts the defaults and rejects garbage with per-path issues', () => {
    expect(validateSettings(clone(DEFAULT_SETTINGS))).toMatchObject({ ok: true })

    const bad = clone(DEFAULT_SETTINGS)
    bad.input.pasteThreshold = -5
    bad.repair.autoFormat = 'yes' as unknown as boolean
    bad.general.theme = 'sepia' as VexelSettings['general']['theme']
    ;(bad as Record<string, unknown>).madeUp = { nope: true }

    const res = validateSettings(bad)
    expect(res.ok).toBe(false)
    if (res.ok) return
    const paths = res.issues.map((i) => i.path)
    expect(paths).toContain('input.pasteThreshold')
    expect(paths).toContain('repair.autoFormat')
    expect(paths).toContain('general.theme')
    expect(paths).toContain('madeUp')
    for (const issue of res.issues) {
      expect(issue.message.length).toBeGreaterThan(3)
    }
  })

  it('rejects wrong section types and out-of-range numbers with the field path in the message', () => {
    const bad: Record<string, unknown> = { input: 'nope' }
    const res = validateSettings(bad)
    expect(res.ok).toBe(false)
    if (res.ok) return
    expect(res.issues.some((i) => i.path === 'input')).toBe(true)

    const big = clone(DEFAULT_SETTINGS)
    big.virtualization.keepRecentTurns = 10_000
    const res2 = validateSettings(big)
    expect(res2.ok).toBe(false)
    if (res2.ok) return
    expect(res2.issues[0]?.path).toBe('virtualization.keepRecentTurns')
  })

  it('trigger characters must be 1-2 punctuation chars (no whitespace, no word chars — BUG-19 spirit)', () => {
    const ok = clone(DEFAULT_SETTINGS)
    ok.input.triggerCharacters = '/@'
    expect(validateSettings(ok).ok).toBe(true)
    // A single command trigger (no file trigger) is a valid configuration.
    const single = clone(DEFAULT_SETTINGS)
    single.input.triggerCharacters = '/'
    expect(validateSettings(single).ok).toBe(true)

    for (const bad of ['a', '/ a', '', '///', '/@ ', 'ab']) {
      const doc = clone(DEFAULT_SETTINGS)
      doc.input.triggerCharacters = bad
      const res = validateSettings(doc)
      expect(res.ok, `triggerCharacters=${JSON.stringify(bad)} must be rejected`).toBe(false)
    }
  })
})

describe('M4 — patches and imports are validated atomically (nothing partially applied)', () => {
  it('a valid patch merges onto the current doc', () => {
    const res = validateSettingsPatch(clone(DEFAULT_SETTINGS), { repair: { enabled: false } })
    expect(res.ok).toBe(true)
    if (res.ok) return
    expect(res.value.repair.enabled).toBe(false)
    expect(res.value.repair.autoFormat).toBe(true)
  })

  it('an invalid patch reports every offending path and leaves the base untouched', () => {
    const base = clone(DEFAULT_SETTINGS)
    const res = validateSettingsPatch(base, {
      input: { pasteThreshold: 0, triggerMode: 'yolo' },
    } as unknown as Record<string, unknown>)
    expect(res.ok).toBe(false)
    if (res.ok) return
    const paths = res.issues.map((i) => i.path)
    expect(paths).toContain('input.pasteThreshold')
    expect(paths).toContain('input.triggerMode')
    expect(base.input.pasteThreshold).toBe(8000)
  })

  it('a patch with unknown paths is rejected precisely', () => {
    const res = validateSettingsPatch(clone(DEFAULT_SETTINGS), { nope: { x: 1 } })
    expect(res.ok).toBe(false)
    if (res.ok) return
    expect(res.issues.map((i) => i.path)).toContain('nope')
  })

  it('importSettings validates the whole document and returns the diff preview only on success', () => {
    const current = clone(DEFAULT_SETTINGS)
    const incoming = clone(DEFAULT_SETTINGS)
    incoming.input.pasteThreshold = 12000
    incoming.privacy.threadCacheOptIn = true

    const good = importSettings(current, incoming)
    expect(good.ok).toBe(true)
    if (good.ok) {
      expect(good.value.input.pasteThreshold).toBe(12000)
      expect(good.diff.map((d) => d.path).sort()).toEqual([
        'input.pasteThreshold',
        'privacy.threadCacheOptIn',
      ])
    }

    const broken = clone(incoming) as Record<string, unknown>
    broken.virtualization = { enabled: 'yes' }
    const bad = importSettings(current, broken)
    expect(bad.ok).toBe(false)
    if (bad.ok) return
    expect(bad.issues.map((i) => i.path)).toContain('virtualization.enabled')
    // Nothing partially applied: the caller still holds `current`.
    expect(current.input.pasteThreshold).toBe(8000)
  })

  it('importSettings fills absent sections with defaults (older/partial exports stay importable)', () => {
    const partial = { input: { pasteThreshold: 100000 } }
    const res = importSettings(clone(DEFAULT_SETTINGS), partial)
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.value.input.pasteThreshold).toBe(100000)
      expect(res.value.general.language).toBe('auto')
      expect(res.value.repair.enabled).toBe(true)
    }
  })
})

describe('M4 — diffSettings and the managed overlay', () => {
  it('diffs only changed leaf paths', () => {
    const a = clone(DEFAULT_SETTINGS)
    const b = clone(DEFAULT_SETTINGS)
    b.repair.autoFormat = false
    b.privacy.threadCacheTtlDays = 3
    const diff = diffSettings(a, b)
    expect(diff.map((d) => d.path).sort()).toEqual([
      'privacy.threadCacheTtlDays',
      'repair.autoFormat',
    ])
    expect(diffSettings(a, clone(a))).toEqual([])
  })

  it('managed (enterprise policy) values override the base and are reported as pinned paths', () => {
    const managed = {
      'input.pasteThreshold': 5000,
      'advanced.debugLogging': true,
      'madeUp.path': 'ignored',
      'input.triggerMode': 'bogus',
    }
    const res = applyManagedOverlay(clone(DEFAULT_SETTINGS), managed)
    expect(res.settings.input.pasteThreshold).toBe(5000)
    expect(res.settings.advanced.debugLogging).toBe(true)
    expect(res.pinned.sort()).toEqual(['advanced.debugLogging', 'input.pasteThreshold'])
    // Invalid managed values are ignored, never applied.
    expect(res.settings.input.triggerMode).toBe('newline-slash')
  })
})

describe('M4 — docs/settings.md is generated from the schema (docs-match-code)', () => {
  it('the committed doc equals the generated table', () => {
    const docPath = path.resolve(import.meta.dirname, '../../../../docs/settings.md')
    expect(fs.existsSync(docPath), 'docs/settings.md must exist').toBe(true)
    const committed = fs.readFileSync(docPath, 'utf8')
    expect(committed).toBe(settingsToMarkdown())
  })

  it('every replaced constant appears in the doc (MAX_SAFE_LENGTH, keep-N turns)', () => {
    const md = settingsToMarkdown()
    expect(md).toContain('input.pasteThreshold')
    expect(md).toContain('virtualization.keepRecentTurns')
    expect(md).toContain('8000')
    // M10 removed repair.scanIntervalMs with the polling interval it tuned.
    expect(md).not.toContain('scanIntervalMs')
  })
})
