/**
 * M67 budget bench — the per-browser registration derivation.
 *
 * M67 (milestones/M67.md) builds the install matrix from pure per-browser
 * × per-OS tables; the derivation rides in front of every install/status
 * CLI call, so its cost is measured, not assumed.
 *
 * Run: `pnpm bench` (root) or `node packages/companion/bench/install.bench.ts`.
 */
import { deriveRegistrationTargets } from '../src/install/targets.ts'

const ITERATIONS = 500
const platforms = ['linux', 'darwin', 'win32'] as const

for (const platform of platforms) {
  const samples: number[] = []
  for (let i = 0; i < ITERATIONS; i++) {
    const t0 = performance.now()
    deriveRegistrationTargets({ platform, home: '/home/demo', env: {} })
    samples.push(performance.now() - t0)
  }
  const sorted = [...samples].sort((a, b) => a - b)
  const p95 = sorted[Math.floor(sorted.length * 0.95)] ?? 0
  const median = sorted[Math.floor(sorted.length / 2)] ?? 0
  console.log(
    'M67',
    platform,
    'derivation median :',
    median.toFixed(4),
    'ms · p95',
    p95.toFixed(4),
    'ms ·',
    deriveRegistrationTargets({ platform, home: '/home/demo', env: {} }).length,
    'targets'
  )
}
