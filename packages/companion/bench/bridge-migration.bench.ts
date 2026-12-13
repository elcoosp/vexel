/**
 * M104 budget bench — the bridge→companion migration planner.
 *
 * M104 (milestones/M104.md) rides the planner in front of the
 * `migrate-from-bridge` CLI and the upgrade matrix; a cold plan over a
 * real bridge-era tree is the interactive path, so its cost is measured,
 * not assumed.
 *
 * Run: `pnpm bench` (root) or `node packages/companion/bench/bridge-migration.bench.ts`.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { planBridgeMigration, type BridgeMigrationFs } from '../src/bridge-migration.ts'

const ITERATIONS = 200

function realTree(root: string): BridgeMigrationFs {
  return {
    exists: (p) => fs.existsSync(root + p),
    read: (p) => (fs.existsSync(root + p) ? fs.readFileSync(root + p, 'utf8') : null),
    listDir: (p) => (fs.existsSync(root + p) ? fs.readdirSync(root + p) : []),
    write: (p, data) => {
      fs.mkdirSync(path.join(root, path.dirname(p)), { recursive: true })
      fs.writeFileSync(root + p, data, { mode: 0o600 })
    },
    move: (from, to) => {
      fs.mkdirSync(path.join(root, path.dirname(to)), { recursive: true })
      fs.renameSync(root + from, root + to)
      return true
    },
  }
}

// A 50-skill bridge-era tree: the skills walk dominates the plan.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m104-bench-'))
try {
  fs.mkdirSync(path.join(root, 'config/vexel'), { recursive: true })
  fs.mkdirSync(path.join(root, 'state/vexel'), { recursive: true })
  fs.writeFileSync(
    path.join(root, 'config/vexel/workspaces.json'),
    JSON.stringify([{ id: 'default', name: 'project', path: '/home/vexel/project' }])
  )
  fs.writeFileSync(
    path.join(root, 'state/vexel/bridge.json'),
    '{"version":1,"secret":"' + 's'.repeat(40) + '"}'
  )
  for (let i = 0; i < 50; i++) {
    const dir = path.join(root, 'skills', 'skill-' + i)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'SKILL.md'),
      [
        '---',
        'name: skill-' + i,
        'description: Bench skill ' + i + '.',
        'version: 1.0.0',
        '---',
        '',
        'Body.',
      ].join('\n')
    )
  }
  const ports = realTree(root)

  const samples: number[] = []
  for (let i = 0; i < ITERATIONS; i++) {
    const t0 = performance.now()
    const plan = planBridgeMigration({
      configDir: '/config/vexel',
      stateDir: '/state/vexel',
      skillsDir: '/skills',
      companionStateDir: '/companion',
      fs: ports,
    })
    samples.push(performance.now() - t0)
    if (plan.skills.length !== 50) throw new Error('bench tree drifted: ' + plan.skills.length)
  }
  const sorted = [...samples].sort((a, b) => a - b)
  const p95 = sorted[Math.floor(sorted.length * 0.95)] ?? 0
  const median = sorted[Math.floor(sorted.length / 2)] ?? 0
  console.log(
    'M104 bridge-migration plan (50 skills + 2 state files) median :',
    median.toFixed(4),
    'ms · p95',
    p95.toFixed(4),
    'ms  (budget 5 ms)'
  )
  if (p95 > 5) throw new Error('migration plan p95 exceeded the 5 ms budget: ' + p95.toFixed(4))
} finally {
  fs.rmSync(root, { recursive: true, force: true })
}
