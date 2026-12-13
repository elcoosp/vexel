/**
 * M90 bench — the registry client v2 path.
 *
 * The palette runs a registry search on every remote query refresh and
 * the engine re-ranks the merged result on each response, so ranking
 * must stay far below a network round trip. Budgets: the 200-candidate
 * rank ≤ 1 ms p95, the config parse ≤ 0.2 ms p95, the cache decision
 * ≤ 0.05 ms p95, and one manifest sign+verify round trip ≤ 2 ms p95
 * (WebCrypto HMAC, async — measured wall clock).
 */
import {
  parseSkillRegistryConfig,
  planRegistryFetch,
  rankSkillRegistryResults,
  signSkillPublisherManifest,
  verifyPublisherManifest,
  type SkillRegistryItem,
} from '../src/skill-registry.ts'

const BUDGET_RANK_MS = 1
const BUDGET_CONFIG_MS = 0.2
const BUDGET_DECISION_MS = 0.05
const BUDGET_MANIFEST_MS = 2

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]
}

let ok = true
function check(name: string, value: number, budget: number): void {
  const pass = value <= budget
  if (!pass) ok = false
  console.log(
    (pass ? 'PASS' : 'FAIL') +
      ' ' +
      name +
      ': ' +
      value.toFixed(4) +
      ' ms p95 (budget ' +
      budget +
      ')'
  )
}

const CANDIDATES: SkillRegistryItem[] = []
for (let i = 0; i < 200; i++) {
  CANDIDATES.push({
    id: 'skill-' + String(i),
    name: 'skill-' + String(200 - i),
    description: 'Registry candidate ' + String(i),
    installs: (i * 37) % 5000,
    updatedAt: i % 3 === 0 ? '2026-12-0' + String((i % 9) + 1) : undefined,
    sourceId: 'source-' + String(i % 4),
    verification: i % 5 === 0 ? 'verified' : 'unsigned',
  })
}

const CONFIG = parseSkillRegistryConfig({
  sources: [
    { id: 'main', kind: 'skills-sh', url: 'https://skills.sh', priority: 0 },
    { id: 'local', kind: 'local', url: '/opt/skills', priority: 1 },
  ],
})

// 1. the merged-result rank over 200 candidates
{
  const samples: number[] = []
  for (let i = 0; i < 2000; i++) {
    const t0 = performance.now()
    const ranked = rankSkillRegistryResults(CANDIDATES)
    const t1 = performance.now()
    if (ranked.length !== 200) throw new Error('bench rank lost candidates')
    samples.push(t1 - t0)
  }
  check('rank 200 merged candidates', percentile95(samples), BUDGET_RANK_MS)
}

// 2. the multi-registry config parse
{
  if (!CONFIG.ok) throw new Error('bench config must parse')
  const samples: number[] = []
  for (let i = 0; i < 2000; i++) {
    const t0 = performance.now()
    const parsed = parseSkillRegistryConfig({
      sources: [
        { id: 'main', kind: 'skills-sh', url: 'https://skills.sh', priority: 0 },
        { id: 'local', kind: 'local', url: '/opt/skills', priority: 1 },
      ],
    })
    const t1 = performance.now()
    if (!parsed.ok) throw new Error('bench config parse failed')
    samples.push(t1 - t0)
  }
  check('parse 2-source registry config', percentile95(samples), BUDGET_CONFIG_MS)
}

// 3. the cache decision (per source, per palette refresh)
{
  const cache = {
    sourceId: 'main',
    etag: '"v1"',
    fetchedAt: 1_000_000,
    items: [],
  }
  const samples: number[] = []
  for (let i = 0; i < 2000; i++) {
    const t0 = performance.now()
    const decision = planRegistryFetch(cache, 1_000_000 + 300_000 + i)
    const t1 = performance.now()
    if (decision.action !== 'revalidate') throw new Error('bench decision drifted')
    samples.push(t1 - t0)
  }
  check('planRegistryFetch cache decision', percentile95(samples), BUDGET_DECISION_MS)
}

// 4. one manifest sign + verify round trip (the badge's trust path)
{
  const material = new TextEncoder().encode('vexel-registry-bench-key-material')
  const samples: number[] = []
  for (let i = 0; i < 2000; i++) {
    const t0 = performance.now()
    const manifest = await signSkillPublisherManifest('acme', 'pub-bench', material)
    const verdict = await verifyPublisherManifest(manifest, [{ keyId: 'pub-bench', material }])
    const t1 = performance.now()
    if (!verdict.ok) throw new Error('bench manifest verify failed')
    samples.push(t1 - t0)
  }
  check('sign + verify publisher manifest', percentile95(samples), BUDGET_MANIFEST_MS)
}

if (!ok) {
  console.error('M90 bench: budget exceeded')
  process.exit(1)
}
