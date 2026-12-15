/**
 * M148 walkthrough — team skill repositories: git-backed sharing and sync.
 *
 *   M148 (milestones/M148.md): "Sync engine (pull, pin to tag/commit,
 *   diff on update)." / "Namespaces and precedence (org/team/user)." /
 *   "Policy: required skills and banned skills lists."
 *
 * Run: node examples/skill-repos.mts
 */
import {
  acceptRepoSkills,
  checkTeamPolicy,
  parseTeamRepoConfig,
  parseTeamSkillPolicy,
  planRepoSync,
  resolveSkillPrecedence,
  type RepoSyncOutcome,
  type SkillSourceEntry,
} from '../packages/core/src/index.ts'

const skill = (name: string, tag: string): string =>
  ['---', 'name: ' + name, 'description: d', '---', '', 'body ' + tag, ''].join('\n')

// 1. The config: namespaces, priorities, pinning, keychain references.
const config = parseTeamRepoConfig({
  repos: [
    {
      id: 'acme-org',
      url: 'https://git.example.com/acme/skills.git',
      namespace: 'org',
      priority: 2,
    },
    {
      id: 'acme-team',
      url: 'https://git.example.com/acme/team-skills.git',
      namespace: 'team',
      priority: 1,
      pin: { kind: 'tag', value: 'v1.2.0' },
    },
    {
      id: 'me',
      url: 'https://git.example.com/me/skills.git',
      namespace: 'user',
      priority: 1,
      authRef: 'keychain:team-token',
    },
  ],
})
console.log(
  'config:',
  config.ok ? config.config.repos.map((r) => r.namespace + ':' + r.id).join(', ') : config.reason
)

// 2. The sync plan: staged pending with diffs, never auto-applied.
const caches = new Map()
const res = await planRepoSync(config.ok ? config.config : { repos: [] }, null, caches, {
  now: 400_000,
  fetch: async (repo) => ({
    status: 'ok',
    ref: 'sha-' + repo.id,
    files: [
      { path: 'skills/lint-commit/SKILL.md', content: skill('lint-commit', 'org-v1') },
      { path: 'skills/lint-commit/SKILL.md', content: skill('lint-commit', 'user-v1') },
      { path: 'skills/review-pr/SKILL.md', content: skill('review-pr', 'v1') },
    ],
  }),
})
if (res.ok) {
  for (const repo of res.outcome.repos) {
    console.log(
      repo.repoId +
        ': pending=' +
        repo.pending.map((p) => p.status + ':' + p.name).join(', ') +
        ' fp=' +
        repo.fingerprint
    )
  }
  console.log(
    'applied (must be empty):',
    res.outcome.repos.flatMap((r) => r.applied)
  )

  // 3. The accept gate: the fingerprint echoes the staged plan.
  const outcome: RepoSyncOutcome = res.outcome
  const staged = outcome.repos.find((r) => r.pending.length > 0)!
  const ok = acceptRepoSkills(outcome, ['lint-commit'], staged.fingerprint)
  console.log('accept:', ok.ok ? ok.steps.map((s) => s.repo + '/' + s.name).join(', ') : ok.reason)
  const stale = acceptRepoSkills(outcome, ['lint-commit'], '00000000')
  console.log('stale fingerprint:', stale.ok ? 'ACCEPTED (must never happen)' : stale.reason)
}

// 4. The precedence: user > team > org, deterministic + documented.
const entries: SkillSourceEntry[] = [
  { namespace: 'org', repoId: 'acme-org', priority: 2, name: 'lint-commit' },
  { namespace: 'user', repoId: 'me', priority: 1, name: 'lint-commit' },
  { namespace: 'team', repoId: 'acme-team', priority: 1, name: 'lint-commit' },
]
const verdict = resolveSkillPrecedence(entries)
console.log(
  'precedence:',
  verdict?.winner.repoId,
  '<— user wins; shadowed:',
  verdict?.shadowed.map((s) => s.repoId).join(', ')
)

// 5. The policy: required + banned.
const policy = parseTeamSkillPolicy({ required: ['lint-commit'], banned: ['auto-send'] })
const names = ['lint-commit', 'auto-send']
console.log(
  'policy violations:',
  policy.ok ? checkTeamPolicy(names, policy.policy).violations : policy.reason
)

console.log('\nM148 example complete.')
