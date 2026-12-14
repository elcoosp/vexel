/**
 * M119 bench — the package sanity engine under the plan's budget.
 *
 *   M119 (milestones/M119.md) sets no numeric per-check budget; the
 *   20 s catalog timeout is the wire ceiling. What must stay cheap is
 *   the PARSER (every completed turn's answer text runs it before any
 *   wire call), the typosquat candidates (every suggestion runs the
 *   bounded edit distance over the seed vocabulary) and a full
 *   registry-backed check (the port answers from memory in the bench —
 *   the network TTL cache is what makes the repeat turns cheap).
 *   Pinned here on realistic shapes: a 1000-line answer with installs
 *   and imports across the four ecosystems, parsed and checked.
 *
 * Run: `pnpm bench` (root) or `node packages/core/bench/package-sanity.bench.ts`.
 */
import {
  checkPackageSanity,
  parseSuggestedPackages,
  typosquatCandidates,
  type PackageRegistryInfo,
  type PackageRegistryPort,
} from '../src/package-sanity.ts'

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

// 1. A realistic answer text: install commands + imports, four ecosystems.
const lines: string[] = [
  'First run `npm install react lodash` then `pip install requests numpy`.',
  'For rust: `cargo add serde tokio`; for go: `go get github.com/spf13/cobra`.',
]
for (let i = 0; i < 996; i++) {
  lines.push('import { helper' + String(i) + " } from 'leftpad-utils-" + String(i % 50) + "'")
}
const answerText = lines.join('\n')

const parseSamples: number[] = []
let lastCount = 0
for (let i = 0; i < 20; i++) {
  const t0 = process.hrtime.bigint()
  const parsed = parseSuggestedPackages(answerText)
  lastCount = parsed.length
  parseSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}

// 2. The typosquat candidates over the full seed vocabulary.
const candidateSamples: number[] = []
const typos = ['reqeusts', 'lodashes', 'reactt', 'expres', 'fastap1', 'djang0', 'boto4', 'pyyantic']
for (let i = 0; i < 20; i++) {
  const t0 = process.hrtime.bigint()
  for (const typo of typos) {
    typosquatCandidates(typo, 'npm')
    typosquatCandidates(typo, 'pypi')
  }
  candidateSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}

// 3. A full check over the parsed suggestions with an in-memory port.
const answers = new Map<string, PackageRegistryInfo>()
for (const parsed of parseSuggestedPackages(answerText)) {
  answers.set(parsed.ecosystem + ':' + parsed.name, {
    exists: true,
    ageDays: 2500,
    downloadsMonth: 4_000_000,
    maintainers: 12,
    license: 'MIT',
  })
}
const port: PackageRegistryPort = {
  async lookup(name, ecosystem) {
    return answers.get(ecosystem + ':' + name) ?? null
  },
}
const checkSamples: number[] = []
let lastFlagged = -1
for (let i = 0; i < 20; i++) {
  const suggestions = parseSuggestedPackages(answerText)
  const t0 = process.hrtime.bigint()
  const report = await checkPackageSanity(suggestions, port, {})
  lastFlagged = report.flagged
  checkSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}

const result = {
  answerLines: lines.length,
  suggestions: lastCount,
  parseP95Ms: Number(p95(parseSamples).toFixed(2)),
  candidatesP95Ms: Number(p95(candidateSamples).toFixed(3)),
  checkP95Ms: Number(p95(checkSamples).toFixed(2)),
  flaggedCleanCorpus: lastFlagged,
}
console.log(JSON.stringify(result, null, 2))
if (result.parseP95Ms >= 20) {
  console.error('FAIL: parser p95 above the 20 ms shape bound (every turn runs it)')
  process.exit(1)
}
if (result.candidatesP95Ms >= 5) {
  console.error('FAIL: typosquat candidates p95 above the 5 ms shape bound')
  process.exit(1)
}
if (result.checkP95Ms >= 50) {
  console.error('FAIL: full check p95 above the 50 ms shape bound')
  process.exit(1)
}
if (result.suggestions === 0 || result.suggestions > 64) {
  console.error('FAIL: the parser shape is broken (empty or over the cap)')
  process.exit(1)
}
if (result.flaggedCleanCorpus !== 0) {
  console.error('FAIL: the clean corpus flagged something (false positives)')
  process.exit(1)
}
console.log('PASS package-sanity shapes (parse < 20 ms, candidates < 5 ms, check < 50 ms)')
