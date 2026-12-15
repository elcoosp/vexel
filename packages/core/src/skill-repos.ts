/**
 * core/skill-repos — the M148 team skill repositories (pure half).
 *
 * M148 (milestones/M148.md) scope, quoted verbatim:
 *   - "Repo config and auth via keychain."
 *   - "Sync engine (pull, pin to tag/commit, diff on update)."
 *   - "Namespaces and precedence (org/team/user)."
 *   - "Policy: required skills and banned skills lists."
 *   - "Offline cache and conflict handling."
 *
 * Plan acceptance criteria pinned here (quoted verbatim):
 *   - "Updates show diffs and never auto-apply unpinned changes." — the
 *     sync plan stages every added/changed skill in `pending` WITH its
 *     unified diff (the M17 unifiedDiff); `applied` is structurally
 *     empty. The only apply path is acceptRepoSkills echoing the staged
 *     fingerprint — a stale/foreign fingerprint refuses
 *     (FINGERPRINT_MISMATCH).
 *   - "Precedence deterministic and documented." — user > team > org,
 *     lower priority number wins inside a namespace, lexical repoId
 *     breaks ties; the same input always answers the same winner +
 *     shadow list (docs/skill-repos.md).
 *   - "Works offline from cache." — a failing fetch serves the cached
 *     snapshot with the fromCache badge and the named degradation, the
 *     M90 stale-while-revalidate shape.
 *
 * Design decisions (ADR 0111): the engine is a pure orchestrator over an
 * injected git fetch port — the core never touches network, clock or
 * filesystem; the companion service (packages/companion/src/services/
 * skill-repos.ts) executes git with pinned argv over local remotes and
 * the keychain resolves authRef MATERIALS that never enter the config.
 * The authRef grammar forbids inline tokens (a secret can never land in
 * the 0600 config file). Skills ride the M88 parser (fail-closed per
 * file) and the M17 unifiedDiff shows what changed; team-repo installs
 * produce the SAME M23 quarantined receipt shape (real owner/repo +
 * pinned commit) as remote installs.
 */

import { unifiedDiff } from './write-plan.ts'
import { parseSkillV2 } from './skills-v2.ts'

// ---------------------------------------------------------------------------
// "Repo config and auth via keychain."
// ---------------------------------------------------------------------------

export const TEAM_REPO_NAMESPACES = ['org', 'team', 'user'] as const

export type TeamRepoNamespace = (typeof TEAM_REPO_NAMESPACES)[number]

/** One configured team repo. Lower `priority` merges first per namespace. */
export interface TeamRepoConfig {
  readonly id: string
  /** https(s) git url — or a local path for the integration seams. */
  readonly url: string
  readonly namespace: TeamRepoNamespace
  readonly priority: number
  /** Pin the sync to a tag or a 40-hex commit; moves refuse. */
  readonly pin?: { readonly kind: 'tag' | 'commit'; readonly value: string }
  /**
   * The keychain REFERENCE holding the credential ("auth via keychain") —
   * never inline material; the grammar refuses anything that is not a
   * `keychain:` reference so no secret lands in the config file.
   */
  readonly authRef?: string
}

export interface TeamRepoSettings {
  readonly repos: readonly TeamRepoConfig[]
}

export type TeamRepoConfigParse =
  | { readonly ok: true; readonly config: TeamRepoSettings }
  | { readonly ok: false; readonly reason: string }

const REPO_ID_RE = /^[a-z0-9][a-z0-9-]*$/
const SKILL_ID_RE = /^[a-z0-9][a-z0-9-]*$/
const COMMIT_RE = /^[0-9a-f]{40}$/

function isRepoUrl(url: string): boolean {
  return /^https?:\/\//.test(url) || url.startsWith('/') || url.startsWith('file://')
}

/** Parse the team-repo config, fail-closed (the M90 config discipline). */
export function parseTeamRepoConfig(input: unknown): TeamRepoConfigParse {
  const reposRaw =
    typeof input === 'object' &&
    input !== null &&
    Array.isArray((input as { repos?: unknown }).repos)
      ? (input as { repos: unknown[] }).repos
      : undefined
  if (reposRaw === undefined) {
    return { ok: false, reason: 'team-repo config must be an object with a repos array' }
  }
  const repos: TeamRepoConfig[] = []
  const seen = new Set<string>()
  for (const [index, raw] of reposRaw.entries()) {
    if (typeof raw !== 'object' || raw === null) {
      return { ok: false, reason: 'repo ' + String(index) + ' must be an object' }
    }
    const rec = raw as Record<string, unknown>
    const id = typeof rec['id'] === 'string' ? rec['id'] : ''
    if (!REPO_ID_RE.test(id)) {
      return {
        ok: false,
        reason: 'repo ' + String(index) + ' needs a kebab id — got: ' + JSON.stringify(id),
      }
    }
    const url = typeof rec['url'] === 'string' ? rec['url'].trim() : ''
    if (!isRepoUrl(url)) {
      return { ok: false, reason: 'repo ' + id + ' needs an http(s) url or a local path' }
    }
    const namespace = rec['namespace']
    if (
      typeof namespace !== 'string' ||
      !(TEAM_REPO_NAMESPACES as readonly string[]).includes(namespace)
    ) {
      return {
        ok: false,
        reason:
          'repo ' +
          id +
          ' needs a namespace — expected one of ' +
          TEAM_REPO_NAMESPACES.join(', ') +
          ' — got: ' +
          JSON.stringify(namespace),
      }
    }
    const priority = rec['priority']
    if (typeof priority !== 'number' || !Number.isInteger(priority)) {
      return { ok: false, reason: 'repo ' + id + ' needs an integer priority' }
    }
    let pin: TeamRepoConfig['pin']
    const rawPin = rec['pin']
    if (rawPin !== undefined) {
      if (typeof rawPin !== 'object' || rawPin === null) {
        return { ok: false, reason: 'repo ' + id + ' pin must be an object' }
      }
      const pinRec = rawPin as Record<string, unknown>
      const kind = pinRec['kind']
      const value = pinRec['value']
      if ((kind !== 'tag' && kind !== 'commit') || typeof value !== 'string' || value === '') {
        return { ok: false, reason: 'repo ' + id + ' pin needs kind tag|commit and a value' }
      }
      if (kind === 'commit' && !COMMIT_RE.test(value)) {
        return { ok: false, reason: 'repo ' + id + ' pin.commit needs a 40-hex sha' }
      }
      pin = { kind, value }
    }
    let authRef: string | undefined
    const rawAuth = rec['authRef']
    if (rawAuth !== undefined) {
      if (typeof rawAuth !== 'string' || !rawAuth.startsWith('keychain:')) {
        return {
          ok: false,
          reason:
            'repo ' + id + ' authRef must be a keychain: reference — inline secrets are refused',
        }
      }
      authRef = rawAuth
    }
    if (seen.has(id)) {
      return { ok: false, reason: 'duplicate repo id: ' + id }
    }
    seen.add(id)
    repos.push({
      id,
      url,
      namespace: namespace as TeamRepoNamespace,
      priority,
      ...(pin !== undefined ? { pin } : {}),
      ...(authRef !== undefined ? { authRef } : {}),
    })
  }
  if (repos.length === 0) {
    return { ok: false, reason: 'team-repo config lists no repos' }
  }
  return { ok: true, config: { repos } }
}

// ---------------------------------------------------------------------------
// "Policy: required skills and banned skills lists."
// ---------------------------------------------------------------------------

export interface TeamSkillPolicy {
  readonly required: readonly string[]
  readonly banned: readonly string[]
}

export type TeamSkillPolicyParse =
  | { readonly ok: true; readonly policy: TeamSkillPolicy }
  | { readonly ok: false; readonly reason: string }

export function parseTeamSkillPolicy(input: unknown): TeamSkillPolicyParse {
  if (typeof input !== 'object' || input === null) {
    return { ok: false, reason: 'policy must be an object with required/banned arrays' }
  }
  const rec = input as Record<string, unknown>
  const read = (key: 'required' | 'banned'): string[] | null => {
    const arr = rec[key]
    if (arr === undefined) return []
    if (!Array.isArray(arr)) return null
    const out: string[] = []
    for (const item of arr) {
      if (typeof item !== 'string' || !SKILL_ID_RE.test(item)) return null
      out.push(item)
    }
    if (new Set(out).size !== out.length) return null
    return out
  }
  const required = read('required')
  const banned = read('banned')
  if (required === null || banned === null) {
    return {
      ok: false,
      reason: 'policy lists must be arrays of kebab skill ids without duplicates',
    }
  }
  for (const name of required) {
    if (banned.includes(name)) {
      return { ok: false, reason: 'policy cannot require and ban the same skill: ' + name }
    }
  }
  return { ok: true, policy: { required, banned } }
}

export type PolicyViolation =
  | { readonly kind: 'missing-required'; readonly skill: string }
  | { readonly kind: 'banned-installed'; readonly skill: string }

/** The policy verdict over the installed/staged skill names (deterministic). */
export function checkTeamPolicy(
  names: readonly string[],
  policy: TeamSkillPolicy | null
): { readonly violations: readonly PolicyViolation[] } {
  if (policy === null) return { violations: [] }
  const violations: PolicyViolation[] = []
  for (const skill of policy.banned) {
    if (names.includes(skill)) violations.push({ kind: 'banned-installed', skill })
  }
  for (const skill of policy.required) {
    if (!names.includes(skill)) violations.push({ kind: 'missing-required', skill })
  }
  return { violations }
}

// ---------------------------------------------------------------------------
// "Namespaces and precedence (org/team/user)." — deterministic + documented
// ---------------------------------------------------------------------------

export const SKILL_PRECEDENCE_ORDER =
  'user > team > org; lower priority number wins inside a namespace; lexical repoId breaks ties'

export interface SkillSourceEntry {
  readonly namespace: TeamRepoNamespace
  readonly repoId: string
  readonly priority: number
  readonly name: string
}

export interface PrecedenceVerdict {
  readonly winner: SkillSourceEntry
  /** The losing sources in the deterministic precedence order. */
  readonly shadowed: readonly SkillSourceEntry[]
  /** True when more than one source offered the same skill. */
  readonly conflict: boolean
}

const NAMESPACE_RANK: Record<TeamRepoNamespace, number> = { user: 0, team: 1, org: 2 }

/**
 * Resolve one skill's owning source. Deterministic per
 * SKILL_PRECEDENCE_ORDER — the same input answers the same winner, the
 * shadow list ordered after it, and the conflict flag the UI surfaces.
 */
export function resolveSkillPrecedence(
  entries: readonly SkillSourceEntry[]
): PrecedenceVerdict | null {
  if (entries.length === 0) return null
  const ordered = [...entries].sort((a, b) => {
    const ns = NAMESPACE_RANK[a.namespace] - NAMESPACE_RANK[b.namespace]
    if (ns !== 0) return ns
    if (a.priority !== b.priority) return a.priority - b.priority
    return a.repoId.localeCompare(b.repoId)
  })
  const winner = ordered[0]!
  return { winner, shadowed: ordered.slice(1), conflict: entries.length > 1 }
}

// ---------------------------------------------------------------------------
// The cache — "Offline cache and conflict handling." (the M90 shape)
// ---------------------------------------------------------------------------

/** The fresh window a cache entry serves without touching git. */
export const REPO_FRESH_TTL_MS = 5 * 60_000

/** One detected skill file from a repo snapshot. */
export interface RepoSkillFile {
  readonly name: string
  readonly path: string
  readonly content: string
}

export interface RepoCacheEntry {
  readonly repoId: string
  /** The resolved commit the snapshot was taken at. */
  readonly ref: string
  readonly fetchedAt: number
  readonly skills: readonly RepoSkillFile[]
}

export type RepoFetchDecision =
  | { readonly action: 'fresh' }
  | { readonly action: 'revalidate' }
  | { readonly action: 'fetch' }

/** The pure revalidation decision (fresh / revalidate / fetch — M90 shape). */
export function planRepoFetch(cache: RepoCacheEntry | null, now: number): RepoFetchDecision {
  if (cache === null) return { action: 'fetch' }
  if (now - cache.fetchedAt < REPO_FRESH_TTL_MS) return { action: 'fresh' }
  return { action: 'revalidate' }
}

// ---------------------------------------------------------------------------
// Skill detection + the diff on update
// ---------------------------------------------------------------------------

export interface RepoRefusal {
  readonly path: string
  readonly reason: string
}

/**
 * Detect `skills/<name>/SKILL.md` files in a snapshot; every candidate
 * validates through the M88 parser (fail-closed per file — an invalid
 * skill refuses with the reason and never reaches the pending list).
 */
export function detectRepoSkills(
  files: readonly { readonly path: string; readonly content: string }[]
): { readonly skills: readonly RepoSkillFile[]; readonly refused: readonly RepoRefusal[] } {
  const skills: RepoSkillFile[] = []
  const refused: RepoRefusal[] = []
  for (const file of files) {
    const match = /^skills\/([a-z0-9][a-z0-9-]*)\/SKILL\.md$/.exec(file.path)
    if (match === null) continue
    const parsed = parseSkillV2(file.content, match[1] ?? '')
    if (!parsed.ok) {
      const first = parsed.violations[0]
      refused.push({
        path: file.path,
        reason:
          'skill payload rejected: ' +
          (first?.field === ''
            ? ''
            : first?.field !== undefined && first?.field !== ''
              ? first.field + ': '
              : '') +
          (first?.reason ?? 'invalid skill'),
      })
      continue
    }
    skills.push({ name: parsed.meta.name, path: file.path, content: file.content })
  }
  return { skills, refused }
}

export interface RepoSkillDiff {
  readonly name: string
  readonly status: 'added' | 'changed' | 'unchanged'
  /** The unified diff for changed skills (null for added/unchanged). */
  readonly diff: string | null
}

/** Diff the previous snapshot's skills against the new one (the update view). */
export function diffRepoSkills(
  oldSkills: readonly RepoSkillFile[],
  newSkills: readonly RepoSkillFile[]
): readonly RepoSkillDiff[] {
  const oldByName = new Map(oldSkills.map((s) => [s.name, s]))
  const out: RepoSkillDiff[] = []
  for (const skill of newSkills) {
    const prev = oldByName.get(skill.name)
    if (prev === undefined) {
      out.push({ name: skill.name, status: 'added', diff: null })
    } else if (prev.content === skill.content) {
      out.push({ name: skill.name, status: 'unchanged', diff: null })
    } else {
      out.push({
        name: skill.name,
        status: 'changed',
        diff: unifiedDiff(prev.content, skill.content),
      })
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// The sync orchestrator — pull, pin, diff, policy, precedence
// ---------------------------------------------------------------------------

export type RepoErrorCode = 'OFFLINE' | 'PINNED_REF_MISMATCH' | 'HTTP' | 'GIT' | 'INVALID_CONFIG'

export function describeRepoError(code: RepoErrorCode, repoId = 'repo'): string {
  switch (code) {
    case 'OFFLINE':
      return 'repo ' + repoId + ' is unreachable — the cached snapshot is shown with a badge'
    case 'PINNED_REF_MISMATCH':
      return 'repo ' + repoId + ' moved past its pin — update the pin deliberately to sync'
    case 'HTTP':
      return 'repo ' + repoId + ' answered with an HTTP error'
    case 'GIT':
      return 'repo ' + repoId + ' failed the git operation'
    case 'INVALID_CONFIG':
      return 'repo ' + repoId + ' has an invalid team-repo config'
  }
}

/** What the injected git port answers for one repo. */
export type RepoFetchResult =
  | {
      readonly status: 'ok'
      readonly ref: string
      readonly files: readonly { readonly path: string; readonly content: string }[]
    }
  | { readonly status: 'not-modified' }
  | { readonly status: 'error'; readonly code: RepoErrorCode }

export interface RepoSyncPorts {
  readonly now: number
  /** The git transport seam — the companion binds the real pinned argv. */
  readonly fetch: (
    repo: TeamRepoConfig,
    opts: { readonly etag: string | null }
  ) => Promise<RepoFetchResult>
}

export interface RepoPendingSkill {
  readonly name: string
  readonly status: 'added' | 'changed'
  readonly path: string
  readonly content: string
  readonly diff: string | null
}

export interface RepoRefusedSkill {
  readonly name: string
  readonly reason: 'banned' | 'invalid' | 'shadowed'
  readonly detail: string
}

export interface RepoSyncRepoOutcome {
  readonly repoId: string
  /** The configured url (the M23 receipt provenance source). */
  readonly url: string
  readonly namespace: TeamRepoNamespace
  readonly ref: string
  readonly fromCache: boolean
  readonly degradation: { readonly code: RepoErrorCode; readonly message: string } | null
  /** The staged (never applied) added/changed skills with their diffs. */
  readonly pending: readonly RepoPendingSkill[]
  readonly applied: readonly never[]
  readonly refused: readonly RepoRefusedSkill[]
  readonly shadowed: readonly RepoSkillFile[]
  readonly missingRequired: readonly string[]
  /** The staged fingerprint the accept call must echo (fnv1a 32). */
  readonly fingerprint: string
  /** The skill names the snapshot offers (the offline status surface). */
  readonly available: readonly string[]
}

export interface RepoSyncOutcome {
  readonly repos: readonly RepoSyncRepoOutcome[]
  readonly fromCache: readonly string[]
  readonly conflicts: readonly { readonly name: string; readonly repoId: string }[]
  readonly policyViolations: readonly PolicyViolation[]
}

/** Deterministic FNV-1a 32-bit over a string (the staged fingerprint). */
function fnv1a32(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/**
 * Plan the sync across every configured repo: fresh cache inside the TTL
 * (badge), revalidate/fetch otherwise, a failing fetch serves the cache
 * WITH the named degradation, a pinned repo past its pin refuses the
 * update (PINNED_REF_MISMATCH), banned skills never enter pending, the
 * same skill across repos resolves by the documented precedence (the
 * loser is shadowed, never installed), and NOTHING auto-applies — every
 * change is a staged pending row with its diff.
 */
export async function planRepoSync(
  settings: TeamRepoSettings,
  policy: TeamSkillPolicy | null,
  caches: Map<string, RepoCacheEntry>,
  ports: RepoSyncPorts
): Promise<
  | { readonly ok: true; readonly outcome: RepoSyncOutcome }
  | { readonly ok: false; readonly reason: string }
> {
  const fromCache: string[] = []
  const conflicts: { name: string; repoId: string }[] = []
  const repos = [...settings.repos].sort((a, b) => a.priority - b.priority)
  // The PRE-sync snapshots — the diff baseline (the first pass refreshes
  // the cache, so the baseline must be captured before any fetch lands).
  const baseline = new Map<string, readonly RepoSkillFile[]>(
    [...caches.entries()].map(([id, entry]) => [id, entry.skills])
  )

  // First pass: resolve each repo's snapshot (fetch or cache).
  interface ResolvedRepo {
    repo: TeamRepoConfig
    ref: string
    skills: readonly RepoSkillFile[]
    fromCache: boolean
    degradation: RepoSyncRepoOutcome['degradation']
  }
  const resolved: ResolvedRepo[] = []
  for (const repo of repos) {
    const cache = caches.get(repo.id) ?? null
    const decision = planRepoFetch(cache, ports.now)
    let snapshot: ResolvedRepo
    if (decision.action === 'fresh' && cache !== null) {
      fromCache.push(repo.id)
      snapshot = { repo, ref: cache.ref, skills: cache.skills, fromCache: true, degradation: null }
    } else {
      let result: RepoFetchResult
      try {
        result = await ports.fetch(repo, {
          etag: decision.action === 'revalidate' && cache !== null ? cache.ref : null,
        })
      } catch {
        result = { status: 'error', code: 'OFFLINE' }
      }
      if (result.status === 'not-modified') {
        if (cache !== null) {
          fromCache.push(repo.id)
          snapshot = {
            repo,
            ref: cache.ref,
            skills: cache.skills,
            fromCache: true,
            degradation: null,
          }
        } else {
          snapshot = {
            repo,
            ref: '',
            skills: [],
            fromCache: false,
            degradation: { code: 'GIT', message: describeRepoError('GIT', repo.id) },
          }
        }
      } else if (result.status === 'error') {
        const servedFromCache = cache !== null
        if (servedFromCache) fromCache.push(repo.id)
        snapshot = {
          repo,
          ref: cache !== null ? cache.ref : '',
          skills: servedFromCache ? cache.skills : [],
          fromCache: servedFromCache,
          degradation: { code: result.code, message: describeRepoError(result.code, repo.id) },
        }
      } else {
        // Pin enforcement: a commit-pinned repo whose ref moved refuses
        // the update (the pin is the review boundary — M148 "supply-chain
        // via team repos" mitigation: "pinning and review").
        if (repo.pin?.kind === 'commit' && result.ref !== repo.pin.value) {
          const servedFromCache = cache !== null
          if (servedFromCache) fromCache.push(repo.id)
          snapshot = {
            repo,
            ref: cache !== null ? cache.ref : result.ref,
            skills: servedFromCache ? cache.skills : [],
            fromCache: servedFromCache,
            degradation: {
              code: 'PINNED_REF_MISMATCH',
              message: describeRepoError('PINNED_REF_MISMATCH', repo.id),
            },
          }
        } else {
          const detected = detectRepoSkills(result.files)
          caches.set(repo.id, {
            repoId: repo.id,
            ref: result.ref,
            fetchedAt: ports.now,
            skills: detected.skills,
          })
          snapshot = {
            repo,
            ref: result.ref,
            skills: detected.skills,
            fromCache: false,
            degradation: null,
          }
        }
      }
    }
    resolved.push(snapshot)
  }

  // Second pass: per-repo pending staging under policy + precedence.
  const allNames = new Set(resolved.flatMap((r) => r.skills.map((s) => s.name)))
  const policyViolations = checkTeamPolicy([...allNames], policy).violations
  const banned = new Set((policy?.banned ?? []).filter((n) => allNames.has(n)))

  const outcomeRepos: RepoSyncRepoOutcome[] = []
  for (const snapshot of resolved) {
    const pending: RepoPendingSkill[] = []
    const refused: RepoRefusedSkill[] = []
    const shadowed: RepoSkillFile[] = []
    const baselineSkills = baseline.get(snapshot.repo.id) ?? []
    const diffs = diffRepoSkills(baselineSkills, snapshot.skills)
    const diffByName = new Map(diffs.map((d) => [d.name, d]))
    for (const skill of snapshot.skills) {
      if (banned.has(skill.name)) {
        refused.push({
          name: skill.name,
          reason: 'banned',
          detail: 'the team policy bans this skill',
        })
        continue
      }
      const verdict = resolveSkillPrecedence(
        resolved
          .filter((r) => r.skills.some((s) => s.name === skill.name))
          .map((r) => ({
            namespace: r.repo.namespace,
            repoId: r.repo.id,
            priority: r.repo.priority,
            name: skill.name,
          }))
      )
      if (verdict !== null && verdict.winner.repoId !== snapshot.repo.id) {
        shadowed.push(skill)
        continue
      }
      if (verdict !== null && verdict.conflict) {
        conflicts.push({ name: skill.name, repoId: snapshot.repo.id })
      }
      const diff = diffByName.get(skill.name)
      if (diff === undefined || diff.status === 'unchanged') continue
      pending.push({
        name: skill.name,
        status: diff.status,
        path: skill.path,
        content: skill.content,
        diff: diff.diff,
      })
    }
    const missingRequired = (policy?.required ?? []).filter(
      (n) => !snapshot.skills.some((s) => s.name === n)
    )
    const fingerprintSeed = pending
      .map((p) => [snapshot.repo.id, p.name, p.status, p.content].join('\n'))
      .join('\n---\n')
    outcomeRepos.push({
      repoId: snapshot.repo.id,
      url: snapshot.repo.url,
      namespace: snapshot.repo.namespace,
      ref: snapshot.ref,
      fromCache: snapshot.fromCache,
      degradation: snapshot.degradation,
      pending,
      applied: [],
      refused,
      shadowed,
      missingRequired,
      fingerprint: fnv1a32(fingerprintSeed),
      available: snapshot.skills.map((s) => s.name),
    })
  }

  return {
    ok: true,
    outcome: { repos: outcomeRepos, fromCache, conflicts, policyViolations },
  }
}

// ---------------------------------------------------------------------------
// The accept gate — the ONLY path from staged to installed
// ---------------------------------------------------------------------------

export interface RepoInstallStep {
  readonly repoId: string
  /** The M23 receipt repo: owner/name parsed from the git url. */
  readonly repo: string
  readonly name: string
  readonly path: string
  readonly content: string
  readonly ref: string
}

export type RepoAcceptVerdict =
  | { readonly ok: true; readonly steps: readonly RepoInstallStep[] }
  | {
      readonly ok: false
      readonly reason: 'FINGERPRINT_MISMATCH' | 'NOT_STAGED' | 'UNKNOWN_REPO'
      readonly message: string
    }

/** owner/name from a git url (the M23 receipt provenance); null when absent. */
function repoOwnerName(url: string): string | null {
  const cleaned = url.replace(/\.git$/, '').replace(/\/$/, '')
  const parts = cleaned.split('/')
  const name = parts[parts.length - 1]
  const owner = parts[parts.length - 2]
  if (owner === undefined || name === undefined || owner === '' || name === '') return null
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(owner) || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(name)) {
    return null
  }
  return owner + '/' + name
}

/**
 * The ONLY apply path: the confirm must echo the staged fingerprint AND
 * name staged skills. Returns the write steps (content + provenance) the
 * companion executes through the M23 staging — every install lands
 * quarantined until the skills.review verdict, exactly like remote
 * installs. Nothing here touches a filesystem.
 */
export function acceptRepoSkills(
  outcome: RepoSyncOutcome,
  accepted: readonly string[],
  fingerprint: string
): RepoAcceptVerdict {
  const seed = outcome.repos
    .flatMap((r) => r.pending.map((p) => [r.repoId, p.name, p.status, p.content].join('\n')))
    .join('\n---\n')
  if (fnv1a32(seed) !== fingerprint) {
    return {
      ok: false,
      reason: 'FINGERPRINT_MISMATCH',
      message: 'the confirm does not match the staged plan — sync again and review',
    }
  }
  const steps: RepoInstallStep[] = []
  for (const name of accepted) {
    let found = false
    for (const repo of outcome.repos) {
      const pending = repo.pending.find((p) => p.name === name)
      if (pending === undefined) continue
      found = true
      // The companion config parse guarantees a url; a local path without
      // owner/name has no M23 provenance and refuses (never guessed).
      const ownerName = repoOwnerName(repo.url)
      if (ownerName === null) {
        return {
          ok: false,
          reason: 'UNKNOWN_REPO',
          message: 'repo ' + repo.repoId + ' carries no owner/name provenance for the receipt',
        }
      }
      steps.push({
        repoId: repo.repoId,
        repo: ownerName,
        name,
        path: pending.path,
        content: pending.content,
        ref: repo.ref,
      })
    }
    if (!found) {
      return {
        ok: false,
        reason: 'NOT_STAGED',
        message: 'skill ' + name + ' is not in the staged plan',
      }
    }
  }
  return { ok: true, steps }
}
