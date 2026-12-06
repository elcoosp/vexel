/**
 * M23 budget bench — cost of the skills trust verdict path.
 *
 * Every skill listing (the palette's `/` menu) runs the receipt parse, the
 * quarantine verdict and the warning-rule scan, so their p95 is a budget
 * like any other:
 * - scanSkillWarnings over a realistic SKILL.md corpus (5 files),
 * - parseSkillReceipt + isQuarantined on the v2 receipt shape.
 *
 * Budgets (measured on the corpus below, ~5 kB of skill text): warning
 * scan ≤ 0.25 ms p95 (measured 0.10–0.16 ms across the full gate run —
 * generous for the JIT-noise envelope), receipt verdict ≤ 0.01 ms p95 —
 * both are pure string work, dwarfed by the file I/O the listing already
 * performs.
 *
 * Run: pnpm bench (root) or `node packages/core/bench/skill-trust.bench.ts`.
 */
import {
  isQuarantined,
  parseSkillReceipt,
  scanSkillWarnings,
  type SkillReceipt,
} from '../src/skill-trust.ts'

const ITERATIONS = 4000

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

function measure(label: string, fn: () => void, budgetMs: number): void {
  const samples: number[] = []
  for (let i = 0; i < ITERATIONS; i++) {
    const start = performance.now()
    fn()
    samples.push(performance.now() - start)
  }
  const p = p95(samples)
  const verdict = p <= budgetMs ? '✓' : '✗ OVER'
  console.log(`${verdict} ${label}: p95 ${p.toFixed(4)} ms (budget ${budgetMs} ms)`)
  if (p > budgetMs) process.exitCode = 1
}

// A realistic skill corpus: main file + 4 references with mixed content.
const CORPUS = [
  {
    path: 'SKILL.md',
    content: [
      '---',
      'name: review-checklist',
      'description: Structured code review with severity buckets',
      '---',
      '',
      '# Review checklist',
      '',
      'Walk the diff, bucket findings by severity, and cite the exact lines.',
      'Reference the style guide at https://internal.example.com/style for naming.',
      '',
      '```bash',
      'pnpm test --changed',
      '```',
    ].join('\n'),
  },
  {
    path: 'references/rubric.md',
    content: '# Rubric\n\nCheck naming, types and error handling.\n'.repeat(20),
  },
  { path: 'references/severity.md', content: '# Severity\n\ncritical | warn | nit\n'.repeat(20) },
  {
    path: 'references/templates.md',
    content: '## Finding template\n\n- where: path:line\n- what\n'.repeat(20),
  },
  {
    path: 'references/examples.md',
    content: '## Examples\n\nGood and bad findings side by side.\n'.repeat(20),
  },
]
measure('scanSkillWarnings (5-file corpus)', () => void scanSkillWarnings(CORPUS), 0.25)

const RECEIPT: SkillReceipt = {
  receiptVersion: 2,
  installedBy: 'vexel-bridge',
  repo: 'acme/skills',
  commit: 'a'.repeat(40),
  treeHash: 'b'.repeat(64),
  installedAt: '2027-04-01T10:00:00.000Z',
  reviewedAt: null,
  files: ['SKILL.md'],
}
measure('parseSkillReceipt + verdict', () => void isQuarantined(parseSkillReceipt(RECEIPT)), 0.01)

console.log('M23 skill-trust bench done.')
