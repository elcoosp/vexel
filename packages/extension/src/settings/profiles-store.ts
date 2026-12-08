/**
 * M63 (milestones/M63.md) — the profiles store: named setting profiles and
 * per-site overrides over the M3 versioned storage facade.
 *
 *   "Profiles (e.g. Work/Personal) switchable from the popup." / "Per-site
 *    overrides surfaced in the UI."
 *
 * Design: the profiles doc is its OWN versioned key
 * (`vexel:settings-profiles:v1`, PRIV-01 inventory entry added in this
 * milestone) rather than a settings leaf — the flat leaf schema (M4) has
 * no array/record kind, and the M53 toolbar-prefs key is the established
 * pattern for structured per-surface data. Writes validate the WHOLE doc
 * through `validateProfilesDoc` before storing; the controller is the
 * single writer, the options page and the popup switcher read through it.
 * Switching a profile applies the patch through the M4 settings
 * controller's `applyPatch` (the settings doc's single writer), so the
 * managed overlay and live propagation keep working unchanged.
 */
import {
  DEFAULT_PROFILES_DOC,
  PROFILES_MAX,
  isValidOriginPattern,
  newProfileId,
  originHost,
  pickSiteOverride,
  resolveProfileSettings,
  validateProfilesDoc,
  type ProfilesDocV1,
  type SettingsProfileV1,
} from './profiles.ts'
import type { SettingsIssue, VexelSettings } from './schema.ts'
import {
  defaultLockRunner,
  defineStore,
  memoryAreaPort,
  promisifyChromeArea,
  type StorageAreaLike,
  type StorageAreaPort,
  type StoreDef,
} from '../storage/store.ts'
import { NAMESPACE_BUDGETS, STORAGE_KEYS } from '../storage/namespaces.ts'

export const PROFILES_STORE_DEF: StoreDef<ProfilesDocV1> = {
  key: STORAGE_KEYS.settingsProfiles,
  version: 1,
  validate: (raw): raw is ProfilesDocV1 => validateProfilesDoc(raw).ok,
  // First version: no legacy shapes to migrate.
  migrations: {},
  fallback: DEFAULT_PROFILES_DOC,
  maxBytes: NAMESPACE_BUDGETS.profiles,
}

export interface ProfilesControllerPorts {
  area?: StorageAreaPort
  now?: () => number
}

export interface ProfileIssueResult {
  ok: boolean
  issues: SettingsIssue[]
}

export interface ProfilesController {
  /** Load (and validate) once; idempotent. */
  ready(): Promise<ProfilesDocV1>
  /** The last-known doc (defaults before ready()). */
  doc(): ProfilesDocV1
  /** Create a profile from a validated patch; caps at PROFILES_MAX. */
  saveProfile(
    name: string,
    patch: Record<string, unknown>
  ): Promise<{ ok: true; id: string; doc: ProfilesDocV1 } | ProfileIssueResult>
  /** Remove a profile; the active pointer and its overrides go with it. */
  removeProfile(id: string): Promise<ProfilesDocV1>
  /** Switch the active profile (null = no profile). */
  setActive(id: string | null): Promise<ProfilesDocV1>
  /** Pin a profile to an origin pattern (exact host or *.suffix). */
  setOverride(
    pattern: string,
    profileId: string
  ): Promise<{ ok: true; doc: ProfilesDocV1 } | ProfileIssueResult>
  removeOverride(pattern: string): Promise<ProfilesDocV1>
  /** The effective settings for one origin: base ← profile ← site override. */
  resolveForOrigin(
    origin: string,
    base: VexelSettings
  ): { ok: true; value: VexelSettings } | { ok: false; issues: SettingsIssue[] }
}

export function createProfilesController(ports?: ProfilesControllerPorts): ProfilesController {
  const chromeApi = (
    globalThis as unknown as {
      chrome?: { storage?: { local?: StorageAreaLike } }
    }
  ).chrome?.storage
  const area: StorageAreaPort =
    ports?.area ??
    (chromeApi?.local ? promisifyChromeArea(chromeApi.local, 'local') : memoryAreaPort())
  const store = defineStore(PROFILES_STORE_DEF, {
    area,
    locks: defaultLockRunner(),
    now: ports?.now,
  })
  let current: ProfilesDocV1 = DEFAULT_PROFILES_DOC
  let hydrated = false

  const write = async (next: ProfilesDocV1): Promise<ProfilesDocV1> => {
    const validated = validateProfilesDoc(next)
    if (!validated.ok) {
      // A validated-before-mutation caller never lands here; the typed
      // error surfaces through the facade's schema-mismatch path instead.
      throw new Error('profiles doc rejected: ' + validated.issues[0]?.message)
    }
    const written = await store.set(validated.value)
    if (!written.ok) {
      throw new Error('profiles storage error: ' + written.code)
    }
    current = validated.value
    return current
  }

  return {
    async ready() {
      if (hydrated) return current
      hydrated = true
      const res = await store.get()
      if (res.ok) current = res.value
      return current
    },

    doc() {
      return current
    },

    async saveProfile(name, patch) {
      await this.ready()
      const trimmed = name.trim()
      if (trimmed.length === 0 || trimmed.length > 64) {
        return {
          ok: false,
          issues: [{ path: 'name', message: 'profile name must be 1-64 characters' }],
        }
      }
      if (current.profiles.length >= PROFILES_MAX) {
        return {
          ok: false,
          issues: [{ path: 'profiles', message: 'at most ' + String(PROFILES_MAX) + ' profiles' }],
        }
      }
      const profile: SettingsProfileV1 = { id: newProfileId(), name: trimmed, patch }
      const doc = await write({
        ...current,
        profiles: [...current.profiles, profile],
      })
      return { ok: true, id: profile.id, doc }
    },

    async removeProfile(id) {
      await this.ready()
      return write({
        ...current,
        profiles: current.profiles.filter((profile) => profile.id !== id),
        activeProfileId: current.activeProfileId === id ? null : current.activeProfileId,
        siteOverrides: current.siteOverrides.filter((override) => override.profileId !== id),
      })
    },

    async setActive(id) {
      await this.ready()
      if (id !== null && !current.profiles.some((profile) => profile.id === id)) {
        throw new Error('unknown profile ' + id)
      }
      return write({ ...current, activeProfileId: id })
    },

    async setOverride(pattern, profileId) {
      await this.ready()
      if (!isValidOriginPattern(pattern)) {
        return {
          ok: false,
          issues: [{ path: 'pattern', message: 'pattern must be a host or *.suffix wildcard' }],
        }
      }
      if (!current.profiles.some((profile) => profile.id === profileId)) {
        return {
          ok: false,
          issues: [{ path: 'profileId', message: 'unknown profile ' + profileId }],
        }
      }
      const rest = current.siteOverrides.filter((override) => override.pattern !== pattern)
      const doc = await write({
        ...current,
        siteOverrides: [...rest, { pattern, profileId }],
      })
      return { ok: true, doc }
    },

    async removeOverride(pattern) {
      await this.ready()
      return write({
        ...current,
        siteOverrides: current.siteOverrides.filter((override) => override.pattern !== pattern),
      })
    },

    resolveForOrigin(origin, base) {
      const active =
        current.profiles.find((profile) => profile.id === current.activeProfileId) ?? null
      const host = originHost(origin)
      const overrideEntry = host ? pickSiteOverride(host, current.siteOverrides) : null
      const override = overrideEntry
        ? (current.profiles.find((profile) => profile.id === overrideEntry.profileId) ?? null)
        : null
      return resolveProfileSettings(base, active, override)
    },
  }
}

// ---------------------------------------------------------------------------
// Module-level live controller — the seam the options page and popup read.
// ---------------------------------------------------------------------------

let active: ProfilesController | null = null

/** Activate the process-wide profiles controller (tests inject ports). */
export function initLiveProfiles(opts?: ProfilesControllerPorts): ProfilesController {
  active = createProfilesController(opts)
  void active.ready()
  return active
}

/** The active controller, creating (and readying) the default one on demand. */
export function getProfilesController(): ProfilesController {
  if (!active) return initLiveProfiles()
  return active
}
