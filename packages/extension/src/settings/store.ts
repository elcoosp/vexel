/**
 * M4 (milestones/M4.md) — the settings store and the live-propagation seam.
 *
 *   "Live propagation: content features read via `settings.watch` and apply
 *   without reload" / "Add `chrome.storage.managed` read path (read-only
 *   keys)" / "Settings import/export JSON with schema validation and diff
 *   preview before apply."
 *
 * Design (ADR 0005):
 * - Built directly on the M3 versioned storage facade (`defineStore` over
 *   `vexel:settings` in the LOCAL area — the PRIV-01 inventory documents the
 *   deliberate key addition; settings stay device-local per PRIVACY.md).
 * - `chrome.storage.managed` is a read-only overlay: the policy doc lives
 *   under `vexel:settings` in the managed area as a flat map keyed by dotted
 *   leaf path; valid values override the user doc on every read (M149 needs
 *   no refactor), invalid/unknown entries are ignored.
 * - The controller keeps a synchronous module-level SNAPSHOT: hot-path
 *   features (paste interception, trigger matcher, prune pass) read
 *   `getSettingsSnapshot()` with zero awaits; subscribers fire synchronously
 *   after a local write (well inside the 200 ms acceptance budget) and
 *   debounced for cross-context changes via the facade's `watch`.
 * - Legacy v0.3.x keys seed the doc once (`vexel:locale`,
 *   `vexel:thread-cache-enabled`, `bridgeToken`), so an upgrade preserves the
 *   user's language, cache opt-in and pairing state.
 */
import {
  DEFAULT_SETTINGS,
  applyManagedOverlay,
  backfillSettingsDefaults,
  importSettings,
  isVexelSettings,
  validateSettingsPatch,
  type SettingsDiffEntry,
  type SettingsIssue,
  type SettingsLocale,
  type VexelSettings,
} from './schema.ts'
import {
  defaultLockRunner,
  defineStore,
  memoryAreaPort,
  promisifyChromeArea,
  type StorageAreaLike,
  type StorageAreaPort,
  type StoreDef,
  type VersionedStore,
} from '../storage/store.ts'
import { NAMESPACE_BUDGETS, STORAGE_KEYS } from '../storage/namespaces.ts'

export const SETTINGS_KEY = 'vexel:settings'

export const SETTINGS_STORE_DEF: StoreDef<VexelSettings> = {
  key: SETTINGS_KEY,
  // v2 (M60): the four remappable rail shortcuts joined the shortcuts
  // section; migration 1 backfills every additive leaf with its default so
  // an upgrade preserves the user's stored settings instead of resetting
  // them (the same hole the M59 `aggressiveness` addition shipped).
  // v3 (M62): the copy-turn / copy-as-context shortcuts ride the same
  // backfill (migration 2).
  // v4 (M131): the voice section + the dictation shortcut ride the same
  // additive backfill (migration 3).
  // v5 (M132): the audio section + the read-aloud feature/shortcut ride the
  // same backfill (migration 4).
  // v6 (M96): the automation section (the global kill switch) rides the
  // same additive backfill (migration 5).
  version: 6,
  validate: isVexelSettings,
  // `vexel:settings` is new in v0.4.0; a bare value under this key would be a
  // foreign write, so identity-migrate it into the envelope (the facade
  // validates the result and degrades to schema-mismatch otherwise).
  // Migration 1: backfill the additive leaf defaults (see
  // `backfillSettingsDefaults`).
  migrations: {
    0: (raw) => raw,
    1: (raw) => backfillSettingsDefaults(raw),
    2: (raw) => backfillSettingsDefaults(raw),
    3: (raw) => backfillSettingsDefaults(raw),
    4: (raw) => backfillSettingsDefaults(raw),
    5: (raw) => backfillSettingsDefaults(raw),
  },
  fallback: DEFAULT_SETTINGS,
  maxBytes: NAMESPACE_BUDGETS.settings,
}

/** Ports a controller needs; tests build them from plain objects. */
export interface SettingsControllerPorts {
  area: StorageAreaPort
  managedWatch?: (cb: () => void) => () => void
  managedArea?: StorageAreaPort
  now?: () => number
}

export interface SettingsController {
  /** Load (and hydrate from legacy keys) once; idempotent. */
  ready(): Promise<VexelSettings>
  /** Stored doc overlaid with managed policy. */
  getEffective(): Promise<VexelSettings>
  /** Synchronous last-known effective settings (defaults before ready()). */
  snapshot(): VexelSettings
  applyPatch(
    patch: Record<string, unknown>
  ): Promise<{ ok: true; value: VexelSettings } | { ok: false; issues: SettingsIssue[] }>
  applyImport(
    raw: unknown
  ): Promise<
    | { ok: true; value: VexelSettings; diff: SettingsDiffEntry[] }
    | { ok: false; issues: SettingsIssue[] }
  >
  exportJson(): Promise<string>
  resetAll(): Promise<VexelSettings>
  /** Leaf paths currently pinned by managed policy. */
  managedPaths(): Promise<string[]>
  /**
   * Fires on local writes (sync) and cross-context changes (debounced). The
   * second argument is the previously-applied snapshot, so subscribers can
   * detect which section changed.
   */
  subscribe(cb: (settings: VexelSettings, previous: VexelSettings) => void): () => void
}

export function createSettingsController(ports?: SettingsControllerPorts): SettingsController {
  const chromeRoot = (
    globalThis as unknown as {
      chrome?: {
        storage?: { local?: StorageAreaLike; managed?: StorageAreaLike }
        onChanged?: {
          addListener?(cb: (changes: unknown, area: string) => void): void
          removeListener?(cb: (changes: unknown, area: string) => void): void
        }
      }
    }
  ).chrome
  const chromeApi = chromeRoot?.storage
  const area: StorageAreaPort =
    ports?.area ??
    (chromeApi?.local ? promisifyChromeArea(chromeApi.local, 'local') : memoryAreaPort())
  const managedArea: StorageAreaPort | undefined =
    ports?.managedArea ??
    (chromeApi?.managed ? promisifyChromeArea(chromeApi.managed, 'managed') : undefined)
  // M149: "Policy changes apply live." — the managed area is watched, so
  // an admin policy update re-runs the M4 overlay without a reload. Tests
  // inject a plain callback port.
  const managedWatch: ((cb: () => void) => () => void) | undefined =
    ports?.managedWatch ??
    (chromeRoot?.onChanged?.addListener === undefined
      ? undefined
      : (cb) => {
          const listener = (_changes: unknown, areaName: string): void => {
            if (areaName === 'managed') cb()
          }
          chromeRoot?.onChanged?.addListener?.(listener)
          return () => chromeRoot?.onChanged?.removeListener?.(listener)
        })
  const store: VersionedStore<VexelSettings> = defineStore(SETTINGS_STORE_DEF, {
    area,
    locks: defaultLockRunner(),
    now: ports?.now,
  })
  return buildController({ area, managedArea, managedWatch, now: ports?.now, store })
}

function buildController(ports: {
  area: StorageAreaPort
  managedArea?: StorageAreaPort
  managedWatch?: (cb: () => void) => () => void
  now?: () => number
  store: VersionedStore<VexelSettings>
}): SettingsController {
  const { managedArea, managedWatch, store } = ports
  let hydrated = false
  let current: VexelSettings = cloneSettings(DEFAULT_SETTINGS)
  let managedOverlay: Record<string, unknown> | null = null
  const subscribers = new Set<(settings: VexelSettings, previous: VexelSettings) => void>()

  function emitSettings(next: VexelSettings): void {
    if (JSON.stringify(next) === JSON.stringify(current)) return
    const previous = current
    current = next
    for (const cb of subscribers) {
      try {
        cb(next, previous)
      } catch {
        // One subscriber must never block the others (M2 dispose contract).
      }
    }
  }

  /**
   * Read the managed policy doc: `vexel:settings` in the managed area, keyed
   * by dotted leaf path. A missing/unreadable policy simply pins nothing.
   */
  async function readManagedOverlay(): Promise<Record<string, unknown> | null> {
    if (!managedArea) return managedOverlay
    try {
      const raw = await managedArea.get(SETTINGS_KEY)
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        return raw as Record<string, unknown>
      }
      return null
    } catch {
      return null
    }
  }

  function applyOverlay(
    base: VexelSettings,
    overlay: Record<string, unknown> | null
  ): VexelSettings {
    if (!overlay) return base
    return applyManagedOverlay(base, overlay).settings
  }

  /** Pull the stored doc (+ policy overlay) into the snapshot and notify. */
  async function refreshFromStore(next?: VexelSettings): Promise<VexelSettings> {
    const overlay = await readManagedOverlay()
    managedOverlay = overlay
    if (next) {
      const effective = applyOverlay(next, overlay)
      emitSettings(effective)
      return current
    }
    const res = await store.get()
    if (res.ok) emitSettings(applyOverlay(res.value, overlay))
    return current
  }

  return {
    async ready() {
      if (hydrated) return current
      hydrated = true
      // The facade answers get() with the typed fallback when the key is
      // absent — check raw presence to decide between "stored doc" and
      // "first boot on this profile" (seed from the v0.3.x legacy keys).
      let raw: unknown
      try {
        raw = await ports.area.get(SETTINGS_KEY)
      } catch {
        raw = undefined
      }
      if (raw !== undefined) {
        const stored = await store.get()
        if (stored.ok) {
          current = stored.value
        } else {
          // Corrupt/foreign value: fall back to defaults rather than seed
          // over it (a schema-mismatch is surfaced by the facade).
          current = cloneSettings(DEFAULT_SETTINGS)
        }
      } else {
        const seeded = await seedFromLegacy(ports.area, DEFAULT_SETTINGS)
        if (seeded) {
          const write = await store.set(seeded)
          if (write.ok) current = seeded
        }
      }
      await refreshFromStore(current)
      // Cross-context propagation (options page / popup / background).
      store.watch((next) => {
        void refreshFromStore(next)
      })
      // M149: a managed-policy change re-applies the overlay live.
      managedWatch?.(() => {
        void refreshFromStore()
      })
      return current
    },

    snapshot() {
      return current
    },

    async getEffective() {
      const res = await store.get()
      const overlay = await readManagedOverlay()
      managedOverlay = overlay
      return applyOverlay(res.ok ? res.value : current, overlay)
    },

    async applyPatch(patch) {
      const effective = await this.getEffective()
      const validated = validateSettingsPatch(effective, patch)
      if (!validated.ok) return validated
      const written = await store.set(validated.value)
      if (!written.ok) {
        return { ok: false, issues: [{ path: '', message: `storage error: ${written.code}` }] }
      }
      const overlay = await readManagedOverlay()
      managedOverlay = overlay
      emitSettings(applyOverlay(validated.value, overlay))
      return { ok: true, value: validated.value }
    },

    async applyImport(raw) {
      const effective = await this.getEffective()
      const validated = importSettings(effective, raw)
      if (!validated.ok) return validated
      const written = await store.set(validated.value)
      if (!written.ok) {
        return { ok: false, issues: [{ path: '', message: `storage error: ${written.code}` }] }
      }
      const overlay = await readManagedOverlay()
      managedOverlay = overlay
      emitSettings(applyOverlay(validated.value, overlay))
      return { ok: true, value: validated.value, diff: validated.diff }
    },

    async exportJson() {
      const res = await store.get()
      return JSON.stringify(res.ok ? res.value : current, null, 2)
    },

    async resetAll() {
      const written = await store.set(cloneSettings(DEFAULT_SETTINGS))
      if (!written.ok) {
        throw new Error(`reset failed: ${written.code}`)
      }
      const overlay = await readManagedOverlay()
      managedOverlay = overlay
      emitSettings(applyOverlay(DEFAULT_SETTINGS, overlay))
      return current
    },

    async managedPaths() {
      const overlay = await readManagedOverlay()
      if (!overlay) return []
      return applyManagedOverlay(current, overlay).pinned
    },

    subscribe(cb) {
      subscribers.add(cb)
      return () => subscribers.delete(cb)
    },
  }
}

/**
 * Legacy v0.3.x keys seed the doc once, then stay untouched (downgrade-safe).
 */
async function seedFromLegacy(
  area: StorageAreaPort,
  base: VexelSettings
): Promise<VexelSettings | null> {
  let found = false
  const next = cloneSettings(base)
  try {
    const locale = await area.get(STORAGE_KEYS.locale)
    if (typeof locale === 'string' && locale) {
      const normalized = normalizeSettingsLocale(locale)
      if (normalized) {
        next.general.language = normalized
        found = true
      }
    }
  } catch {
    // Unreadable area: the remaining seeds still apply.
  }
  try {
    const cacheFlag = await area.get('vexel:thread-cache-enabled')
    if (cacheFlag === true) {
      next.privacy.threadCacheOptIn = true
      found = true
    }
  } catch {
    // Unreadable area: the remaining seeds still apply.
  }
  try {
    const token = await area.get(STORAGE_KEYS.bridgeToken)
    if (typeof token === 'string' && token.length > 0) {
      next.bridge.pairingStatus = 'paired'
      found = true
    }
  } catch {
    // Unreadable area: the remaining seeds still apply.
  }
  return found ? next : null
}

function cloneSettings(value: VexelSettings): VexelSettings {
  return JSON.parse(JSON.stringify(value)) as VexelSettings
}

/**
 * Script-aware legacy-locale mapping for the settings seed — mirrors
 * `normalizeLocale` in i18n.ts (BUG-32) WITHOUT importing it: this module
 * must stay loadable under plain node (type stripping) for the bench and
 * examples, and i18n.ts pulls the compiled Lingui catalogs. The lockstep is
 * pinned by settings-store.test.ts against i18n's own matrix.
 */
export function normalizeSettingsLocale(raw: string): SettingsLocale | null {
  const l = raw.toLowerCase().replace('_', '-')
  if (l.startsWith('fr')) return 'fr'
  if (l.startsWith('es')) return 'es'
  if (l.startsWith('de')) return 'de'
  if (l.startsWith('it')) return 'it'
  if (l.startsWith('ru')) return 'ru'
  if (l.startsWith('tr')) return 'tr'
  if (l.startsWith('nl')) return 'nl'
  if (l.startsWith('pl')) return 'pl'
  if (l.startsWith('id')) return 'id'
  if (l.startsWith('vi')) return 'vi'
  if (l.startsWith('th')) return 'th'
  if (l.startsWith('ar')) return 'ar'
  if (l.startsWith('he') || l.startsWith('iw')) return 'he'
  if (l.startsWith('hi')) return 'hi'
  if (l.startsWith('uk')) return 'uk'
  if (l.startsWith('sv')) return 'sv'
  if (l.startsWith('cs')) return 'cs'
  if (l.endsWith('-pt')) return 'pt-PT' // M173: dedicated pt-PT catalog is first-class
  if (l.startsWith('pt')) return 'pt-BR'
  if (l.startsWith('ja')) return 'ja'
  if (l.startsWith('zh')) {
    if (/-hant|-tw|-hk|-mo\b/.test(l)) return 'zh-TW'
    return 'zh-CN'
  }
  if (l.startsWith('ko')) return 'ko'
  if (l.startsWith('en')) return 'en'
  return null
}

// ---------------------------------------------------------------------------
// Module-level live snapshot — the seam hot-path features read.
// ---------------------------------------------------------------------------

let active: SettingsController | null = null

/**
 * Activate the process-wide settings controller. `opts.ports` injects
 * in-memory storage ports (tests / examples); `opts.controller` injects a
 * pre-built controller.
 */
export function initLiveSettings(
  opts: { ports?: SettingsControllerPorts; controller?: SettingsController } = {}
): SettingsController {
  active = opts.controller ?? createSettingsController(opts.ports)
  void active.ready()
  return active
}

/** The active controller, creating (and readying) the default one on demand. */
export function getSettingsController(): SettingsController {
  if (!active) return initLiveSettings()
  return active
}

/** Synchronous snapshot for hot-path feature code — never throws. */
export function getSettingsSnapshot(): VexelSettings {
  return active?.snapshot() ?? DEFAULT_SETTINGS
}

/** Subscribe to live settings changes (fire on local writes + cross-context). */
export function subscribeToSettings(
  cb: (settings: VexelSettings, previous: VexelSettings) => void
): () => void {
  return getSettingsController().subscribe(cb)
}
