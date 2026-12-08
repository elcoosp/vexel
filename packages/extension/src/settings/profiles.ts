/**
 * M63 (milestones/M63.md) — Complete settings UI, per-site toggles,
 * profiles: the PURE profiles engine.
 *
 *   "Profiles (e.g. Work/Personal) switchable from the popup."
 *   "Per-workspace overrides surfaced in the UI."
 *   "Unit: overrides precedence."
 *   Acceptance: "Profile switch applies < 200 ms."
 *
 * A profile is a NAMED, schema-validated patch of settings leaves
 * (`features.palette: false`, `context.tokenBudget: 30000`, …). Switching
 * is a synchronous resolve — base doc ← active profile patch ← per-site
 * override patch — plus one storage write through the M4 controller, well
 * inside the 200 ms budget (the precedence unit pins it; the timing test
 * pins the wall clock). The per-site override maps an origin pattern
 * (exact host or `*.suffix` wildcard) to a profile id, so a site can pin a
 * different profile without the user switching globally — the
 * extension-side unit of per-site policy until the M70 workspace manager
 * owns multi-root workspaces.
 *
 * PURE module: no chrome.*, no DOM — the same engine validates the stored
 * doc (profiles-store.ts over the M3 facade) and resolves what the options
 * page and the popup switcher apply. The managed overlay stays ABOVE
 * everything: it is applied by the settings controller at read time
 * (store.ts), so a policy-pinned leaf wins over any profile.
 */
import {
  DEFAULT_SETTINGS,
  validateSettingsPatch,
  type SettingsIssue,
  type VexelSettings,
} from './schema.ts'

export interface SettingsProfileV1 {
  /** Stable id (`profile-<base36>`); never user-visible. */
  id: string
  /** User-facing name ("Work"). */
  name: string
  /** Dotted-path patch of settings leaves, schema-validated. */
  patch: Record<string, unknown>
}

export interface SiteOverrideV1 {
  /** Exact host or `*.suffix` wildcard (`www.google.com`, `*.google.com`). */
  pattern: string
  /** The profile to apply on matching origins. */
  profileId: string
}

export interface ProfilesDocV1 {
  version: 1
  profiles: SettingsProfileV1[]
  activeProfileId: string | null
  siteOverrides: SiteOverrideV1[]
}

export const PROFILES_DOC_VERSION = 1

/** Bounded profile list (the storage budget guards the rest). */
export const PROFILES_MAX = 16

export const DEFAULT_PROFILES_DOC: ProfilesDocV1 = {
  version: PROFILES_DOC_VERSION,
  profiles: [],
  activeProfileId: null,
  siteOverrides: [],
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

let idCounter = 0

/** A fresh, collision-safe profile id (injectable by the clock if needed). */
export function newProfileId(): string {
  idCounter += 1
  return 'profile-' + Date.now().toString(36) + '-' + String(idCounter).padStart(4, '0')
}

function validateProfileShape(profile: unknown, at: string, issues: SettingsIssue[]): void {
  if (!isRecord(profile)) {
    issues.push({ path: at, message: at + ' must be a JSON object' })
    return
  }
  const id = profile['id']
  const name = profile['name']
  const patch = profile['patch']
  if (typeof id !== 'string' || id.length === 0) {
    issues.push({ path: at + '.id', message: at + '.id must be a non-empty string' })
  }
  if (typeof name !== 'string' || name.length === 0 || name.length > 64) {
    issues.push({ path: at + '.name', message: at + '.name must be 1-64 characters' })
  }
  if (!isRecord(patch)) {
    issues.push({ path: at + '.patch', message: at + '.patch must be a JSON object' })
    return
  }
  const patchIssues = validateProfilePatch(patch)
  if (!patchIssues.ok) issues.push(...patchIssues.issues)
}

/**
 * Validate a whole stored profiles doc. Unknown ids in `activeProfileId` /
 * `siteOverrides.profileId` are REPORTED (a dangling reference is a bug,
 * not silently dropped) so the facade's schema-mismatch path can degrade
 * honestly.
 */
export function validateProfilesDoc(
  raw: unknown
): { ok: true; value: ProfilesDocV1 } | { ok: false; issues: SettingsIssue[] } {
  if (!isRecord(raw)) {
    return { ok: false, issues: [{ path: '', message: 'profiles doc must be a JSON object' }] }
  }
  const issues: SettingsIssue[] = []
  if (raw['version'] !== PROFILES_DOC_VERSION) {
    issues.push({ path: 'version', message: 'profiles doc version must be 1' })
  }
  const profilesRaw = raw['profiles']
  if (!Array.isArray(profilesRaw)) {
    issues.push({ path: 'profiles', message: 'profiles must be an array' })
  }
  const profiles: SettingsProfileV1[] = []
  const ids = new Set<string>()
  if (Array.isArray(profilesRaw)) {
    if (profilesRaw.length > PROFILES_MAX) {
      issues.push({
        path: 'profiles',
        message: 'profiles must hold at most ' + String(PROFILES_MAX) + ' entries',
      })
    }
    for (let i = 0; i < profilesRaw.length; i++) {
      const at = 'profiles[' + String(i) + ']'
      validateProfileShape(profilesRaw[i], at, issues)
      const id = (profilesRaw[i] as { id?: unknown } | null)?.['id']
      if (typeof id === 'string') {
        if (ids.has(id)) {
          issues.push({ path: at, message: 'duplicate profile id ' + id })
        } else {
          ids.add(id)
          profiles.push(profilesRaw[i] as SettingsProfileV1)
        }
      }
    }
  }
  const active = raw['activeProfileId']
  if (active !== null && typeof active !== 'string') {
    issues.push({ path: 'activeProfileId', message: 'activeProfileId must be a string or null' })
  }
  if (typeof active === 'string' && active.length > 0 && !ids.has(active)) {
    issues.push({ path: 'activeProfileId', message: 'unknown active profile ' + active })
  }
  const overridesRaw = raw['siteOverrides']
  if (!Array.isArray(overridesRaw)) {
    issues.push({ path: 'siteOverrides', message: 'siteOverrides must be an array' })
  }
  const siteOverrides: SiteOverrideV1[] = []
  if (Array.isArray(overridesRaw)) {
    for (let i = 0; i < overridesRaw.length; i++) {
      const at = 'siteOverrides[' + String(i) + ']'
      const entry = overridesRaw[i]
      if (!isRecord(entry)) {
        issues.push({ path: at, message: at + ' must be a JSON object' })
        continue
      }
      const pattern = entry['pattern']
      const profileId = entry['profileId']
      if (typeof pattern !== 'string' || !isValidOriginPattern(pattern)) {
        issues.push({
          path: at + '.pattern',
          message: at + '.pattern must be a host or *.suffix wildcard',
        })
        continue
      }
      if (typeof profileId !== 'string' || !ids.has(profileId)) {
        issues.push({ path: at + '.profileId', message: at + '.profileId must name a profile' })
        continue
      }
      siteOverrides.push({ pattern, profileId })
    }
  }
  if (issues.length > 0) return { ok: false, issues }
  return {
    ok: true,
    value: {
      version: PROFILES_DOC_VERSION,
      profiles,
      activeProfileId: typeof active === 'string' && active.length > 0 ? active : null,
      siteOverrides,
    },
  }
}

/**
 * Validate a profile patch against the SCHEMA (defaults as the base): a
 * profile must be valid regardless of the user's current doc — the whole
 * merged document is re-validated at resolve time, so nothing is ever
 * partially applied (the M4 rule).
 */
export function validateProfilePatch(patch: Record<string, unknown>) {
  // Validate against the shipped defaults so a patch is portable between
  // docs; the whole merged document is re-validated at resolve time.
  return validateSettingsPatch(DEFAULT_SETTINGS, patch)
}

export type ProfileResolveResult =
  | { ok: true; value: VexelSettings }
  | { ok: false; issues: SettingsIssue[] }

/**
 * The precedence resolve (the "Unit: overrides precedence" task): base doc
 * ← active profile patch ← per-site override patch. Each layer rides
 * `validateSettingsPatch`, which validates the WHOLE merged document
 * before returning — an invalid layer rejects the resolve, nothing is
 * partially applied.
 */
export function resolveProfileSettings(
  base: VexelSettings,
  activeProfile: SettingsProfileV1 | null,
  overrideProfile: SettingsProfileV1 | null
): ProfileResolveResult {
  let current: VexelSettings = base
  for (const layer of [activeProfile, overrideProfile]) {
    if (!layer) continue
    const merged = validateSettingsPatch(current, layer.patch)
    if (!merged.ok) return merged
    current = merged.value
  }
  return { ok: true, value: current }
}

/** The host of an origin URL; null when the string is not a URL. */
export function originHost(origin: string): string | null {
  try {
    return new URL(origin).hostname.toLowerCase() || null
  } catch (error) {
    // Not a URL — the caller treats it as "no site context".
    void error
    return null
  }
}

/** A pattern is an exact host or a `*.suffix` wildcard; nothing else. */
export function isValidOriginPattern(pattern: string): boolean {
  if (typeof pattern !== 'string' || pattern.length === 0 || pattern.length > 255) return false
  const lowered = pattern.toLowerCase()
  if (lowered.startsWith('*.')) {
    const suffix = lowered.slice(2)
    return /^[a-z0-9.-]+$/.test(suffix) && suffix.length > 0
  }
  return /^[a-z0-9.-]+$/.test(lowered)
}

/**
 * Match a host against a pattern: exact equality, or the wildcard
 * `*.suffix` matching any host that ENDS with `.suffix` (a whole label —
 * `evil-google.com` never matches `*.google.com`).
 */
export function matchOriginPattern(host: string, pattern: string): boolean {
  if (!isValidOriginPattern(pattern)) return false
  const lowered = host.toLowerCase()
  const target = pattern.toLowerCase()
  if (target.startsWith('*.')) {
    const suffix = target.slice(2)
    return lowered.endsWith('.' + suffix)
  }
  return lowered === target
}

/**
 * The most specific matching override wins (longest pattern string — an
 * exact host always beats its `*.suffix` wildcard); null when nothing
 * matches.
 */
export function pickSiteOverride(
  host: string,
  overrides: readonly SiteOverrideV1[]
): SiteOverrideV1 | null {
  let best: SiteOverrideV1 | null = null
  for (const override of overrides) {
    if (!matchOriginPattern(host, override.pattern)) continue
    if (best === null || override.pattern.length > best.pattern.length) best = override
  }
  return best
}
