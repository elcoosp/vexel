/**
 * M148 bench — the team-repo surface under the plan's shapes.
 *
 *   M148 (milestones/M148.md): "Sync engine (pull, pin to tag/commit,
 *   diff on update)." / "Namespaces and precedence (org/team/user)."
 *
 * The plan pins no numeric budget for this milestone; the bench pins the
 * shapes honestly: the config parse, the precedence resolution and the
 * policy check are µs-scale, and the staged sync plan over an in-memory
 * git port (no wire) stays µs-scale. Run: `pnpm bench` (root) or
 * `node packages/companion/bench/skill-repos.bench.ts`.
 */
import {
  checkTeamPolicy,
  parseTeamRepoConfig,
  parseTeamSkillPolicy,
  planRepoSync,
  resolveSkillPrecedence,
  type SkillSourceEntry,
} from '@vexel/core'

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

let ok = true
function check(label: string, value: number, budget: number): void {
  if (value > budget) ok = false
  console.log(
    '  ' +
      label +
      ' p95: ' +
      value.toFixed(4) +
      ' ms (budget ' +
      budget +
      ' ms)' +
      (value > budget ? ' — FAIL' : '')
  )
}

const SKILL = (name: string): string =>
  ['---', 'name: ' + name, 'description: bench fixture', '---', '', 'body ' + name, ''].join('\n')

const config = parseTeamRepoConfig({
  repos: Array.from({ length: 8 }, (_, i) => ({
    id: 'repo-' + String(i),
    url: 'https://git.example.com/acme/' + String(i) + '.git',
    namespace: (['org', 'team', 'user'] as const)[i % 3]!,
    priority: i % 5,
  })),
})
if (!config.ok) throw new Error('fixture must parse')

const configSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  parseTeamRepoConfig(config.config)
  configSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('config parse (8 repos)', p95(configSamples), 0.2)

const entries: SkillSourceEntry[] = []
for (let i = 0; i < 24; i++) {
  entries.push({
    namespace: (['org', 'team', 'user'] as const)[i % 3]!,
    repoId: 'repo-' + String(i % 8),
    priority: i % 5,
    name: 'skill-' + String(i),
  })
}
const precSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  for (const e of entries) resolveSkillPrecedence(entries.filter((x) => x.name === e.name))
  precSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('precedence resolution (24 sources)', p95(precSamples), 0.5)

const policy = parseTeamSkillPolicy({ required: ['skill-0'], banned: ['skill-1'] })
if (!policy.ok) throw new Error('fixture must parse')
const policySamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  checkTeamPolicy(
    entries.map((e) => e.name),
    policy.policy
  )
  policySamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('policy check (24 names)', p95(policySamples), 0.05)

// The staged sync plan over an in-memory port (no git, no wire).
const caches = new Map()
const syncSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  const res = await planRepoSync(config.config, policy.policy, caches, {
    now: 1_000_000 + i,
    fetch: async (repo) => ({
      status: 'ok',
      ref: 'sha-' + repo.id,
      files: Array.from({ length: 6 }, (_, k) => ({
        path: 'skills/skill-' + String(k) + '/SKILL.md',
        content: SKILL('skill-' + String(k)),
      })),
    }),
  })
  if (!res.ok) throw new Error('fixture must plan')
  syncSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('staged sync plan (8 repos × 6 skills, precedence + policy)', p95(syncSamples), 2)

if (!ok) {
  console.log('M148 skill-repos bench: FAIL')
  process.exit(1)
}
console.log('M148 skill-repos bench: ok')
