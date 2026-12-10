/**
 * M160 (milestones/M160.md) — the origin permission ledger (pure seam).
 *
 *   "New origins require explicit permission."
 *
 * The decision table behind the M160 permission flow: a host-keyed ledger
 * of explicit grants, persisted under `vexel:site-access:v1` (the storage
 * shape site-access.ts wires to chrome.storage.local). Pure logic only —
 * no chrome.*, no DOM (the prompt-history/thread-library discipline) — so
 * the tests pin the whole table and both consumers (the boot gate, the
 * options-page surface) share one seam.
 *
 * Fail-closed by construction:
 * - `parseSiteAccessLedger` answers null for ANY shape that is not
 *   exactly the schema (hostile storage payloads never become grants);
 * - `normalizeOriginHost` answers null for non-URLs;
 * - the ledger caps at 64 grants (oldest roll off — a runaway options
 *   loop cannot grow storage unbounded, the M3 cap discipline);
 * - grants are exact-host matches (a grant for `forum.example.org` never
 *   covers `cdn.forum.example.org` — the same no-substring rule as the
 *   adapter host table).
 */

export const SITE_ACCESS_SCHEMA = 'vexel.site-access/v1'

/** The storage key the site-access envelope lives under. */
export const SITE_ACCESS_STORAGE_KEY = 'vexel:site-access:v1'

/**
 * The derived hosts index the site-access flow writes ALONGSIDE the
 * ledger: a plain `string[]` of granted hosts under its own key. The M11
 * content loader is a classic script with ZERO imports (the diet
 * contract) — it cannot import `parseSiteAccessLedger`, so it consumes
 * this flat index instead; site-access.ts keeps index and ledger in sync
 * within one flow (the ledger stays the audit source, the index the boot
 * gate's input). The loader validates the array's shape before trusting
 * it (the same fail-closed read).
 */
export const SITE_ACCESS_HOSTS_KEY = 'vexel:site-access-hosts:v1'

/** How the grant was obtained (the options-page surface or a prompt). */
export type SiteAccessVia = 'options' | 'prompt'

export interface OriginGrantV1 {
  /** The exact granted host (no scheme, no port, no path). */
  host: string
  /** Epoch millis of the grant. */
  grantedAt: number
  via: SiteAccessVia
}

export interface SiteAccessLedgerV1 {
  schema: typeof SITE_ACCESS_SCHEMA
  grants: OriginGrantV1[]
}

/** The ledger capacity (oldest grants roll off past this). */
export const SITE_ACCESS_MAX_GRANTS = 64

/** Host length cap (a hostile payload cannot smuggle a 1 MB "host"). */
const HOST_LENGTH_MAX = 253

/**
 * Normalize a page URL to its exact host (lowercase, no port — the ledger
 * is scheme-agnostic so an http/https move keeps the grant; the PORT is
 * dropped for the same reason: a localhost dev port is still the user's
 * host). Non-URLs answer null.
 */
export function normalizeOriginHost(href: string): string | null {
  if (!href) return null
  try {
    const host = new URL(href).hostname.toLowerCase()
    if (!host || host.length > HOST_LENGTH_MAX) return null
    return host
  } catch {
    return null
  }
}

/**
 * Parse a stored envelope fail-closed: null for anything that is not the
 * exact schema with well-formed grants (duplicate hosts and overflow are
 * repaired here, not trusted).
 */
export function parseSiteAccessLedger(raw: unknown): SiteAccessLedgerV1 | null {
  if (!raw || typeof raw !== 'object') return null
  const candidate = raw as { schema?: unknown; grants?: unknown }
  if (candidate.schema !== SITE_ACCESS_SCHEMA) return null
  if (!Array.isArray(candidate.grants)) return null
  const grants: OriginGrantV1[] = []
  const seen = new Set<string>()
  for (const entry of candidate.grants) {
    if (!entry || typeof entry !== 'object') return null
    const grant = entry as { host?: unknown; grantedAt?: unknown; via?: unknown }
    if (typeof grant.host !== 'string' || typeof grant.grantedAt !== 'number') return null
    if (!Number.isFinite(grant.grantedAt) || grant.grantedAt < 0) return null
    if (grant.via !== 'options' && grant.via !== 'prompt') return null
    if (grant.host.length === 0 || grant.host.length > HOST_LENGTH_MAX) return null
    if (seen.has(grant.host)) continue
    seen.add(grant.host)
    grants.push({ host: grant.host, grantedAt: grant.grantedAt, via: grant.via })
  }
  return { schema: SITE_ACCESS_SCHEMA, grants }
}

/** The exact-host grant check (subdomains are NEVER covered). */
export function isOriginGranted(ledger: SiteAccessLedgerV1, href: string): boolean {
  const host = normalizeOriginHost(href)
  if (!host) return false
  return ledger.grants.some((grant) => grant.host === host)
}

export interface GrantPlan {
  /** The ledger to persist (unchanged when the grant was a duplicate). */
  ledger: SiteAccessLedgerV1
  /** The grant as planned (the duplicate case answers the EXISTING one). */
  grant: OriginGrantV1
  duplicate: boolean
}

/**
 * Plan a grant: dedupe by host (the existing grant stands — re-granting
 * never resets the timestamp, so the audit trail keeps the first grant)
 * and roll the oldest grant off past the cap.
 */
export function planGrantOrigin(
  ledger: SiteAccessLedgerV1,
  href: string,
  now: number,
  via: SiteAccessVia
): GrantPlan {
  const host = normalizeOriginHost(href)
  const existing = host ? ledger.grants.find((grant) => grant.host === host) : undefined
  if (host && existing) {
    return { ledger, grant: existing, duplicate: true }
  }
  if (!host) {
    // A non-URL href cannot be granted: the plan answers a no-op ledger
    // with a sentinel grant the caller persists nowhere (host is '' and
    // `isOriginGranted` can never match it).
    return { ledger, grant: { host: '', grantedAt: now, via }, duplicate: false }
  }
  const grant: OriginGrantV1 = { host, grantedAt: now, via }
  const grants = [...ledger.grants, grant]
  while (grants.length > SITE_ACCESS_MAX_GRANTS) {
    grants.shift()
  }
  return { ledger: { schema: SITE_ACCESS_SCHEMA, grants }, grant, duplicate: false }
}

export interface RevokePlan {
  ledger: SiteAccessLedgerV1
  removed: boolean
}

/** Plan a revoke: exact-host removal, no-op when the host was ungranted. */
export function planRevokeOrigin(ledger: SiteAccessLedgerV1, href: string): RevokePlan {
  const host = normalizeOriginHost(href)
  if (!host) return { ledger, removed: false }
  const grants = ledger.grants.filter((grant) => grant.host !== host)
  const removed = grants.length !== ledger.grants.length
  return { ledger: { schema: SITE_ACCESS_SCHEMA, grants }, removed }
}

/** The granted hosts (the loader's boot-gate input). */
export function grantedHosts(ledger: SiteAccessLedgerV1): string[] {
  return ledger.grants.map((grant) => grant.host)
}
