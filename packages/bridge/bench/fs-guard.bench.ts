/**
 * M16 budget bench — cost of one workspace-confined resolve.
 *
 * M16 (milestones/M16.md) puts an FsGuard resolve (selection, platform
 * rules, policy, lexical checks, deepest-ancestor realpath, containment)
 * in front of every /v1 filesystem route. This bench measures the p95 of
 * that full pipeline against a real 200-file fixture tree so the guard
 * stays a measured number instead of an opinion.
 *
 * Budget: <= 2 ms p95 (the resolve is fs-bound: one realpath walk plus a
 * cached policy stat; interactive routes run one resolve per request).
 *
 * Run: `pnpm bench` (root) or `node packages/bridge/bench/fs-guard.bench.ts`.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { FsGuard } from '../src/v2/workspaces.ts'

const ITERATIONS = 300
const FILES = 200

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m16-bench-'))
for (let i = 0; i < FILES; i++) {
  const dir = path.join(root, 'src', 'mod' + (i % 20))
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'file' + i + '.ts'), 'export const v' + i + ' = ' + i + '\n')
}
fs.mkdirSync(path.join(root, '.vexel'), { recursive: true })
fs.writeFileSync(
  path.join(root, '.vexel', 'policy.toml'),
  '# bench policy\nmax_file_size = 1048576\ndeny_globs = ["generated/"]\n'
)

const guard = new FsGuard({ workspaces: [{ id: 'w-bench', name: 'bench', path: root }] })
const targets: string[] = []
for (let i = 0; i < 20; i++) targets.push('src/mod' + i + '/file' + i + '.ts')

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

// Warm-up (also fills the policy cache).
for (const rel of targets) await guard.resolve('w-bench', rel, 'read')

const samples: number[] = []
let okCount = 0
for (let i = 0; i < ITERATIONS; i++) {
  const rel = targets[i % targets.length]
  const t0 = performance.now()
  const res = await guard.resolve('w-bench', rel, 'read')
  samples.push(performance.now() - t0)
  if (res.ok) okCount += 1
}

const p95Ms = p95(samples)
console.log('M16 FsGuard resolve bench (' + FILES + '-file tree, policy file present):')
console.log('  resolve p95 :', p95Ms.toFixed(4), 'ms')
console.log('  ok ratio    :', (okCount / ITERATIONS).toFixed(2))
console.log('  budget      : <= 2.0000 ms p95')

fs.rmSync(root, { recursive: true, force: true })
if (p95Ms > 2) throw new Error('FsGuard resolve p95 exceeded the 2 ms budget: ' + p95Ms.toFixed(4))
