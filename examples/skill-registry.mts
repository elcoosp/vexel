/**
 * M90 example — the skills registry client v2 end to end, without a
 * browser: the multi-registry config, the deterministic ranking (installs,
 * recency, verification), the signed publisher manifest (sign → verify →
 * the badge the palette renders), the offline-cache decision (fresh /
 * revalidate / fetch), and the never-silently-empty degradations — over
 * an in-memory fetch port, the same seam the bridge binds to real HTTP.
 *
 * Run: node examples/skill-registry.mts
 */

import {
  REGISTRY_FRESH_TTL_MS,
  parseSkillRegistryConfig,
  planRegistryFetch,
  rankSkillRegistryResults,
  searchRegistries,
  signSkillPublisherManifest,
  verifyPublisherManifest,
  type RegistryFetchResult,
  type RegistryPublisherKey,
  type SkillRegistryCacheEntry,
  type SkillRegistrySource,
} from '../packages/core/src/skill-registry.ts'

const section = (title: string): void => console.log('\n== ' + title + ' ==')

// ---------------------------------------------------------------------------
// 1. "Registry abstraction and config." — four kinds, fail-closed parse.
section('1. the registry config')
const parsed = parseSkillRegistryConfig({
  sources: [
    { id: 'skills-sh', kind: 'skills-sh', url: 'https://skills.sh', priority: 0 },
    { id: 'mirror', kind: 'local', url: '/opt/team-skills', priority: 1 },
  ],
})
if (!parsed.ok) throw new Error(parsed.reason)
console.log('sources:', parsed.config.sources.map((s) => s.kind + ':' + s.id).join(', '))
const bad = parseSkillRegistryConfig({ sources: [{ id: 'x', kind: 'pastebin', url: 'https://x' }] })
console.log('unknown kind →', bad.ok ? 'accepted (BUG)' : 'refused: ' + bad.reason)

// ---------------------------------------------------------------------------
// 2. "Verified publishers via signed manifests … and badge UI." — sign,
//    verify, and the label each item carries.
section('2. the signed publisher manifest')
const KEY: RegistryPublisherKey = {
  keyId: 'acme-2026',
  material: new TextEncoder().encode('vexel-example-publisher-key'),
}
const manifest = await signSkillPublisherManifest('acme', KEY.keyId, KEY.material)
console.log(
  'manifest:',
  JSON.stringify({
    publisher: manifest.publisher,
    keyId: manifest.keyId,
    algorithm: manifest.algorithm,
  })
)
console.log('verify:', JSON.stringify(await verifyPublisherManifest(manifest, [KEY])))
const forged = { ...manifest, signature: manifest.signature.slice(0, -4) + 'AAAA' }
const badVerdict = await verifyPublisherManifest(forged, [KEY])
console.log('forged →', badVerdict.ok ? 'trusted (BUG)' : badVerdict.reason)

// ---------------------------------------------------------------------------
// 3. The orchestrator over an in-memory fetch port (the bridge's seam):
//    verification labels, ranking, and the offline badge.
section('3. the search over two registries')
const cache = new Map<string, SkillRegistryCacheEntry>()
const fetchPort = async (
  source: SkillRegistrySource,
  opts: { query: string; etag: string | null }
): Promise<RegistryFetchResult> => {
  if (source.kind === 'skills-sh') {
    if (opts.query.includes('down')) throw new Error('network unreachable')
    return {
      status: 'ok',
      etag: '"skills-sh-' + opts.query.length + '"',
      manifest,
      items: [
        {
          id: 's1',
          name: 'review-pr',
          description: 'skills.sh row',
          installs: 120,
          publisher: 'acme',
        },
        { id: 's2', name: 'draft-skill', description: 'no publisher', installs: 500 },
      ],
    }
  }
  return {
    status: 'ok',
    etag: null,
    items: [
      {
        id: 'l1',
        name: 'local-review',
        description: 'local mirror row',
        installs: 1200,
        publisher: 'acme',
      },
    ],
  }
}

const online = await searchRegistries(parsed.config, 'review', {
  now: 1_000_000,
  cache,
  keys: [KEY],
  fetch: fetchPort,
})
console.log('items:', online.items.map((i) => i.name + ' [' + i.verification + ']').join(', '))
console.log('fromCache:', online.fromCache, '| degraded:', online.degraded)

// The offline path: "Offline search returns cached results with a badge."
const offline = await searchRegistries(parsed.config, 'review', {
  now: 1_000_000 + REGISTRY_FRESH_TTL_MS + 1,
  cache,
  keys: [KEY],
  fetch: async () => {
    throw new Error('network unreachable')
  },
})
console.log('offline items:', offline.items.map((i) => i.name).join(', '))
console.log('offline badge (fromCache):', offline.fromCache)
console.log(
  'offline degraded:',
  offline.degraded.map((d) => d.code + ' @ ' + d.sourceId)
)

// ---------------------------------------------------------------------------
// 4. "Errors are specific, never an empty list." — the empty query answer
//    names the source; ranking is deterministic.
section('4. the never-silently-empty guarantee')
const emptyAnswer = await searchRegistries(parsed.config, 'no-such-skill', {
  now: 2_000_000,
  cache: new Map(),
  keys: [KEY],
  fetch: async () => ({ status: 'ok', etag: '"e"', items: [] }),
})
console.log(
  'items:',
  emptyAnswer.items.length,
  '| degraded:',
  emptyAnswer.degraded.map((d) => d.code + ' @ ' + d.sourceId)
)

const ranked = rankSkillRegistryResults([
  {
    id: 'c',
    name: 'unsigned-many',
    description: '',
    installs: 900,
    sourceId: 'x',
    verification: 'unsigned',
  },
  {
    id: 'b',
    name: 'verified-few',
    description: '',
    installs: 10,
    sourceId: 'x',
    verification: 'verified',
  },
])
console.log('rank order:', ranked.map((r) => r.name).join(' > '))

// The cache decision: fresh inside the TTL, revalidate with the etag.
const entry = cache.get('skills-sh')
if (entry) {
  console.log('fresh decision:', planRegistryFetch(entry, entry.fetchedAt + 1).action)
  console.log(
    'stale decision:',
    planRegistryFetch(entry, entry.fetchedAt + REGISTRY_FRESH_TTL_MS + 1).action
  )
}
console.log('\nM90 example complete.')
