/**
 * core/skill-registry — the M90 skills registry client v2 (pure half).
 *
 * M90 (milestones/M90.md) scope, quoted verbatim:
 *   - "Registry abstraction and config."
 *   - "Search with ranking (installs, recency, verification) and filters."
 *   - "Verified publishers via signed manifests (sigstore/minisign) and
 *     badge UI."
 *   - "Offline cache with ETag."
 *   - "Error surfaces distinguishing offline/rate-limited/empty (fixing
 *     swallowed errors)."
 *
 * Plan acceptance criteria pinned here (quoted verbatim):
 *   - "Offline search returns cached results with a badge." — a source
 *     that errors serves its cache entry and the outcome names the source
 *     in `fromCache` (the palette's badge) alongside the specific
 *     degradation. The stale-while-revalidate shape follows the M24
 *     palette cache.
 *   - "Unsigned results are clearly labeled." — items under a valid
 *     publisher manifest answer `verification: 'verified'`; everything
 *     else is `'unsigned'`; a manifest whose signature fails labels its
 *     items `'invalid'` AND degrades the search with the reason — never
 *     silently trusted, never silently dropped.
 *   - "Errors are specific, never an empty list." — structural: a search
 *     that returns zero items ALWAYS carries a named per-source
 *     degradation (OFFLINE / RATE_LIMITED / EMPTY), so "no results" is
 *     never mistaken for a healthy empty answer (BUG-35's
 *     swallowed errors stay fixed).
 *
 * Design decisions (ADR 0082): the registry abstraction is a pure
 * orchestrator over an injected fetch port — the core never touches
 * network, clock or storage; the bridge (packages/bridge) executes the
 * port with real HTTP, the persistent ETag cache and the environment
 * config. Publisher manifests ride the M15 bridge-auth crypto
 * (HMAC-SHA256 over a canonical string with key ids) — the plan's
 * sigstore/minisign mention becomes the same trust SHAPE with zero new
 * dependencies and the same rotation model the pairing wire ships.
 * Ranking is deterministic (verification, installs, recency, name) with
 * the config's source priority as the stable pre-sort, so equal
 * candidates from a first-priority registry win.
 *
 * Pure orchestration only: no `node:` imports, no DOM, no process — the
 * clock, the cache and the fetch port are injected.
 */

import { importHmacKey, signBridgeRequest, verifyBridgeSignature } from './bridge-auth.ts'

// ---------------------------------------------------------------------------
// The config — "Registry abstraction and config."
// ---------------------------------------------------------------------------

export const SKILL_REGISTRY_KINDS = ['skills-sh', 'github-topics', 'git', 'local'] as const

export type SkillRegistryKind = (typeof SKILL_REGISTRY_KINDS)[number]

/** One configured registry source. Lower `priority` merges first. */
export interface SkillRegistrySource {
  /** Stable slug used as the cache key and the degradation subject. */
  readonly id: string
  readonly kind: SkillRegistryKind
  /** Base URL for the remote kinds; a path for `local`. */
  readonly url: string
  readonly priority: number
}

export interface SkillRegistryConfig {
  readonly sources: readonly SkillRegistrySource[]
}

export type SkillRegistryConfigParse =
  | { readonly ok: true; readonly config: SkillRegistryConfig }
  | { readonly ok: false; readonly reason: string }

const SOURCE_ID_RE = /^[a-z0-9][a-z0-9-]*$/
const REMOTE_KINDS: readonly SkillRegistryKind[] = ['skills-sh', 'github-topics', 'git']

/**
 * Parse the multi-registry config, fail-closed: kinds must be known,
 * remote sources need a URL, ids are kebab slugs and unique. An absent or
 * malformed `sources` array is a config error, never an empty registry.
 */
export function parseSkillRegistryConfig(input: unknown): SkillRegistryConfigParse {
  const sourcesRaw =
    typeof input === 'object' &&
    input !== null &&
    Array.isArray((input as { sources?: unknown }).sources)
      ? (input as { sources: unknown[] }).sources
      : undefined
  if (sourcesRaw === undefined) {
    return { ok: false, reason: 'registry config must be an object with a sources array' }
  }
  const sources: SkillRegistrySource[] = []
  const seen = new Set<string>()
  for (const [index, raw] of sourcesRaw.entries()) {
    if (typeof raw !== 'object' || raw === null) {
      return { ok: false, reason: 'source ' + String(index) + ' must be an object' }
    }
    const rec = raw as Record<string, unknown>
    const id = typeof rec['id'] === 'string' ? rec['id'] : ''
    if (!SOURCE_ID_RE.test(id)) {
      return {
        ok: false,
        reason:
          'source ' + String(index) + ' needs a kebab id ([a-z0-9-]) — got: ' + JSON.stringify(id),
      }
    }
    const kind = rec['kind']
    if (typeof kind !== 'string' || !(SKILL_REGISTRY_KINDS as readonly string[]).includes(kind)) {
      return {
        ok: false,
        reason:
          'source ' +
          id +
          ' has an unknown kind — expected one of ' +
          SKILL_REGISTRY_KINDS.join(', ') +
          ' — got: ' +
          JSON.stringify(kind),
      }
    }
    const url = typeof rec['url'] === 'string' ? rec['url'].trim() : ''
    if (url === '') {
      return { ok: false, reason: 'source ' + id + ' (' + kind + ') needs a url' }
    }
    if (REMOTE_KINDS.includes(kind as SkillRegistryKind) && !/^https?:\/\//.test(url)) {
      return { ok: false, reason: 'source ' + id + ' (' + kind + ') needs an http(s) url' }
    }
    const priority = rec['priority']
    if (typeof priority !== 'number' || !Number.isInteger(priority)) {
      return { ok: false, reason: 'source ' + id + ' needs an integer priority' }
    }
    if (seen.has(id)) {
      return { ok: false, reason: 'duplicate source id: ' + id }
    }
    seen.add(id)
    sources.push({ id, kind: kind as SkillRegistryKind, url, priority })
  }
  if (sources.length === 0) {
    return { ok: false, reason: 'registry config lists no sources' }
  }
  return { ok: true, config: { sources } }
}

// ---------------------------------------------------------------------------
// The items and the ranking — installs, recency, verification
// ---------------------------------------------------------------------------

export type SkillVerification = 'verified' | 'unsigned' | 'invalid'

/** One skill listing as a registry returns it (no provenance yet). */
export interface SkillRegistryItemDraft {
  readonly id: string
  readonly name: string
  readonly repo?: string
  readonly description: string
  readonly installs: number
  /** ISO date the registry reports (recency ranking). */
  readonly updatedAt?: string
  readonly publisher?: string
}

/** One ranked, provenance-stamped result the badge UI renders. */
export interface SkillRegistryItem extends SkillRegistryItemDraft {
  readonly sourceId: string
  readonly verification: SkillVerification
}

const VERIFICATION_RANK: Record<SkillVerification, number> = {
  verified: 0,
  unsigned: 1,
  invalid: 2,
}

/**
 * Rank a merged result list: verified publishers first, then installs
 * (descending), then recency (ISO dates sort lexically; unknown recency
 * last), then name (ascending). Deterministic — the caller pre-sorts by
 * source priority and the sort is stable.
 */
export function rankSkillRegistryResults(items: readonly SkillRegistryItem[]): SkillRegistryItem[] {
  return [...items].sort((a, b) => {
    const rank = VERIFICATION_RANK[a.verification] - VERIFICATION_RANK[b.verification]
    if (rank !== 0) return rank
    if (a.installs !== b.installs) return b.installs - a.installs
    const aAt = a.updatedAt ?? ''
    const bAt = b.updatedAt ?? ''
    if (aAt !== bAt) return bAt.localeCompare(aAt)
    return a.name.localeCompare(b.name)
  })
}

/** Keep one publisher's rows (the registry search's filter input). */
export function filterRegistryResults(
  items: readonly SkillRegistryItem[],
  publisher: string
): SkillRegistryItem[] {
  return items.filter((item) => item.publisher === publisher)
}

// ---------------------------------------------------------------------------
// The publisher manifests — "Verified publishers via signed manifests"
// ---------------------------------------------------------------------------

export const SKILL_PUBLISHER_MANIFEST_VERSION = 1
export const SKILL_PUBLISHER_ALGORITHM = 'hmac-sha256'

/** One trusted publisher key (the key-id rotation model of M15). */
export interface RegistryPublisherKey {
  readonly keyId: string
  readonly material: Uint8Array
}

export interface SkillPublisherManifest {
  readonly version: number
  readonly publisher: string
  readonly keyId: string
  readonly algorithm: 'hmac-sha256'
  /** b64url HMAC-SHA256 over the canonical manifest string. */
  readonly signature: string
}

/** The exact string the manifest HMAC covers (the M15 canonical shape). */
export function canonicalPublisherString(
  publisher: string,
  keyId: string,
  algorithm: string
): string {
  return [String(SKILL_PUBLISHER_MANIFEST_VERSION), publisher, keyId, algorithm].join('\n')
}

/** Sign one publisher manifest (the registry-side helper and the vectors). */
export async function signSkillPublisherManifest(
  publisher: string,
  keyId: string,
  material: Uint8Array
): Promise<SkillPublisherManifest> {
  const key = await importHmacKey(material)
  const signature = await signBridgeRequest(
    key,
    canonicalPublisherString(publisher, keyId, SKILL_PUBLISHER_ALGORITHM)
  )
  return {
    version: SKILL_PUBLISHER_MANIFEST_VERSION,
    publisher,
    keyId,
    algorithm: SKILL_PUBLISHER_ALGORITHM,
    signature,
  }
}

export type PublisherManifestVerdict =
  | { readonly ok: true; readonly publisher: string }
  | {
      readonly ok: false
      readonly reason: 'MALFORMED' | 'BAD_ALGORITHM' | 'UNKNOWN_KEY' | 'BAD_SIGNATURE'
    }

/**
 * Verify a publisher manifest against the trusted keys: malformed
 * envelopes refuse MALFORMED, foreign algorithms BAD_ALGORITHM, keys not
 * in the trust set UNKNOWN_KEY, and a failing HMAC BAD_SIGNATURE. A
 * source shipping NO manifest is not a verification failure — it is the
 * unsigned state the results are labeled with.
 */
export async function verifyPublisherManifest(
  manifest: unknown,
  keys: readonly RegistryPublisherKey[]
): Promise<PublisherManifestVerdict> {
  if (typeof manifest !== 'object' || manifest === null) {
    return { ok: false, reason: 'MALFORMED' }
  }
  const rec = manifest as Record<string, unknown>
  const publisher = rec['publisher']
  const keyId = rec['keyId']
  const algorithm = rec['algorithm']
  const signature = rec['signature']
  const version = rec['version']
  if (
    typeof publisher !== 'string' ||
    publisher === '' ||
    typeof keyId !== 'string' ||
    keyId === '' ||
    typeof algorithm !== 'string' ||
    typeof signature !== 'string' ||
    signature === '' ||
    version !== SKILL_PUBLISHER_MANIFEST_VERSION
  ) {
    return { ok: false, reason: 'MALFORMED' }
  }
  if (algorithm !== SKILL_PUBLISHER_ALGORITHM) {
    return { ok: false, reason: 'BAD_ALGORITHM' }
  }
  const key = keys.find((k) => k.keyId === keyId)
  if (key === undefined) {
    return { ok: false, reason: 'UNKNOWN_KEY' }
  }
  const hmacKey = await importHmacKey(key.material)
  const ok = await verifyBridgeSignature(
    hmacKey,
    canonicalPublisherString(publisher, keyId, algorithm),
    signature
  )
  return ok ? { ok: true, publisher } : { ok: false, reason: 'BAD_SIGNATURE' }
}

// ---------------------------------------------------------------------------
// The cache — "Offline cache with ETag."
// ---------------------------------------------------------------------------

/** The fresh window a cache entry serves without touching the network. */
export const REGISTRY_FRESH_TTL_MS = 5 * 60_000

export interface SkillRegistryCacheEntry {
  readonly sourceId: string
  /** The ETag the source answered with (null — the source sends none). */
  readonly etag: string | null
  readonly fetchedAt: number
  readonly items: readonly SkillRegistryItem[]
}

export type RegistryFetchDecision =
  | { readonly action: 'fresh' }
  | { readonly action: 'revalidate' }
  | { readonly action: 'fetch' }

/**
 * The pure revalidation decision for one source's cache entry: fresh
 * inside the TTL, a conditional revalidation when stale WITH an etag, a
 * full fetch otherwise. The bridge executes it as real HTTP
 * (If-None-Match → 304).
 */
export function planRegistryFetch(
  cache: SkillRegistryCacheEntry | null,
  now: number
): RegistryFetchDecision {
  if (cache === null) return { action: 'fetch' }
  if (now - cache.fetchedAt < REGISTRY_FRESH_TTL_MS) return { action: 'fresh' }
  if (cache.etag !== null) return { action: 'revalidate' }
  return { action: 'fetch' }
}

// ---------------------------------------------------------------------------
// The errors — "Error surfaces distinguishing offline/rate-limited/empty"
// ---------------------------------------------------------------------------

export type RegistryErrorCode =
  | 'OFFLINE'
  | 'RATE_LIMITED'
  | 'EMPTY'
  | 'HTTP'
  | 'INVALID_CONFIG'
  | 'BAD_SIGNATURE'

export interface RegistryDegradation {
  readonly sourceId: string
  readonly code: RegistryErrorCode
  readonly message: string
}

/**
 * The ONE message vocabulary for registry failures — specific per cause,
 * naming the source. "Errors are specific, never an empty list."
 */
export function describeRegistryError(code: RegistryErrorCode, sourceId = 'registry'): string {
  switch (code) {
    case 'OFFLINE':
      return 'source ' + sourceId + ' is offline — cached results are shown with a badge'
    case 'RATE_LIMITED':
      return 'source ' + sourceId + ' rate-limited the request — retry shortly'
    case 'EMPTY':
      return 'source ' + sourceId + ' returned no skills matching the query'
    case 'HTTP':
      return 'source ' + sourceId + ' answered with an HTTP error'
    case 'INVALID_CONFIG':
      return 'source ' + sourceId + ' has an invalid registry config'
    case 'BAD_SIGNATURE':
      return (
        'source ' +
        sourceId +
        ' failed publisher-signature verification — results are labeled invalid'
      )
  }
}

// ---------------------------------------------------------------------------
// The orchestrator — search across the configured registries
// ---------------------------------------------------------------------------

/** What the injected fetch port answers for one source. */
export type RegistryFetchResult =
  | {
      readonly status: 'ok'
      readonly etag: string | null
      readonly items: readonly SkillRegistryItemDraft[]
      /** The publisher manifest the source shipped alongside the index. */
      readonly manifest?: unknown
    }
  | { readonly status: 'not-modified' }
  | { readonly status: 'error'; readonly code: RegistryErrorCode }

export interface RegistryFetchOptions {
  /** The query the transport builds its request URL around. */
  readonly query: string
  /** The stored ETag for a conditional revalidation (null — full fetch). */
  readonly etag: string | null
}

export interface RegistrySearchPorts {
  /** The clock (epoch ms) — injected for determinism. */
  readonly now: number
  /** The per-source cache the orchestrator reads and refreshes. */
  readonly cache: Map<string, SkillRegistryCacheEntry>
  /** The trusted publisher keys for manifest verification. */
  readonly keys: readonly RegistryPublisherKey[]
  /** Optional publisher filter (the search's filter input). */
  readonly filterPublisher?: string
  /** The transport seam — the bridge binds real HTTP (+ If-None-Match). */
  readonly fetch: (
    source: SkillRegistrySource,
    opts: RegistryFetchOptions
  ) => Promise<RegistryFetchResult>
}

export interface RegistrySearchOutcome {
  /** The merged, ranked, provenance-stamped results. */
  readonly items: readonly SkillRegistryItem[]
  /** The badge: sourceIds whose rows came from the cache. */
  readonly fromCache: readonly string[]
  /** The specific per-source degradations (never an unexplained empty). */
  readonly degraded: readonly RegistryDegradation[]
}

async function verifiedItems(
  sourceId: string,
  drafts: readonly SkillRegistryItemDraft[],
  manifest: unknown,
  keys: readonly RegistryPublisherKey[],
  degraded: RegistryDegradation[]
): Promise<SkillRegistryItem[]> {
  if (manifest === undefined) {
    // No manifest shipped — everything is clearly labeled unsigned.
    return drafts.map((draft) => ({ ...draft, sourceId, verification: 'unsigned' }))
  }
  const verdict = await verifyPublisherManifest(manifest, keys)
  if (!verdict.ok) {
    degraded.push({
      sourceId,
      code: verdict.reason === 'BAD_SIGNATURE' ? 'BAD_SIGNATURE' : 'INVALID_CONFIG',
      message:
        verdict.reason === 'BAD_SIGNATURE'
          ? describeRegistryError('BAD_SIGNATURE', sourceId)
          : 'source ' +
            sourceId +
            ' shipped an unusable publisher manifest (' +
            verdict.reason +
            ')',
    })
    return drafts.map((draft) => ({ ...draft, sourceId, verification: 'invalid' }))
  }
  return drafts.map((draft) => ({
    ...draft,
    sourceId,
    verification: draft.publisher === verdict.publisher ? 'verified' : 'unsigned',
  }))
}

/**
 * Search every configured registry, merge and rank. Per source: serve the
 * fresh cache (badge), revalidate with the etag (304 → cache, badge), or
 * fetch; a failing fetch serves the cache WITH the named degradation when
 * one exists, else the degradation alone. A zero-item outcome always
 * names its reason — the never-silently-empty guarantee.
 */
export async function searchRegistries(
  config: SkillRegistryConfig,
  query: string,
  ports: RegistrySearchPorts
): Promise<RegistrySearchOutcome> {
  const degraded: RegistryDegradation[] = []
  const fromCache: string[] = []
  const collected: SkillRegistryItem[] = []
  const ordered = [...config.sources].sort((a, b) => a.priority - b.priority)

  for (const source of ordered) {
    const cache = ports.cache.get(source.id) ?? null
    const decision = planRegistryFetch(cache, ports.now)
    if (decision.action === 'fresh' && cache !== null) {
      fromCache.push(source.id)
      collected.push(...cache.items)
      continue
    }
    let result: RegistryFetchResult
    try {
      result = await ports.fetch(source, {
        query,
        etag: decision.action === 'revalidate' && cache !== null ? cache.etag : null,
      })
    } catch {
      result = { status: 'error', code: 'OFFLINE' }
    }
    if (result.status === 'not-modified') {
      if (cache !== null) {
        fromCache.push(source.id)
        collected.push(...cache.items)
        continue
      }
      degraded.push({
        sourceId: source.id,
        code: 'EMPTY',
        message: describeRegistryError('EMPTY', source.id),
      })
      continue
    }
    if (result.status === 'error') {
      degraded.push({
        sourceId: source.id,
        code: result.code,
        message: describeRegistryError(result.code, source.id),
      })
      if (cache !== null) {
        // "Offline search returns cached results with a badge."
        fromCache.push(source.id)
        collected.push(...cache.items)
      }
      continue
    }
    const items = await verifiedItems(
      source.id,
      result.items,
      result.manifest,
      ports.keys,
      degraded
    )
    ports.cache.set(source.id, {
      sourceId: source.id,
      etag: result.etag,
      fetchedAt: ports.now,
      items,
    })
    collected.push(...items)
  }

  let items = collected
  if (ports.filterPublisher !== undefined) {
    items = filterRegistryResults(items, ports.filterPublisher)
  }
  // The stable pre-sort (source priority) makes equal candidates from a
  // first-priority registry win under rankSkillRegistryResults.
  items = rankSkillRegistryResults(items)

  if (items.length === 0 && degraded.length === 0) {
    // "Errors are specific, never an empty list." — every empty answer
    // names the source that came up empty.
    for (const source of ordered) {
      degraded.push({
        sourceId: source.id,
        code: 'EMPTY',
        message: describeRegistryError('EMPTY', source.id),
      })
    }
  }

  return { items, fromCache, degraded }
}
