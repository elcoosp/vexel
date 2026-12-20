/**
 * M185 (milestones/M185.md) — the omnibox suggestion budget.
 *
 * "Latency < 100 ms to suggestions." The engine's share is pinned here:
 * ranking over a 200-entry catalog must stay far under the ceiling —
 * the plan number covers the full round trip (engine + IPC + Chrome).
 */
import { omniboxSuggestions, type OmniboxCatalog } from '../src/omnibox.ts'

const catalog: OmniboxCatalog = {
  packs: Array.from({ length: 64 }, (_, i) => ({
    id: 'p' + i,
    name: 'pack ' + i + ' auth',
    recency: 1000 - i,
  })),
  library: Array.from({ length: 96 }, (_, i) => ({
    id: 't' + i,
    title: 'thread ' + i + ' streaming',
  })),
  workflows: Array.from({ length: 40 }, (_, i) => ({ id: 'w' + i, name: 'workflow ' + i })),
}

function p95(samples: number[]): number {
  const sorted = samples.slice().sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]!
}

const runs: number[] = []
for (let i = 0; i < 200; i++) {
  const input = ['pack auth', 'lib streaming', 'run triage', ''][i % 4]
  const started = performance.now()
  omniboxSuggestions(input, catalog)
  runs.push(performance.now() - started)
}
const measured = p95(runs)
console.log(
  'omnibox suggest p95: ' +
    measured.toFixed(4) +
    ' ms over 200 runs (budget 5 ms; the plan ceiling is 100 ms end-to-end)'
)
if (measured > 5) {
  console.error('FAIL: omnibox suggest p95 exceeded the 5 ms engine budget')
  process.exit(1)
}
