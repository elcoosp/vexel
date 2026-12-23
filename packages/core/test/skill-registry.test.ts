/**
 * M90 — the skills registry client v2 (packages/core/src/skill-registry.ts).
 *
 * milestones/M90.md scope, quoted verbatim:
 *   - "Registry abstraction and config."
 *   - "Search with ranking (installs, recency, verification) and filters."
 *   - "Verified publishers via signed manifests (sigstore/minisign) and
 *     badge UI."
 *   - "Offline cache with ETag."
 *   - "Error surfaces distinguishing offline/rate-limited/empty (fixing
 *     swallowed errors)."
 *
 * The acceptance criteria pinned here (quoted verbatim):
 *   - "Offline search returns cached results with a badge." — when a
 *     source errors and a cache entry exists, the search serves the
 *     cached items and names the source in `fromCache` (the badge the
 *     palette renders) with the specific degradation alongside.
 *   - "Unsigned results are clearly labeled." — items from a source that
 *     ships no publisher manifest answer `verification: 'unsigned'`; a
 *     manifest whose signature fails labels the items `invalid` — never
 *     silently trusted, never silently dropped.
 *   - "Errors are specific, never an empty list." — structurally: a
 *     search that returns zero items ALWAYS carries a named per-source
 *     degradation (OFFLINE / RATE_LIMITED / EMPTY), so "no results" is
 *     never indistinguishable from "the registry is down".
 *
 * The signing primitives ride the M15 bridge-auth tables (HMAC-SHA256
 * over a canonical string — ADR 0082 records the tradeoff against the
 * plan's sigstore/minisign mention: zero new dependencies, the same
 * crypto the pairing wire already ships, and the same key-id rotation
 * model). The cache/ETag revalidation is a pure decision the bridge
 * executes with real HTTP (If-None-Match).
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  REGISTRY_FRESH_TTL_MS,
  describeRegistryError,
  type RegistryErrorCode,
  SkillRegistryCacheEntry,
  SkillRegistryItem,
  parseSkillRegistryConfig,
  planRegistryFetch,
  rankSkillRegistryResults,
  searchRegistries,
  signSkillPublisherManifest,
  verifyPublisherManifest,
  type RegistryPublisherKey,
} from '../src/skill-registry.ts'

const KEY_A: RegistryPublisherKey = {
  keyId: 'pub-a-2026',
  material: new TextEncoder().encode('vexel-registry-key-a-material'),
}

function item(partial: Partial<SkillRegistryItem> & { id: string }): SkillRegistryItem {
  return {
    name: partial.id,
    description: 'A skill.',
    installs: 0,
    sourceId: 'main',
    verification: 'unsigned',
    ...partial,
  }
}

describe('M90: "Registry abstraction and config."', () => {
  it('accepts a multi-registry config across every kind', () => {
    const parsed = parseSkillRegistryConfig({
      sources: [
        { id: 'main', kind: 'skills-sh', url: 'https://skills.sh', priority: 0 },
        { id: 'topics', kind: 'github-topics', url: 'https://api.github.com', priority: 1 },
        { id: 'internal', kind: 'git', url: 'https://git.corp/internal-skills.git', priority: 2 },
        { id: 'local', kind: 'local', url: '/opt/skills', priority: 3 },
      ],
    })
    expect(parsed.ok).toBe(true)
    if (parsed.ok) expect(parsed.config.sources).toHaveLength(4)
  })

  it('refuses unknown kinds, duplicate ids and remote sources without a url', () => {
    const badKind = parseSkillRegistryConfig({
      sources: [{ id: 'main', kind: 'pastebin', url: 'https://x', priority: 0 }],
    })
    expect(badKind.ok).toBe(false)
    const dup = parseSkillRegistryConfig({
      sources: [
        { id: 'main', kind: 'skills-sh', url: 'https://a', priority: 0 },
        { id: 'main', kind: 'local', url: '/b', priority: 1 },
      ],
    })
    expect(dup.ok).toBe(false)
    const noUrl = parseSkillRegistryConfig({
      sources: [{ id: 'main', kind: 'skills-sh', priority: 0 }],
    })
    expect(noUrl.ok).toBe(false)
    const garbage = parseSkillRegistryConfig({ sources: 'nope' })
    expect(garbage.ok).toBe(false)
  })
})

describe('M90: "Search with ranking (installs, recency, verification) and filters."', () => {
  it('ranks verified above unsigned, then installs, then recency, deterministically', () => {
    const ranked = rankSkillRegistryResults([
      item({ id: 'c-many-unsigned', installs: 500, verification: 'unsigned' }),
      item({ id: 'a-verified', installs: 10, verification: 'verified' }),
      item({ id: 'b-verified-more-installs', installs: 200, verification: 'verified' }),
      item({
        id: 'd-verified-same-installs-newer',
        installs: 200,
        verification: 'verified',
        updatedAt: '2026-12-01',
      }),
      item({
        id: 'e-verified-same-installs-older',
        installs: 200,
        verification: 'verified',
        updatedAt: '2026-01-01',
      }),
    ])
    expect(ranked.map((r) => r.id)).toEqual([
      'd-verified-same-installs-newer',
      'e-verified-same-installs-older',
      'b-verified-more-installs',
      'a-verified',
      'c-many-unsigned',
    ])
  })

  it('the source priority orders equal candidates across registries', async () => {
    const config = parseSkillRegistryConfig({
      sources: [
        { id: 'first', kind: 'local', url: '/a', priority: 0 },
        { id: 'second', kind: 'local', url: '/b', priority: 1 },
      ],
    })
    expect(config.ok).toBe(true)
    if (!config.ok) throw new Error('config must parse')
    const outcome = await searchRegistries(config.config, 'review', {
      now: 1_000_000,
      cache: new Map(),
      keys: [],
      fetch: async (source) => ({
        status: 'ok',
        etag: '"' + source.id + '"',
        items: [
          {
            id: 'same-name-' + source.id,
            name: 'review-skill',
            description: 'From ' + source.id,
            installs: 100,
            publisher: 'acme',
          },
        ],
      }),
    })
    expect(outcome.items[0]?.sourceId).toBe('first')
    expect(outcome.items[1]?.sourceId).toBe('second')
  })

  it('filters by publisher', async () => {
    const config = parseSkillRegistryConfig({
      sources: [{ id: 'main', kind: 'local', url: '/a', priority: 0 }],
    })
    if (!config.ok) throw new Error('config must parse')
    const outcome = await searchRegistries(config.config, 'review', {
      now: 1_000_000,
      cache: new Map(),
      keys: [],
      filterPublisher: 'acme',
      fetch: async () => ({
        status: 'ok',
        etag: null,
        items: [
          { id: 'a', name: 'x', description: '', installs: 1, publisher: 'acme' },
          { id: 'b', name: 'y', description: '', installs: 2, publisher: 'other' },
        ],
      }),
    })
    expect(outcome.items.map((i) => i.id)).toEqual(['a'])
  })
})

describe('M90: "Verified publishers via signed manifests" — "Unsigned results are clearly labeled."', () => {
  it('signs and verifies a publisher manifest over the canonical string', async () => {
    const manifest = await signSkillPublisherManifest('acme', KEY_A.keyId, KEY_A.material)
    const verdict = await verifyPublisherManifest(manifest, [KEY_A])
    expect(verdict.ok).toBe(true)
    if (verdict.ok) expect(verdict.publisher).toBe('acme')
  })

  it('labels items verified only under a valid manifest, unsigned without one', async () => {
    const manifest = await signSkillPublisherManifest('acme', KEY_A.keyId, KEY_A.material)
    const config = parseSkillRegistryConfig({
      sources: [{ id: 'main', kind: 'local', url: '/a', priority: 0 }],
    })
    if (!config.ok) throw new Error('config must parse')

    const signed = await searchRegistries(config.config, 'q', {
      now: 1_000_000,
      cache: new Map(),
      keys: [KEY_A],
      fetch: async () => ({
        status: 'ok',
        etag: null,
        manifest,
        items: [
          { id: 'a', name: 'x', description: '', installs: 1, publisher: 'acme' },
          { id: 'b', name: 'y', description: '', installs: 2, publisher: 'other' },
        ],
      }),
    })
    expect(signed.items.find((i) => i.id === 'a')?.verification).toBe('verified')
    // The OTHER publisher's items stay unsigned under acme's manifest.
    expect(signed.items.find((i) => i.id === 'b')?.verification).toBe('unsigned')

    const unsigned = await searchRegistries(config.config, 'q', {
      now: 1_000_000,
      cache: new Map(),
      keys: [KEY_A],
      fetch: async () => ({
        status: 'ok',
        etag: null,
        items: [{ id: 'c', name: 'z', description: '', installs: 3, publisher: 'ghost' }],
      }),
    })
    expect(unsigned.items.every((i) => i.verification === 'unsigned')).toBe(true)
  })

  it('labels a bad signature as invalid — never silently trusted or dropped', async () => {
    const manifest = await signSkillPublisherManifest('acme', KEY_A.keyId, KEY_A.material)
    const forged = { ...manifest, signature: manifest.signature.slice(0, -4) + 'AAAA' }
    const verdict = await verifyPublisherManifest(forged, [KEY_A])
    expect(verdict.ok).toBe(false)
    if (!verdict.ok) expect(verdict.reason).toBe('BAD_SIGNATURE')

    const config = parseSkillRegistryConfig({
      sources: [{ id: 'main', kind: 'local', url: '/a', priority: 0 }],
    })
    if (!config.ok) throw new Error('config must parse')
    const outcome = await searchRegistries(config.config, 'q', {
      now: 1_000_000,
      cache: new Map(),
      keys: [KEY_A],
      fetch: async () => ({
        status: 'ok',
        etag: null,
        manifest: forged,
        items: [{ id: 'a', name: 'x', description: '', installs: 1, publisher: 'acme' }],
      }),
    })
    expect(outcome.items.every((i) => i.verification === 'invalid')).toBe(true)
    expect(outcome.degraded.some((d) => d.code === 'BAD_SIGNATURE')).toBe(true)
  })

  it('refuses malformed manifests, unknown keys and foreign algorithms', async () => {
    const notObject = await verifyPublisherManifest('nope', [KEY_A])
    expect(notObject.ok).toBe(false)
    if (!notObject.ok) expect(notObject.reason).toBe('MALFORMED')

    const manifest = await signSkillPublisherManifest('acme', KEY_A.keyId, KEY_A.material)
    const unknownKey = await verifyPublisherManifest(manifest, [])
    expect(unknownKey.ok).toBe(false)
    if (!unknownKey.ok) expect(unknownKey.reason).toBe('UNKNOWN_KEY')

    const foreign = await verifyPublisherManifest({ ...manifest, algorithm: 'rsa-sha256' }, [KEY_A])
    expect(foreign.ok).toBe(false)
    if (!foreign.ok) expect(foreign.reason).toBe('BAD_ALGORITHM')
  })
})

describe('M90: "Offline cache with ETag."', () => {
  it('plans fresh / revalidate / fetch from the cache entry alone', () => {
    const cache: SkillRegistryCacheEntry = {
      sourceId: 'main',
      etag: '"v1"',
      fetchedAt: 1_000_000,
      items: [],
    }
    // Fresh within the TTL — no network at all.
    expect(planRegistryFetch(cache, 1_000_000 + REGISTRY_FRESH_TTL_MS - 1).action).toBe('fresh')
    // Stale with an etag — a conditional revalidation.
    expect(planRegistryFetch(cache, 1_000_000 + REGISTRY_FRESH_TTL_MS + 1).action).toBe(
      'revalidate'
    )
    // No cache — a full fetch.
    expect(planRegistryFetch(null, 1_000_000).action).toBe('fetch')
    // A cache without an etag still cannot revalidate — full fetch.
    expect(
      planRegistryFetch({ ...cache, etag: null }, 1_000_000 + REGISTRY_FRESH_TTL_MS + 1).action
    ).toBe('fetch')
  })

  it('revalidates with the stored etag and serves not-modified from cache', async () => {
    const config = parseSkillRegistryConfig({
      sources: [{ id: 'main', kind: 'local', url: '/a', priority: 0 }],
    })
    if (!config.ok) throw new Error('config must parse')
    const cached: SkillRegistryCacheEntry = {
      sourceId: 'main',
      etag: '"v1"',
      fetchedAt: 1_000_000,
      items: [
        {
          id: 'cached-one',
          name: 'cached',
          description: 'From the cache.',
          installs: 7,
          sourceId: 'main',
          verification: 'unsigned',
        },
      ],
    }
    const etags: Array<string | null> = []
    const outcome = await searchRegistries(config.config, 'q', {
      now: 1_000_000 + REGISTRY_FRESH_TTL_MS + 1,
      cache: new Map([['main', cached]]),
      keys: [],
      fetch: async (_source, opts) => {
        etags.push(opts.etag)
        return { status: 'not-modified' }
      },
    })
    expect(etags).toEqual(['"v1"'])
    expect(outcome.items.map((i) => i.id)).toEqual(['cached-one'])
    expect(outcome.fromCache).toEqual(['main'])
  })
})

describe('M90: "Offline search returns cached results with a badge."', () => {
  it('serves the cache when the registry is down and names the degradation', async () => {
    const config = parseSkillRegistryConfig({
      sources: [{ id: 'main', kind: 'skills-sh', url: 'https://skills.sh', priority: 0 }],
    })
    if (!config.ok) throw new Error('config must parse')
    const cached: SkillRegistryCacheEntry = {
      sourceId: 'main',
      etag: '"v1"',
      fetchedAt: 1_000_000,
      items: [
        {
          id: 'cached-review',
          name: 'review',
          description: 'Cached earlier.',
          installs: 9,
          sourceId: 'main',
          verification: 'unsigned',
        },
      ],
    }
    const outcome = await searchRegistries(config.config, 'review', {
      now: 2_000_000,
      cache: new Map([['main', cached]]),
      keys: [],
      fetch: async () => ({ status: 'error', code: 'OFFLINE' satisfies RegistryErrorCode }),
    })
    expect(outcome.items.map((i) => i.id)).toEqual(['cached-review'])
    expect(outcome.fromCache).toEqual(['main'])
    expect(outcome.degraded).toEqual([
      { sourceId: 'main', code: 'OFFLINE', message: outcome.degraded[0]?.message },
    ])
    expect(outcome.degraded[0]?.message).toContain('main')
  })

  it('degrades to a specific error when offline with NO cache (never silent)', async () => {
    const config = parseSkillRegistryConfig({
      sources: [{ id: 'main', kind: 'skills-sh', url: 'https://skills.sh', priority: 0 }],
    })
    if (!config.ok) throw new Error('config must parse')
    const outcome = await searchRegistries(config.config, 'review', {
      now: 2_000_000,
      cache: new Map(),
      keys: [],
      fetch: async () => ({ status: 'error', code: 'RATE_LIMITED', retryAfterMs: 30_000 }),
    })
    expect(outcome.items).toEqual([])
    expect(outcome.degraded).toEqual([
      { sourceId: 'main', code: 'RATE_LIMITED', message: outcome.degraded[0]?.message },
    ])
    expect(outcome.degraded[0]?.message).toContain('rate')
  })
})

describe('M90: "Errors are specific, never an empty list."', () => {
  it('a zero-item result always names the reason', async () => {
    const config = parseSkillRegistryConfig({
      sources: [{ id: 'main', kind: 'skills-sh', url: 'https://skills.sh', priority: 0 }],
    })
    if (!config.ok) throw new Error('config must parse')
    // The registry answered 200 with zero matches for the query — the
    // outcome is empty AND explains itself (EMPTY, per source).
    const outcome = await searchRegistries(config.config, 'no-such-skill', {
      now: 2_000_000,
      cache: new Map(),
      keys: [],
      fetch: async () => ({ status: 'ok', etag: '"e"', items: [] }),
    })
    expect(outcome.items).toEqual([])
    expect(outcome.degraded.map((d) => d.code)).toEqual(['EMPTY'])
    expect(outcome.degraded[0]?.sourceId).toBe('main')
  })

  it('describeRegistryError names offline, rate limits and emptiness specifically', () => {
    expect(describeRegistryErrorText('OFFLINE')).toContain('offline')
    expect(describeRegistryErrorText('RATE_LIMITED')).toContain('rate')
    expect(describeRegistryErrorText('EMPTY')).toContain('no skills')
    expect(describeRegistryErrorText('HTTP')).toContain('HTTP')
    expect(describeRegistryErrorText('INVALID_CONFIG')).toContain('config')
  })
})

function describeRegistryErrorText(code: RegistryErrorCode): string {
  // The real check: the message the bridge surfaces to the content is a
  // named degradation, not an empty list.
  return describeRegistryError(code, 'main')
}

// ---------------------------------------------------------------------------
// Docs-match-code: docs/skill-registry.md pins the seam constants and the
// acceptance criteria this module implements — the doc cannot drift.
// ---------------------------------------------------------------------------
// M26: repo-root artifact read at describe scope — absent in the Stryker
// sandbox, enforced in normal vitest passes + CI.
describe.skipIf(process.cwd().includes('.stryker-tmp'))(
  'M90 docs-match-code (docs/skill-registry.md)',
  () => {
    // Read lazily: vitest 5 collects skipped suites too, so an eager
    // describe-scope read ENOENTs in the Stryker sandbox even though the
    // tests themselves never run.
    let docsCache: string | null = null
    const docs = (): string => {
      if (docsCache === null) {
        docsCache = readFileSync(
          resolve(import.meta.dirname, '../../../docs/skill-registry.md'),
          'utf8'
        )
      }
      return docsCache
    }

    it('declares the acceptance criteria and the badge contract', () => {
      expect(docs()).toContain('Offline search returns cached results with a badge.')
      expect(docs()).toContain('Errors are specific, never an empty list.')
      expect(docs()).toContain('Verified publisher')
    })

    it('declares the config vocabulary, the env seams and the bench chain command', () => {
      expect(docs()).toContain('VEXEL_SKILL_REGISTRIES')
      expect(docs()).toContain('VEXEL_SKILL_PUBLISHER_KEYS')
      expect(docs()).toContain('x-vexel-publisher-manifest')
      expect(docs()).toContain('node packages/core/bench/skill-registry.bench.ts')
      expect(docs()).toContain('skill-registry.ts')
    })
  }
)
