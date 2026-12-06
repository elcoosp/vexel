/**
 * M24 budget bench — the skill index cold/warm paths.
 *
 * milestones/M24.md budgets, measured against a synthetic library:
 *   "Warm list of 200 skills < 50 ms and < 200 kB."
 *   "Cold start < 500 ms for 500 skills."
 *
 * Run: `pnpm bench` (root) or `node packages/bridge/bench/skill-index.bench.ts`.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { listSkillSummaries, refreshSkillIndex, skillIndexPath } from '../src/skill-index.ts'

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

function makeLibrary(skillsDir: string, count: number, bodyLines: number, refLines: number): void {
  for (let i = 0; i < count; i++) {
    const id = 'skill-' + String(i).padStart(4, '0')
    const dir = path.join(skillsDir, id)
    fs.mkdirSync(path.join(dir, 'references'), { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'SKILL.md'),
      '---\nname: Skill ' +
        i +
        '\ndescription: Synthetic skill number ' +
        i +
        '\n---\n# ' +
        id +
        '\n' +
        Array.from({ length: bodyLines }, (_, k) => 'Step ' + k + ' of ' + id + '.').join('\n')
    )
    for (let r = 0; r < 2; r++) {
      fs.writeFileSync(
        path.join(dir, 'references', 'ref-' + r + '.md'),
        '# ref ' +
          r +
          '\n' +
          Array.from({ length: refLines }, (_, k) => 'Reference detail line ' + k + '.').join('\n')
      )
    }
    const receipt = {
      receiptVersion: 2,
      installedBy: 'vexel-bridge',
      repo: 'acme/' + id,
      commit: 'a'.repeat(40),
      treeHash: 'b'.repeat(64),
      installedAt: new Date().toISOString(),
      reviewedAt: new Date().toISOString(),
      files: ['SKILL.md', 'references/ref-0.md', 'references/ref-1.md'],
    }
    fs.writeFileSync(path.join(dir, '.vexel-receipt.json'), JSON.stringify(receipt))
  }
}

const ITERATIONS = 30

function budget(name: string, p95ms: number, limitMs: number): void {
  const ok = p95ms <= limitMs
  console.log(
    (ok ? 'PASS' : 'FAIL') +
      ' ' +
      name +
      ': p95 ' +
      p95ms.toFixed(2) +
      ' ms (budget ' +
      limitMs +
      ' ms)'
  )
  if (!ok) process.exitCode = 1
}

// --- 200-skill warm list: < 50 ms p95, payload < 200 kB ---
const warmDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-bench-skill-index-warm-'))
try {
  makeLibrary(warmDir, 200, 30, 20)
  await refreshSkillIndex(warmDir) // cold build (not measured)
  for (let i = 0; i < 20; i++) await listSkillSummaries(warmDir) // warm-up
  const warmSamples: number[] = []
  let payloadBytes = 0
  for (let i = 0; i < ITERATIONS; i++) {
    const started = performance.now()
    const skills = await listSkillSummaries(warmDir)
    warmSamples.push(performance.now() - started)
    payloadBytes = Buffer.byteLength(JSON.stringify({ count: skills.length, skills }))
  }
  budget('M24 warm list of 200 skills', p95(warmSamples), 50)
  const payloadKb = payloadBytes / 1024
  console.log(
    (payloadBytes < 200 * 1024 ? 'PASS' : 'FAIL') +
      ' M24 list payload for 200 skills: ' +
      payloadKb.toFixed(1) +
      ' kB (budget 200 kB)'
  )
  if (payloadBytes >= 200 * 1024) process.exitCode = 1
} finally {
  fs.rmSync(warmDir, { recursive: true, force: true })
}

// --- 500-skill cold start: < 500 ms p95 ---
const coldDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-bench-skill-index-cold-'))
try {
  makeLibrary(coldDir, 500, 20, 10)
  const coldSamples: number[] = []
  for (let i = 0; i < 5; i++) {
    fs.rmSync(skillIndexPath(coldDir), { force: true })
    const started = performance.now()
    const skills = await refreshSkillIndex(coldDir)
    coldSamples.push(performance.now() - started)
    if (Object.keys(skills.index.skills).length !== 500) {
      throw new Error('cold build lost skills')
    }
  }
  budget('M24 cold start for 500 skills', p95(coldSamples), 500)
} finally {
  fs.rmSync(coldDir, { recursive: true, force: true })
}
