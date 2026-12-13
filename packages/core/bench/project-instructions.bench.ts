/**
 * M92 bench — the project-instructions planning path.
 *
 * The planner runs whenever the context pack is composed (the
 * instructions ride the pack when the workspace toggle is on), so the
 * whole pass must sit far below a compose round-trip. Budgets: discover
 * over a 200-path listing ≤ 0.5 ms p95 and planInstructions over the
 * ~47-candidate listing ≤ 2 ms p95.
 */
import {
  discoverInstructions,
  planInstructions,
  type InstructionsIo,
} from '../src/project-instructions.ts'

const BUDGET_DISCOVER_MS = 0.5
const BUDGET_PLAN_MS = 2

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]
}

let ok = true
function check(name: string, value: number, budget: number): void {
  const pass = value <= budget
  if (!pass) ok = false
  console.log(
    (pass ? '  ok  ' : '  FAIL') +
      ' ' +
      name +
      ': ' +
      value.toFixed(3) +
      ' ms p95 (budget ' +
      budget +
      ' ms)'
  )
}

// The synthetic listing: 200 unique paths, ~50 of them instruction files
// spread over scopes, bodies ~600 chars each.
const pathSet = new Set<string>()
for (let i = 0; i < 150; i++) {
  pathSet.add('packages/pkg-' + String(i % 15) + '/src/mod-' + String(i) + '.ts')
}
const BODIES = new Map<string, string>()
for (let i = 0; i < 50; i++) {
  const scope = i % 10 === 0 ? '' : 'packages/pkg-' + String(i % 15)
  const name = ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md', '.cursorrules'][i % 4]
  const rel = scope === '' ? name : scope + '/' + name
  pathSet.add(rel)
  if (!BODIES.has(rel)) {
    BODIES.set(
      rel,
      '# instructions ' + String(i) + '\n\n- rule one with detail\n- rule two\n'.repeat(12)
    )
  }
}
const PATHS: string[] = [...pathSet].sort((a, b) => a.localeCompare(b))
const INSTRUCTION_PATH_COUNT = BODIES.size

const io: InstructionsIo = {
  read: async (rel, cap) => {
    const body = BODIES.get(rel)
    if (body === undefined || body.length > cap) return null
    return body
  },
}

// --- discovery over the full listing ---------------------------------------

const discoverSamples: number[] = []
let candidates: ReturnType<typeof discoverInstructions> = []
for (let i = 0; i < 300; i++) {
  const start = performance.now()
  candidates = discoverInstructions(PATHS)
  discoverSamples.push(performance.now() - start)
}
check('discoverInstructions (200 paths)', percentile95(discoverSamples), BUDGET_DISCOVER_MS)
if (candidates.length !== INSTRUCTION_PATH_COUNT) {
  console.log(
    '  FAIL fixture: expected ' +
      String(INSTRUCTION_PATH_COUNT) +
      ' candidates, got ' +
      String(candidates.length)
  )
  ok = false
}

// --- the full plan ----------------------------------------------------------

const planSamples: number[] = []
for (let i = 0; i < 300; i++) {
  const start = performance.now()
  const plan = await planInstructions(candidates, { budgetTokens: 20000, enabled: true }, io)
  planSamples.push(performance.now() - start)
  if (i === 0 && plan.includedCount < 10) {
    console.log('  FAIL fixture: expected a broad keep set, got ' + String(plan.includedCount))
    ok = false
  }
}
check(
  'planInstructions (' + String(INSTRUCTION_PATH_COUNT) + ' candidates)',
  percentile95(planSamples),
  BUDGET_PLAN_MS
)

console.log(ok ? 'M92 bench: all budgets hold' : 'M92 bench: BUDGET FAILED')
if (!ok) process.exit(1)
