/**
 * M160 (milestones/M160.md) — the site-access permission flow.
 *
 *   "User-facing opt-in per site and permission prompts for new origins."
 *   "New origins require explicit permission."
 *
 * The executable half of the pure ledger (origin-permissions.ts): the
 * extension-page flow that carries the per-origin prompt
 * (`chrome.permissions.request` — optional host permissions, so the
 * default install stays dormant on every origin it does not already
 * match), persists the grant ledger under `vexel:site-access:v1` and
 * dynamically registers the M11 content loader for EXACTLY the granted
 * origin (`chrome.scripting.registerContentScripts` — the MV3 mechanism
 * that keeps content.js off ungranted pages). Revoke unwinds all three
 * steps in the reverse order.
 *
 * Ports, not chrome: every browser surface is an injected structural
 * port (the unit suite records fakes against it; the options page and
 * the boot gate wire the real chrome objects). The module NEVER throws —
 * every failure degrades to a not-granted outcome with a reason (the M7
 * degrade-don't-crash rule applied to the permission flow; a denial
 * writes nothing, the fail-closed direction).
 *
 * Storage note: `chrome.storage.local` IS available to content scripts
 * and extension pages, which is why the boot gate
 * (`isCurrentOriginGranted`) can read the ledger from the page side
 * before the adapter registry dispatches the generic fallback.
 */
import {
  grantedHosts,
  isOriginGranted,
  normalizeOriginHost,
  parseSiteAccessLedger,
  planGrantOrigin,
  planRevokeOrigin,
  SITE_ACCESS_HOSTS_KEY,
  SITE_ACCESS_SCHEMA,
  SITE_ACCESS_STORAGE_KEY,
  type OriginGrantV1,
  type SiteAccessLedgerV1,
  type SiteAccessVia,
} from './origin-permissions.ts'

// ---------------------------------------------------------------------------
// Ports — the injected browser surfaces (structural; the real chrome
// objects satisfy them)
// ---------------------------------------------------------------------------

export interface SiteAccessStoragePort {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
}

export interface SiteAccessPermissionsPort {
  request(origins: string[]): Promise<boolean>
  remove(origins: string[]): Promise<boolean>
  /** The browser-level truth the lost-ledger corroboration reads. */
  contains(origins: string[]): Promise<boolean>
}

export interface SiteAccessContentScriptEntry {
  id: string
  matches: string[]
  js: string[]
  runAt: 'document_start' | 'document_end' | 'document_idle'
}

export interface SiteAccessContentScriptsPort {
  register(entry: SiteAccessContentScriptEntry): Promise<void>
  unregister(id: string): Promise<void>
}

export interface SiteAccessPorts {
  storage: SiteAccessStoragePort
  permissions: SiteAccessPermissionsPort
  contentScripts: SiteAccessContentScriptsPort
  now?: () => number
}

// ---------------------------------------------------------------------------
// The flow
// ---------------------------------------------------------------------------

/** Why a request did not grant (the options-page surface shows the reason). */
export type SiteAccessDenialReason = 'invalid-origin' | 'permission-denied' | 'unavailable'

export interface SiteAccessOutcome {
  granted: boolean
  /** The exact normalized host ('' when the origin was invalid). */
  host: string
  reason?: SiteAccessDenialReason
}

/** The dynamic loader registration id for one granted host. */
function loaderIdFor(host: string): string {
  return 'vexel-loader-' + host
}

/** The requestable origin pattern for one host (scheme-agnostic). */
function originPatternFor(host: string): string {
  return '*://' + host + '/*'
}

/**
 * The permission flow over the injected ports. Every path is fail-closed:
 * an invalid origin is refused before the prompt, a denial writes
 * nothing, and a browser-level failure degrades to `unavailable`.
 */
export function createSiteAccess(ports: SiteAccessPorts) {
  const now = ports.now ?? (() => Date.now())

  async function readLedger(): Promise<SiteAccessLedgerV1> {
    const raw = await ports.storage.get(SITE_ACCESS_STORAGE_KEY)
    return parseSiteAccessLedger(raw) ?? { schema: SITE_ACCESS_SCHEMA, grants: [] }
  }

  return {
    /**
     * Request access for one origin: the per-origin prompt, then (grant
     * only) the ledger write + the loader registration for exactly that
     * origin. A denial persists NOTHING.
     */
    async requestAccess(href: string, via: SiteAccessVia = 'prompt'): Promise<SiteAccessOutcome> {
      const host = normalizeOriginHost(href)
      if (!host) return { granted: false, host: '', reason: 'invalid-origin' }
      let grantedByBrowser = false
      try {
        grantedByBrowser = await ports.permissions.request([originPatternFor(host)])
      } catch {
        return { granted: false, host, reason: 'unavailable' }
      }
      if (!grantedByBrowser) return { granted: false, host, reason: 'permission-denied' }
      const ledger = await readLedger()
      const plan = planGrantOrigin(ledger, href, now(), via)
      await ports.storage.set(SITE_ACCESS_STORAGE_KEY, plan.ledger)
      // The derived hosts index rides the same flow (the M11 loader
      // cannot parse the ledger — it consumes the flat array).
      await ports.storage.set(SITE_ACCESS_HOSTS_KEY, grantedHosts(plan.ledger))
      await ports.contentScripts.register({
        id: loaderIdFor(host),
        matches: [originPatternFor(host)],
        js: ['content.js'],
        runAt: 'document_start',
      })
      return { granted: true, host: plan.grant.host }
    },

    /**
     * Revoke one origin: the loader registration, the ledger entry and
     * the browser permission — reverse order, all best-effort (a lost
     * registration must not wedge the ledger unwind).
     */
    async revokeAccess(href: string): Promise<SiteAccessOutcome> {
      const host = normalizeOriginHost(href)
      if (!host) return { granted: false, host: '', reason: 'invalid-origin' }
      try {
        await ports.contentScripts.unregister(loaderIdFor(host))
      } catch {
        // The registration was already gone (extension reload): the
        // ledger + permission unwind below still runs.
      }
      const ledger = await readLedger()
      const plan = planRevokeOrigin(ledger, href)
      await ports.storage.set(SITE_ACCESS_STORAGE_KEY, plan.ledger)
      await ports.storage.set(SITE_ACCESS_HOSTS_KEY, grantedHosts(plan.ledger))
      try {
        await ports.permissions.remove([originPatternFor(host)])
      } catch {
        // The browser permission was already gone: the ledger stands as
        // the source of truth for the boot gate.
      }
      return { granted: false, host, reason: plan.removed ? undefined : 'invalid-origin' }
    },

    /**
     * The grant check: the ledger first (the source of truth), the
     * browser permission as the corroboration when the ledger lost the
     * entry (storage cleared, extension reinstalled) — the user's grant
     * stands until revoked.
     */
    async isAccessGranted(href: string): Promise<boolean> {
      const host = normalizeOriginHost(href)
      if (!host) return false
      const ledger = await readLedger()
      if (isOriginGranted(ledger, href)) return true
      try {
        return await ports.permissions.contains([originPatternFor(host)])
      } catch {
        return false
      }
    },

    /** The grants for the options-page surface (oldest first). */
    async listAccess(): Promise<OriginGrantV1[]> {
      return (await readLedger()).grants
    },
  }
}

// ---------------------------------------------------------------------------
// The chrome-backed boot gate (content-script side)
// ---------------------------------------------------------------------------

/**
 * Read the granted hosts from chrome.storage.local (the loader's boot
 * gate input and the registry's `originGranted` wiring in boot.ts). The
 * FLAT hosts index (`vexel:site-access-hosts:v1`) is the input — the
 * same key the M11 content loader reads, so both gates answer identically.
 * The array is validated before trusting it (shape, string hosts, cap).
 * Answers [] when chrome is unavailable (bare environment: tests, the
 * import-safety contract) or the read fails — fail-closed dormant.
 */
export async function readGrantedHosts(): Promise<string[]> {
  const storage = (
    globalThis as unknown as { chrome?: { storage?: { local?: SiteAccessStoragePort } } }
  ).chrome?.storage?.local
  if (!storage) return []
  try {
    const raw = await storage.get(SITE_ACCESS_HOSTS_KEY)
    const bag = (raw ?? {}) as Record<string, unknown>
    const hosts: unknown = bag[SITE_ACCESS_HOSTS_KEY]
    if (!Array.isArray(hosts)) return []
    return hosts
      .filter((host): host is string => typeof host === 'string' && host.length > 0)
      .slice(0, 64)
  } catch {
    return []
  }
}

/**
 * The boot-gate verdict for the CURRENT page: exact-host ledger check.
 * The known adapter hosts never consult this (the loader's static table
 * owns them) — this seam is the granted-unknown-origin path only.
 */
export async function isCurrentOriginGranted(href?: string): Promise<boolean> {
  const raw = href ?? (typeof window !== 'undefined' ? (window.location?.href ?? '') : '')
  const host = normalizeOriginHost(raw)
  if (!host) return false
  const hosts = await readGrantedHosts()
  return hosts.includes(host)
}

export { SITE_ACCESS_STORAGE_KEY }
