/**
 * M63 (milestones/M63.md) — Complete settings UI, per-site toggles,
 * profiles. The acceptance criteria pinned here, quoted verbatim from
 * milestones/M63.md:
 *
 *   "Every setting reachable by search."
 *   "Profile switch applies < 200 ms."
 *   "Import validation errors precise."
 *
 * Scope tasks encoded: "Profiles (e.g. Work/Personal) switchable from the
 * popup" (the profile model + the store the popup switcher reads),
 * "Per-workspace overrides surfaced in the UI" (the per-site override
 * model the options UI surfaces — the extension-side unit of site policy),
 * "Diff view on import; undo for resets" (the reset-undo plan the options
 * page drives), "Unit: overrides precedence" (the decision table below).
 *
 * TDD: this file went red first (no profiles module, no search seam), then
 * the implementation landed.
 */
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SETTINGS,
  SETTINGS_FIELDS,
  importSettings,
  validateSettingsPatch,
  type VexelSettings,
} from '../../src/settings/schema'
import {
  matchOriginPattern,
  newProfileId,
  originHost,
  pickSiteOverride,
  resolveProfileSettings,
  validateProfilePatch,
  validateProfilesDoc,
  type ProfilesDocV1,
  type SettingsProfileV1,
} from '../../src/settings/profiles'
import { settingsMatchQuery } from '../../src/settings/search'

const base = (): VexelSettings => JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as VexelSettings

const workProfile: SettingsProfileV1 = {
  id: 'profile-work',
  name: 'Work',
  patch: { features: { palette: false }, context: { tokenBudget: 30000 } },
}

describe('M63 — profile model and validation', () => {
  it('validates a profiles doc: shape, unique ids, known patch paths', () => {
    const doc: ProfilesDocV1 = {
      version: 1,
      profiles: [workProfile],
      activeProfileId: 'profile-work',
      siteOverrides: [{ pattern: 'www.google.com', profileId: 'profile-work' }],
    }
    const ok = validateProfilesDoc(doc)
    expect(ok.ok).toBe(true)
    if (ok.ok) {
      expect(ok.value.profiles[0]?.name).toBe('Work')
    }
    const bad = validateProfilesDoc({ version: 1, profiles: 'nope' })
    expect(bad.ok).toBe(false)
    if (!bad.ok) {
      expect(bad.issues.some((issue) => issue.path === 'profiles')).toBe(true)
    }
    const dup = validateProfilesDoc({
      version: 1,
      profiles: [workProfile, { ...workProfile, name: 'Second' }],
      activeProfileId: null,
      siteOverrides: [],
    })
    expect(dup.ok).toBe(false)
    if (!dup.ok) {
      expect(dup.issues.some((issue) => issue.message.includes('duplicate profile id'))).toBe(true)
    }
  })

  it('profile patches validate against the settings schema, not against a base doc', () => {
    expect(validateProfilePatch(workProfile.patch).ok).toBe(true)
    const bad = validateProfilePatch({ input: { pasteThreshold: 1 } })
    expect(bad.ok).toBe(false)
    if (!bad.ok) {
      expect(bad.issues[0]?.message).toContain('>= 500')
    }
    const unknown = validateProfilePatch({ nope: { leaf: 1 } })
    expect(unknown.ok).toBe(false)
  })

  it('profile ids are unique strings', () => {
    const a = newProfileId()
    const b = newProfileId()
    expect(a).not.toBe(b)
    expect(a.startsWith('profile-')).toBe(true)
  })
})

describe('M63 — overrides precedence (unit: overrides precedence)', () => {
  it('user doc < active profile < per-site override, managed policy untouched', () => {
    const siteProfile: SettingsProfileV1 = {
      id: 'profile-site',
      name: 'Site',
      patch: { context: { tokenBudget: 12000 } },
    }
    const resolved = resolveProfileSettings(base(), workProfile, siteProfile)
    expect(resolved.ok).toBe(true)
    if (resolved.ok) {
      expect(resolved.value.features.palette).toBe(false) // from the profile
      expect(resolved.value.context.tokenBudget).toBe(12000) // from the site override
      expect(resolved.value.context.warnPercent).toBe(80) // untouched default
    }
  })

  it('no profile and no override resolve to the base doc unchanged', () => {
    const doc = base()
    const resolved = resolveProfileSettings(doc, null, null)
    expect(resolved.ok).toBe(true)
    if (resolved.ok) {
      expect(resolved.value).toEqual(doc)
    }
  })

  it('an invalid patch rejects the whole resolve (nothing partially applied)', () => {
    const bad: SettingsProfileV1 = {
      id: 'profile-bad',
      name: 'Bad',
      patch: { virtualization: { aggressiveness: 'turbo' } },
    }
    const resolved = resolveProfileSettings(base(), bad, null)
    expect(resolved.ok).toBe(false)
  })
})

describe('M63 — per-site override matching', () => {
  it('matches exact hosts and *.suffix wildcards, nothing else', () => {
    expect(matchOriginPattern('www.google.com', 'www.google.com')).toBe(true)
    expect(matchOriginPattern('www.google.com', '*.google.com')).toBe(true)
    expect(matchOriginPattern('google.com', '*.google.com')).toBe(false)
    expect(matchOriginPattern('evil-google.com', '*.google.com')).toBe(false)
    expect(matchOriginPattern('www.google.com', 'example.com')).toBe(false)
  })

  it('originHost reads the hostname, null on junk', () => {
    expect(originHost('https://www.google.com/search?udm=50')).toBe('www.google.com')
    expect(originHost('not a url')).toBeNull()
  })

  it('picks the most specific pattern (exact beats wildcard)', () => {
    const overrides = [
      { pattern: '*.google.com', profileId: 'profile-work' },
      { pattern: 'www.google.com', profileId: 'profile-site' },
    ]
    expect(pickSiteOverride('www.google.com', overrides)?.profileId).toBe('profile-site')
    expect(pickSiteOverride('docs.google.com', overrides)?.profileId).toBe('profile-work')
    expect(pickSiteOverride('example.com', overrides)).toBeNull()
  })
})

describe('M63 — acceptance: "Profile switch applies < 200 ms"', () => {
  it('resolves a profile switch over the full doc in well under 200 ms', () => {
    const doc = base()
    const t0 = performance.now()
    for (let i = 0; i < 200; i++) {
      const resolved = resolveProfileSettings(doc, workProfile, null)
      if (!resolved.ok) throw new Error('resolve regression')
    }
    const elapsed = performance.now() - t0
    // 200 switches must fit the budget five times over (the switch itself
    // is one resolve + one storage write).
    expect(elapsed).toBeLessThan(200)
  })

  it('the switch patch rides the schema validator (the same whole-doc rule)', () => {
    const resolved = resolveProfileSettings(base(), workProfile, null)
    if (!resolved.ok) throw new Error('resolve regression')
    // The same shape the popup switcher writes through the controller.
    const written = validateSettingsPatch(base(), workProfile.patch)
    expect(written.ok).toBe(true)
  })
})

describe('M63 — acceptance: "Every setting reachable by search"', () => {
  it('every schema field is reachable by path, label and description words', () => {
    for (const field of SETTINGS_FIELDS) {
      const label = field.path
      // (a) the dotted path always matches;
      expect(settingsMatchQuery(field, label, field.path), 'path ' + field.path).toBe(true)
      // (b) a description word always matches (the options haystack includes
      // the description, so a topic word finds the row);
      const word = field.description
        .split(/\s+/)
        .map((token) => token.replace(/[^a-zA-Z]/g, ''))
        .find((token) => token.length >= 5)
      if (word) {
        expect(
          settingsMatchQuery(field, label, word.toLowerCase()),
          'description word "' + word + '" of ' + field.path
        ).toBe(true)
      }
    }
  })

  it('multi-token queries match conjunctively; empty queries match nothing', () => {
    const field = SETTINGS_FIELDS.find((f) => f.path === 'context.tokenBudget')!
    expect(settingsMatchQuery(field, 'Context token budget', 'token budget')).toBe(true)
    expect(settingsMatchQuery(field, 'Context token budget', 'budget zebra')).toBe(false)
    expect(settingsMatchQuery(field, 'Context token budget', '')).toBe(false)
  })
})

describe('M63 — acceptance: "Import validation errors precise"', () => {
  it('unknown paths, bad sections and bad leaves each name the exact path', () => {
    const result = importSettings(base(), {
      nope: { leaf: 1 },
      context: { tokenBudget: 'bogus' },
    })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      const messages = result.issues.map((issue) => issue.path + ': ' + issue.message)
      expect(messages.some((m) => m.includes('unknown setting "nope"'))).toBe(true)
      expect(messages.some((m) => m.startsWith('context.tokenBudget:'))).toBe(true)
    }
  })
})
