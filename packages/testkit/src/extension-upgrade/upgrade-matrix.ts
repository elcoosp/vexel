/**
 * M12 (milestones/M12.md) — the extension-storage upgrade matrix.
 *
 * Scope line pinned here (quoted verbatim):
 *   "Run the upgrade matrix: v0.3.0 and v0.3.2 profiles → v0.4.0
 *    (settings, recents, onboarding, thread cache)."
 * Acceptance criterion pinned here (quoted verbatim):
 *   - "Upgrade tests green for all supported prior versions."
 *
 * The harness runs the REAL `createVexelStores` wiring — the same factory
 * `boot.ts`, the popup, the side panel and the options page use — over the
 * historical v0.3.x fixture profiles and reports one typed verdict per
 * (profile, domain). Never throws; failures are rows (the M104 matrix
 * discipline, mirrored for the extension's chrome.storage era).
 *
 * Era fidelity (derived from `docs/audits/m0-ledger.md` and the v0.3.0
 * sources at the plan-import commit, not invented):
 * - v0.3.0 wrote the locale override, the onboarding flag and the preview
 *   cache into `chrome.storage.local`, kept recents + a locale mirror in
 *   the PAGE's `localStorage` (SEC-10), and stored the bridge pairing
 *   secret under `bridgeToken`.
 * - v0.3.2 (M0.2) moved recents into `chrome.storage.local` (PRIV-02),
 *   single-sourced the locale (PRIV-02) and made the cache opt-in with a
 *   TTL (SEC-14); its entries were still plaintext until the M20 envelope.
 * - The M20 migration deliberately DISCARDS plaintext cache payloads
 *   ("privacy at rest beats cache continuity") — the matrix reports that
 *   as `discarded-by-policy`, never as silent data loss.
 * - The v0.3.0 page-origin recents are unreachable by construction: after
 *   SEC-10 no extension context touches page `localStorage`, so the
 *   honest upgrade verdict is the documented `page-origin-unreachable`
 *   row (accepted loss, recorded in the PRIV-01 inventory).
 */
import {
  createVexelStores,
  STORAGE_KEYS,
  type VexelStores,
} from '../../../extension/src/storage/namespaces.ts'
import {
  memoryLockRunner,
  type StorageAreaLike,
  type StorageResult,
} from '../../../extension/src/storage/store.ts'

/** One released v0.3.x era (plus the corrupt-profile contract). */
export interface ExtensionUpgradeProfile {
  id: 'v0.3.0' | 'v0.3.2' | 'corrupt-entries'
  /** Why this era exists (the released state it models). */
  label: string
  /** The `chrome.storage.local` dump exactly as the era wrote it. */
  local: Record<string, unknown>
  /**
   * Page-origin `localStorage` values (google.com origin, raw strings) the
   * v0.3.x content script wrote — modeled so the matrix can report the
   * honest `page-origin-unreachable` verdict instead of inventing data.
   */
  pageOrigin?: Record<string, string>
}

/** The upgrade domains the matrix runs — the four M12 domains + the token. */
export const EXTENSION_UPGRADE_DOMAINS = [
  'settings.locale',
  'settings.onboarded',
  'recents.recentFiles',
  'cache.threadCache',
  'secretsRef.bridgeToken',
] as const

export type UpgradeDomain = (typeof EXTENSION_UPGRADE_DOMAINS)[number]

/**
 * One typed upgrade verdict. `ok` carries the post-migration value; the two
 * documented-loss verdicts cite the finding that pinned the behavior; a
 * `schema-mismatch` is the M3 typed refusal; `error` is a crash (must stay
 * zero — the matrix never throws).
 */
export type UpgradeVerdict =
  | { kind: 'ok'; value: unknown }
  | { kind: 'discarded-by-policy'; droppedEntries: number; value: unknown; policy: string }
  | { kind: 'page-origin-unreachable'; keys: string[]; policy: string }
  | { kind: 'schema-mismatch' }
  | { kind: 'error'; message: string }

export interface UpgradeMatrixRow {
  profile: string
  domain: UpgradeDomain
  verdict: UpgradeVerdict
}

export interface UpgradeMatrixReport {
  rows: UpgradeMatrixRow[]
  /** Rows whose store call threw (must always be 0 — never throws). */
  failed: number
}

const M20_DISCARD_POLICY =
  'M20 (SEC-14/PRIV-01): plaintext prompt/answer cache payloads are never ' +
  'carried into the versioned envelope — privacy at rest beats cache ' +
  'continuity; the next write re-encrypts fresh bytes.'

const SEC10_UNREACHABLE_POLICY =
  'SEC-10/PRIV-02: the v0.3.0 recents (and the locale mirror) lived in the ' +
  "page's origin localStorage (google.com), which no current extension " +
  'context can read — accepted loss, recorded in the PRIV-01 inventory.'

/** v0.3.0: cache entries were the plaintext `CachedTurnSnapshot` shape. */
const v030CacheEntry = (turnCount: number, updatedAt: number) => ({
  prompt: 'Explain this repo layout',
  answerMarkdown: 'The repo follows a layered layout:\n\n- `src/` — code',
  turnCount,
  updatedAt,
})

/** v0.3.0-era state: chrome.storage.local + page-origin localStorage. */
const V030: ExtensionUpgradeProfile = {
  id: 'v0.3.0',
  label:
    'v0.3.0 as released: locale/onboarding/cache in chrome.storage, recents page-origin (SEC-10)',
  local: {
    [STORAGE_KEYS.locale]: 'de',
    [STORAGE_KEYS.onboarded]: false,
    [STORAGE_KEYS.threadCache]: {
      'q:demo': v030CacheEntry(2, 1733400000000),
      'q:follow-up': v030CacheEntry(1, 1733400100000),
    },
    bridgeToken: '3f9a1c77e2d54b08a6c1f0d3b7e29a41c5d80f62',
  },
  pageOrigin: {
    [STORAGE_KEYS.recentFiles]: JSON.stringify([
      { name: 'app.ts', relPath: 'src/app.ts', isDir: false },
      { name: 'README.md', relPath: 'README.md', isDir: false },
    ]),
    [STORAGE_KEYS.locale]: 'de',
  },
}

/** v0.3.2-era state (M0.2): recents in chrome.storage, cache opt-in era. */
const V032: ExtensionUpgradeProfile = {
  id: 'v0.3.2',
  label: 'v0.3.2 as released: M0.2 hardening — recents in chrome.storage, locale single-sourced',
  local: {
    [STORAGE_KEYS.locale]: 'fr',
    [STORAGE_KEYS.onboarded]: true,
    [STORAGE_KEYS.recentFiles]: [
      { name: 'app.ts', relPath: 'src/app.ts', isDir: false },
      { name: 'store.ts', relPath: 'src/storage/store.ts', isDir: false },
      { name: 'skills', relPath: 'docs/skills', isDir: true },
    ],
    [STORAGE_KEYS.threadCache]: {
      'q:demo': v030CacheEntry(2, 1734000000000),
      'q:opt-in-era': v030CacheEntry(1, 1734000100000),
    },
    bridgeToken: 'a'.repeat(40),
  },
}

/** The corrupt-profile contract: typed refusals, never crashes. */
const CORRUPT: ExtensionUpgradeProfile = {
  id: 'corrupt-entries',
  label: 'corrupt profile: every domain holds a wrong-shaped value',
  local: {
    [STORAGE_KEYS.locale]: 4711,
    [STORAGE_KEYS.onboarded]: 'yes',
    [STORAGE_KEYS.recentFiles]: 'garbage',
    [STORAGE_KEYS.threadCache]: 42,
    bridgeToken: { stolen: true },
  },
}

export const EXTENSION_UPGRADE_PROFILES: readonly ExtensionUpgradeProfile[] = [V030, V032, CORRUPT]

/**
 * A chrome-shaped `StorageAreaLike` over a dump object — the same shape
 * `promisifyChromeArea` adapts in the browser. Reads and writes mutate the
 * caller's dump so a harness can inspect exactly what was stored.
 */
function areaFromDump(dump: Record<string, unknown>): StorageAreaLike {
  return {
    get(keys, cb) {
      const names = Array.isArray(keys) ? keys : keys === null ? Object.keys(dump) : [keys]
      const items: Record<string, unknown> = {}
      for (const name of names) if (name in dump) items[name] = dump[name]
      cb(items)
    },
    set(items, cb) {
      Object.assign(dump, items)
      cb?.()
    },
    remove(keys, cb) {
      for (const name of Array.isArray(keys) ? keys : [keys]) delete dump[name]
      cb?.()
    },
  }
}

const isRecord = (raw: unknown): raw is Record<string, unknown> =>
  !!raw && typeof raw === 'object' && !Array.isArray(raw)

/** The raw pre-upgrade value for a domain key (undefined when absent). */
function rawFor(profile: ExtensionUpgradeProfile, domain: UpgradeDomain): unknown {
  const keyByDomain: Record<UpgradeDomain, string> = {
    'settings.locale': STORAGE_KEYS.locale,
    'settings.onboarded': STORAGE_KEYS.onboarded,
    'recents.recentFiles': STORAGE_KEYS.recentFiles,
    'cache.threadCache': STORAGE_KEYS.threadCache,
    'secretsRef.bridgeToken': 'bridgeToken',
  }
  return profile.local[keyByDomain[domain]]
}

/**
 * The real store handle for a domain, off the REAL `createVexelStores`
 * wiring (the aggregate every extension context boots through).
 */
async function readDomain(
  stores: VexelStores,
  domain: UpgradeDomain
): Promise<StorageResult<unknown>> {
  switch (domain) {
    case 'settings.locale':
      return stores.settings.locale.get()
    case 'settings.onboarded':
      return stores.settings.onboarded.get()
    case 'recents.recentFiles':
      return stores.recents.recentFiles.get()
    case 'cache.threadCache':
      return stores.cache.threadCache.get()
    case 'secretsRef.bridgeToken':
      return stores.secretsRef.bridgeToken.get()
  }
}

/**
 * Run the real upgrade path for one (profile, domain) pair and report the
 * typed verdict. Never throws — a throw becomes an `error` row.
 */
async function runCell(
  profile: ExtensionUpgradeProfile,
  domain: UpgradeDomain
): Promise<UpgradeMatrixRow> {
  try {
    // The page-origin recents never reach chrome.storage: report the
    // documented unreachable verdict instead of an invented empty.
    if (domain === 'recents.recentFiles' && rawFor(profile, domain) === undefined) {
      const pageKeys = profile.pageOrigin ? Object.keys(profile.pageOrigin) : []
      if (pageKeys.includes(STORAGE_KEYS.recentFiles)) {
        return {
          profile: profile.id,
          domain,
          verdict: {
            kind: 'page-origin-unreachable',
            keys: pageKeys,
            policy: SEC10_UNREACHABLE_POLICY,
          },
        }
      }
    }

    const raw = rawFor(profile, domain)
    const dump: Record<string, unknown> = { ...profile.local }
    const stores = createVexelStores({
      local: areaFromDump(dump),
      locks: memoryLockRunner(),
    })
    const result = await readDomain(stores, domain)

    if (result.ok) {
      // The cache's plaintext payloads are discarded by policy (M20): an
      // era profile that HAD cache entries upgrades to the empty envelope.
      if (domain === 'cache.threadCache' && raw !== undefined) {
        const dropped = isRecord(raw) ? Object.keys(raw).length : 1
        return {
          profile: profile.id,
          domain,
          verdict: {
            kind: 'discarded-by-policy',
            droppedEntries: dropped,
            value: result.value,
            policy: M20_DISCARD_POLICY,
          },
        }
      }
      return { profile: profile.id, domain, verdict: { kind: 'ok', value: result.value } }
    }
    // M3: every non-ok verdict is the typed schema-mismatch refusal.
    return { profile: profile.id, domain, verdict: { kind: 'schema-mismatch' } }
  } catch (err) {
    return {
      profile: profile.id,
      domain,
      verdict: { kind: 'error', message: err instanceof Error ? err.message : String(err) },
    }
  }
}

export interface UpgradeMatrixOptions {
  /** Subset of profiles to run (default: all). Order stays canonical. */
  profiles?: readonly ExtensionUpgradeProfile[]
}

/**
 * Run the full matrix: one row per (profile, domain), deterministic order
 * (profile-major, domain-minor), never throws.
 */
export async function runExtensionUpgradeMatrix(
  opts?: UpgradeMatrixOptions
): Promise<UpgradeMatrixReport> {
  const rows: UpgradeMatrixRow[] = []
  const profiles = opts?.profiles ?? EXTENSION_UPGRADE_PROFILES
  for (const profile of profiles) {
    for (const domain of EXTENSION_UPGRADE_DOMAINS) {
      rows.push(await runCell(profile, domain))
    }
  }
  return { rows, failed: rows.filter((r) => r.verdict.kind === 'error').length }
}
