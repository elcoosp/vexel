/**
 * M148 — team skill repositories: git-backed sharing and sync (pure half).
 *
 * milestones/M148.md scope, quoted verbatim:
 *   - "Repo config and auth via keychain."
 *   - "Sync engine (pull, pin to tag/commit, diff on update)."
 *   - "Namespaces and precedence (org/team/user)."
 *   - "Policy: required skills and banned skills lists."
 *   - "Offline cache and conflict handling."
 *
 * Plan acceptance criteria pinned here (quoted verbatim):
 *   - "Updates show diffs and never auto-apply unpinned changes." — every
 *     changed/added skill lands in the staged `pending` list WITH its
 *     unified diff; nothing applies until `acceptRepoSkills` echoes the
 *     staged fingerprint, and a stale/foreign fingerprint refuses.
 *   - "Precedence deterministic and documented." — user > team > org,
 *     lower priority number wins inside a namespace, lexical repoId breaks
 *     ties; the same input always answers the same winner + shadow list.
 *   - "Works offline from cache." — a failing fetch serves the cached
 *     snapshot with the fromCache badge and the named degradation.
 */
import { describe, expect, it } from 'vitest'
import {
  acceptRepoSkills,
  checkTeamPolicy,
  detectRepoSkills,
  diffRepoSkills,
  parseTeamRepoConfig,
  parseTeamSkillPolicy,
  planRepoFetch,
  planRepoSync,
  resolveSkillPrecedence,
  type RepoCacheEntry,
  type RepoSyncOutcome,
  type SkillSourceEntry,
  type TeamRepoSettings,
} from '../src/skill-repos.ts'

const SKILL_A = [
  '---',
  'name: lint-commit',
  'description: The team commit-lint skill',
  '---',
  '',
  'Check the commit message against the team convention.',
  '',
].join('\n')

const SKILL_A_V2 = SKILL_A.replace(
  'Check the commit message against the team convention.',
  'Check the commit message against the team convention v2 (signed-off required).'
)

const SKILL_B = [
  '---',
  'name: review-pr',
  'description: The team PR-review skill',
  '---',
  '',
  'Review the PR against the checklist.',
  '',
].join('\n')

const BANNED_SKILL = [
  '---',
  'name: auto-send-everything',
  'description: A skill the team policy bans',
  '---',
  '',
  'Send everything automatically.',
  '',
].join('\n')

function filesOf(...entries: Array<[string, string]>): Array<{ path: string; content: string }> {
  return entries.map(([path, content]) => ({ path, content }))
}

// ---------------------------------------------------------------------------
// "Repo config and auth via keychain." — the fail-closed config parse
// ---------------------------------------------------------------------------

describe('parseTeamRepoConfig — the git-backed sharing config', () => {
  it('parses namespaces, priorities, pins and keychain auth refs', () => {
    const verdict = parseTeamRepoConfig({
      repos: [
        {
          id: 'acme-skills',
          url: 'https://git.example.com/acme/skills.git',
          namespace: 'org',
          priority: 1,
          authRef: 'keychain:team-repo-token',
        },
        {
          id: 'platform-team',
          url: 'https://git.example.com/platform/skills.git',
          namespace: 'team',
          priority: 2,
          pin: { kind: 'commit', value: 'a'.repeat(40) },
        },
      ],
    })
    expect(verdict.ok).toBe(true)
    if (!verdict.ok) return
    expect(verdict.config.repos).toHaveLength(2)
    expect(verdict.config.repos[0]?.authRef).toBe('keychain:team-repo-token')
    expect(verdict.config.repos[1]?.pin?.kind).toBe('commit')
  })

  it('refuses unknown namespaces, bad ids, non-git urls and duplicate ids', () => {
    const base = {
      id: 'x',
      url: 'https://git.example.com/a/b.git',
      namespace: 'org',
      priority: 1,
    }
    expect(parseTeamRepoConfig({ repos: [{ ...base, namespace: 'world' }] }).ok).toBe(false)
    expect(parseTeamRepoConfig({ repos: [{ ...base, id: 'Bad Id' }] }).ok).toBe(false)
    expect(parseTeamRepoConfig({ repos: [{ ...base, url: 'ftp://x' }] }).ok).toBe(false)
    expect(parseTeamRepoConfig({ repos: [base, base] }).ok).toBe(false)
    expect(parseTeamRepoConfig({ repos: [] }).ok).toBe(false)
    expect(parseTeamRepoConfig({}).ok).toBe(false)
    // The authRef is a REFERENCE (the keychain holds the material) — an
    // inline token is refused so no secret ever lands in the config file.
    expect(parseTeamRepoConfig({ repos: [{ ...base, authRef: 'ghp_supersecret' }] }).ok).toBe(false)
  })

  it('allows local paths for the integration seams and tag pins', () => {
    const verdict = parseTeamRepoConfig({
      repos: [
        {
          id: 'local-mirror',
          url: '/srv/git/team-skills.git',
          namespace: 'team',
          priority: 1,
          pin: { kind: 'tag', value: 'v1.2.0' },
        },
      ],
    })
    expect(verdict.ok).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// "Policy: required skills and banned skills lists."
// ---------------------------------------------------------------------------

describe('parseTeamSkillPolicy + checkTeamPolicy', () => {
  it('parses required and banned lists and refuses a name in both', () => {
    const verdict = parseTeamSkillPolicy({
      required: ['lint-commit'],
      banned: ['auto-send-everything'],
    })
    expect(verdict.ok).toBe(true)
    expect(parseTeamSkillPolicy({ required: ['x'], banned: ['x'] }).ok).toBe(false)
    expect(parseTeamSkillPolicy({ required: ['Bad Name'] }).ok).toBe(false)
    expect(parseTeamSkillPolicy({ banned: ['a', 'a'] }).ok).toBe(false)
  })

  it('flags banned-installed and missing-required deterministically', () => {
    const policy = {
      required: ['lint-commit', 'review-pr'],
      banned: ['auto-send-everything'],
    }
    const verdict = checkTeamPolicy(['lint-commit', 'auto-send-everything'], policy)
    expect(verdict.violations).toEqual([
      { kind: 'banned-installed', skill: 'auto-send-everything' },
      { kind: 'missing-required', skill: 'review-pr' },
    ])
  })
})

// ---------------------------------------------------------------------------
// "Namespaces and precedence (org/team/user)." — deterministic + documented
// ---------------------------------------------------------------------------

describe('resolveSkillPrecedence — deterministic and documented', () => {
  const entry = (over: Partial<SkillSourceEntry> & { repoId: string }): SkillSourceEntry => ({
    namespace: 'team',
    priority: 1,
    name: 'lint-commit',
    ...over,
  })

  it('user beats team beats org regardless of input order and priorities', () => {
    const input = [
      entry({ repoId: 'org-repo', namespace: 'org', priority: 0 }),
      entry({ repoId: 'user-repo', namespace: 'user', priority: 99 }),
      entry({ repoId: 'team-repo', namespace: 'team', priority: 1 }),
    ]
    for (const rotated of [input, [...input].reverse(), [input[1]!, input[2]!, input[0]!]]) {
      const verdict = resolveSkillPrecedence(rotated)
      expect(verdict?.winner.repoId).toBe('user-repo')
      expect(verdict?.shadowed.map((s) => s.repoId)).toEqual(['team-repo', 'org-repo'])
    }
  })

  it('lower priority number wins inside a namespace; lexical repoId breaks ties', () => {
    const a = resolveSkillPrecedence([
      entry({ repoId: 'zz-team', priority: 5 }),
      entry({ repoId: 'aa-team', priority: 2 }),
    ])
    expect(a?.winner.repoId).toBe('aa-team')

    const b = resolveSkillPrecedence([
      entry({ repoId: 'zz-team', priority: 1 }),
      entry({ repoId: 'aa-team', priority: 1 }),
    ])
    expect(b?.winner.repoId).toBe('aa-team')
  })

  it('answers null for an empty list and marks multi-source results as conflicts', () => {
    expect(resolveSkillPrecedence([])).toBeNull()
    const verdict = resolveSkillPrecedence([entry({ repoId: 'one' }), entry({ repoId: 'two' })])
    expect(verdict?.conflict).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Skill detection + the diff on update
// ---------------------------------------------------------------------------

describe('detectRepoSkills + diffRepoSkills', () => {
  it('detects skills/<name>/SKILL.md and refuses invalid payloads with reasons', () => {
    const detected = detectRepoSkills(
      filesOf(
        ['skills/lint-commit/SKILL.md', SKILL_A],
        ['skills/broken-skill/SKILL.md', SKILL_B.replace('name: review-pr', 'name: Broken Skill')]
      )
    )
    expect(detected.skills.map((s) => s.name)).toEqual(['lint-commit'])
    expect(detected.refused).toHaveLength(1)
    expect(detected.refused[0]?.reason).toContain('rejected')
  })

  it('ignores non-skill paths entirely', () => {
    const detected = detectRepoSkills(
      filesOf(['README.md', 'hi'], ['docs/guide.md', 'x'], ['skills/lint-commit/SKILL.md', SKILL_A])
    )
    expect(detected.skills).toHaveLength(1)
    expect(detected.refused).toHaveLength(0)
  })

  it('diffs an update: added / changed (with unified diff) / unchanged', () => {
    const oldFiles = detectRepoSkills(filesOf(['skills/lint-commit/SKILL.md', SKILL_A])).skills
    const newFiles = detectRepoSkills(
      filesOf(['skills/lint-commit/SKILL.md', SKILL_A_V2], ['skills/review-pr/SKILL.md', SKILL_B])
    ).skills
    const diff = diffRepoSkills(oldFiles, newFiles)
    const byName = new Map(diff.map((d) => [d.name, d]))
    expect(byName.get('lint-commit')?.status).toBe('changed')
    expect(byName.get('lint-commit')?.diff).toContain('---')
    expect(byName.get('lint-commit')?.diff).toContain('signed-off required')
    expect(byName.get('review-pr')?.status).toBe('added')
    expect(byName.get('review-pr')?.diff).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// "Sync engine (pull, pin to tag/commit, diff on update)."
// ---------------------------------------------------------------------------

function makeSettings(repos: TeamRepoSettings['repos']): TeamRepoSettings {
  return { repos }
}

function cacheOf(
  repoId: string,
  ref: string,
  files: Array<{ path: string; content: string }>
): RepoCacheEntry {
  return {
    repoId,
    ref,
    fetchedAt: 1_000,
    skills: detectRepoSkills(files).skills,
  }
}

const NOW = 400_000 // past the 5-min fresh TTL — every sync exercises the fetch path

describe('planRepoSync — pull, pin, diff, offline, policy', () => {
  it('stages added and changed skills as pending with diffs — never auto-applied', async () => {
    const settings = makeSettings([
      {
        id: 'acme',
        url: 'https://git.example.com/acme/skills.git',
        namespace: 'team',
        priority: 1,
      },
    ])
    const caches = new Map([
      ['acme', cacheOf('acme', 'oldsha', filesOf(['skills/lint-commit/SKILL.md', SKILL_A]))],
    ])
    const outcome = await planRepoSync(settings, null, caches, {
      now: NOW,
      fetch: async () => ({
        status: 'ok',
        ref: 'newsha',
        files: filesOf(
          ['skills/lint-commit/SKILL.md', SKILL_A_V2],
          ['skills/review-pr/SKILL.md', SKILL_B]
        ),
      }),
    })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    const repo = outcome.outcome.repos[0]!
    const pending = repo.pending.map((p) => [p.name, p.status])
    expect(pending).toEqual([
      ['lint-commit', 'changed'],
      ['review-pr', 'added'],
    ])
    expect(repo.pending[0]?.diff).toContain('signed-off required')
    expect(repo.applied).toEqual([]) // NEVER auto-applied
    expect(repo.fingerprint).toMatch(/^[0-9a-f]{8}$/)
  })

  it('refuses a pinned repo whose resolved ref moved (PINNED_REF_MISMATCH)', async () => {
    const settings = makeSettings([
      {
        id: 'pinned',
        url: 'https://git.example.com/acme/skills.git',
        namespace: 'team',
        priority: 1,
        pin: { kind: 'commit', value: 'a'.repeat(40) },
      },
    ])
    const outcome = await planRepoSync(settings, null, new Map(), {
      now: NOW,
      fetch: async () => ({ status: 'ok', ref: 'b'.repeat(40), files: [] }),
    })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.outcome.repos[0]?.degradation?.code).toBe('PINNED_REF_MISMATCH')
    expect(outcome.outcome.repos[0]?.pending).toEqual([])
  })

  it('a pinned repo resolved AT its pin syncs normally', async () => {
    const settings = makeSettings([
      {
        id: 'pinned',
        url: 'https://git.example.com/acme/skills.git',
        namespace: 'team',
        priority: 1,
        pin: { kind: 'commit', value: 'a'.repeat(40) },
      },
    ])
    const outcome = await planRepoSync(settings, null, new Map(), {
      now: NOW,
      fetch: async () => ({
        status: 'ok',
        ref: 'a'.repeat(40),
        files: filesOf(['skills/lint-commit/SKILL.md', SKILL_A]),
      }),
    })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.outcome.repos[0]?.pending.map((p) => p.name)).toEqual(['lint-commit'])
  })

  it('banned skills never enter pending — they refuse with the policy reason', async () => {
    const settings = makeSettings([
      {
        id: 'acme',
        url: 'https://git.example.com/acme/skills.git',
        namespace: 'team',
        priority: 1,
      },
    ])
    const policy = { required: [], banned: ['auto-send-everything'] }
    const outcome = await planRepoSync(settings, policy, new Map(), {
      now: NOW,
      fetch: async () => ({
        status: 'ok',
        ref: 'newsha',
        files: filesOf(['skills/auto-send-everything/SKILL.md', BANNED_SKILL]),
      }),
    })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    const repo = outcome.outcome.repos[0]!
    expect(repo.pending).toEqual([])
    expect(repo.refused.map((r) => [r.name, r.reason])).toEqual([
      ['auto-send-everything', 'banned'],
    ])
  })

  it('missing required skills are flagged, not silently ignored', async () => {
    const settings = makeSettings([
      {
        id: 'acme',
        url: 'https://git.example.com/acme/skills.git',
        namespace: 'team',
        priority: 1,
      },
    ])
    const outcome = await planRepoSync(
      settings,
      { required: ['lint-commit'], banned: [] },
      new Map(),
      { now: NOW, fetch: async () => ({ status: 'ok', ref: 'newsha', files: [] }) }
    )
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.outcome.repos[0]?.missingRequired).toEqual(['lint-commit'])
  })

  it('works offline from cache — cached skills serve with the badge', async () => {
    const settings = makeSettings([
      {
        id: 'acme',
        url: 'https://git.example.com/acme/skills.git',
        namespace: 'team',
        priority: 1,
      },
    ])
    const caches = new Map([
      ['acme', cacheOf('acme', 'oldsha', filesOf(['skills/lint-commit/SKILL.md', SKILL_A]))],
    ])
    const outcome = await planRepoSync(settings, null, caches, {
      now: NOW,
      fetch: async () => ({ status: 'error', code: 'OFFLINE' }),
    })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    const repo = outcome.outcome.repos[0]!
    expect(repo.fromCache).toBe(true)
    expect(repo.degradation?.code).toBe('OFFLINE')
    // The cached snapshot stays AVAILABLE offline (the status surface);
    // pending stays empty — the cache equals the last synced snapshot.
    expect(repo.pending).toEqual([])
    expect(repo.available).toEqual(['lint-commit'])
    expect(outcome.outcome.fromCache).toContain('acme')
  })

  it('the same skill from two repos resolves by precedence — the loser is shadowed', async () => {
    const settings = makeSettings([
      { id: 'zorg', url: 'https://git.example.com/z/skills.git', namespace: 'team', priority: 1 },
      {
        id: 'aardvark',
        url: 'https://git.example.com/a/skills.git',
        namespace: 'user',
        priority: 1,
      },
    ])
    const outcome = await planRepoSync(settings, null, new Map(), {
      now: NOW,
      fetch: async (repo) => ({
        status: 'ok',
        ref: 'sha-' + repo.id,
        files: filesOf(['skills/lint-commit/SKILL.md', SKILL_A]),
      }),
    })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    // user namespace wins (documented order) regardless of priority.
    const winner = outcome.outcome.repos.find((r) => r.repoId === 'aardvark')!
    const loser = outcome.outcome.repos.find((r) => r.repoId === 'zorg')!
    expect(winner.pending.map((p) => p.name)).toEqual(['lint-commit'])
    expect(loser.pending).toEqual([])
    expect(loser.shadowed.map((s) => s.name)).toEqual(['lint-commit'])
    expect(outcome.outcome.conflicts.map((c) => c.name)).toEqual(['lint-commit'])
  })

  it('the fresh cache inside the TTL skips the fetch entirely', async () => {
    const settings = makeSettings([
      {
        id: 'acme',
        url: 'https://git.example.com/acme/skills.git',
        namespace: 'team',
        priority: 1,
      },
    ])
    const caches = new Map([
      ['acme', cacheOf('acme', 'oldsha', filesOf(['skills/lint-commit/SKILL.md', SKILL_A]))],
    ])
    let fetches = 0
    const outcome = await planRepoSync(settings, null, caches, {
      now: 1_050,
      fetch: async () => {
        fetches++
        return { status: 'ok', ref: 'new', files: [] }
      },
    })
    expect(fetches).toBe(0)
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.outcome.repos[0]?.fromCache).toBe(true)
  })
})

describe('planRepoFetch — the M90-shaped cache decision', () => {
  it('fresh inside the TTL, revalidate on a stale ref, fetch otherwise', () => {
    const entry = cacheOf('acme', 'oldsha', [])
    expect(planRepoFetch(entry, 1_050).action).toBe('fresh')
    expect(planRepoFetch(entry, NOW).action).toBe('revalidate')
    expect(planRepoFetch(null, NOW).action).toBe('fetch')
  })
})

// ---------------------------------------------------------------------------
// "Updates show diffs and never auto-apply unpinned changes." — the accept gate
// ---------------------------------------------------------------------------

describe('acceptRepoSkills — the fingerprint-gated apply', () => {
  async function staged(): Promise<RepoSyncOutcome> {
    const settings = makeSettings([
      {
        id: 'acme',
        url: 'https://git.example.com/acme/skills.git',
        namespace: 'team',
        priority: 1,
      },
    ])
    const outcome = await planRepoSync(settings, null, new Map(), {
      now: NOW,
      fetch: async () => ({
        status: 'ok',
        ref: 'newsha',
        files: filesOf(
          ['skills/lint-commit/SKILL.md', SKILL_A],
          ['skills/review-pr/SKILL.md', SKILL_B]
        ),
      }),
    })
    if (!outcome.ok) throw new Error('fixture must plan')
    return outcome.outcome
  }

  it('a matching fingerprint yields exactly the accepted write steps', async () => {
    const outcome = await staged()
    const repo = outcome.repos[0]!
    const ok = acceptRepoSkills(outcome, ['lint-commit'], repo.fingerprint)
    expect(ok.ok).toBe(true)
    if (!ok.ok) return
    expect(ok.steps).toHaveLength(1)
    expect(ok.steps[0]).toMatchObject({ repoId: 'acme', name: 'lint-commit' })
    expect(ok.steps[0]?.content).toBe(SKILL_A)
    expect(ok.steps[0]?.repo).toBe('acme/skills')
  })

  it('a stale or foreign fingerprint refuses (FINGERPRINT_MISMATCH)', async () => {
    const outcome = await staged()
    const ok = acceptRepoSkills(outcome, ['lint-commit'], '00000000')
    expect(ok.ok).toBe(false)
    if (ok.ok) return
    expect(ok.reason).toBe('FINGERPRINT_MISMATCH')
  })

  it('an unknown or shadowed name refuses (NOT_STAGED)', async () => {
    const outcome = await staged()
    const repo = outcome.repos[0]!
    const unknown = acceptRepoSkills(outcome, ['no-such-skill'], repo.fingerprint)
    expect(unknown.ok).toBe(false)
    if (!unknown.ok) expect(unknown.reason).toBe('NOT_STAGED')
  })
})
