/**
 * features/forge-context — the M167 forge context semantics (pure half).
 *
 * M167 (milestones/M167.md): "Extend forge integration to GitLab,
 * Bitbucket and Gitea."
 *
 * Scope lines pinned here (quoted verbatim):
 *   - "Provider interface generalized from GitHub integration." — the
 *     provider table ({@link FORGE_PROVIDERS}) carries the per-forge
 *     facts (host, API base, auth scheme, CI-log grammar); the URL
 *     router ({@link parseForgeUrl}) is the five-kind M166 router
 *     generalized over the three forges; the trimmers ARE the M166
 *     trimmers, re-exported forge-neutrally; the intent guard delegates
 *     to the M163 discipline unchanged.
 *   - "Implementations for the three forges." — the endpoint map in
 *     {@link planForgeApiRequest} and the URL grammars in
 *     {@link parseForgeUrl} cover gitlab.com, bitbucket.org and
 *     gitea.com (cloud hosts; self-hosted instances are a documented
 *     non-goal for this milestone — the hosts are static, the canary
 *     corpus owns the drift).
 *   - "Token handling via keychain." — the token exists ONLY as the M86
 *     keychain REFERENCE (`keychain:<forge>`), exactly the ADR 0117
 *     contract: plans carry the reference, never bytes.
 *   - "Fixtures and canaries." — the dom suite pins the harvest shapes;
 *     the provider table pins the URL grammars; a missing shape is an
 *     honest empty extraction, never a guess.
 *
 * Plan acceptance criteria pinned here (quoted verbatim):
 *   - "Parity with GitHub features where APIs allow." — the same five
 *     kinds, the same trimmer discipline ("Logs trimmed to failures."
 *     carries over per-forge: Gitea Actions is GitHub-compatible
 *     `##[group]` grammar, GitLab rides `section_start`/`section_end`
 *     markers with the `ERROR:` convention, Bitbucket's log is a single
 *     stream with no step markers), the same compose chain (auth →
 *     private-confirm → trim → M18 scan → cap → no-send insert) and the
 *     same review checklist.
 *   - "No tokens in browser storage." — an empty keychain reference
 *     refuses with `auth-required`; no plan carries token bytes.
 *   - "Canary live." — see the fixtures bullet above.
 *
 * PURE module (no DOM, no chrome.*, no fetch — exactly the M166
 * github-context discipline).
 */
import { applySecretPolicy, type SecretFinding, type SecretMode } from '@vexel/core'
import {
  trimGithubActionsLog,
  trimGithubComments,
  trimGithubDiff,
  trimGithubFile,
  type GithubComment,
  type GithubTrim,
} from './github-context.ts'

// ---------------------------------------------------------------------------
// The provider table (scope: "Provider interface generalized from GitHub
// integration.")
// ---------------------------------------------------------------------------

/** The three forges this milestone implements. */
export const FORGE_PROVIDER_IDS = ['gitlab', 'bitbucket', 'gitea'] as const

export type ForgeProviderId = (typeof FORGE_PROVIDER_IDS)[number]

/** The five context kinds — the M166 set, forge-neutrally named. */
export type ForgeContextKind = 'pull' | 'issue' | 'commit' | 'file' | 'ci'

export type ForgePage =
  | {
      ok: true
      provider: ForgeProviderId
      kind: 'pull'
      owner: string
      repo: string
      number: number
    }
  | {
      ok: true
      provider: ForgeProviderId
      kind: 'issue'
      owner: string
      repo: string
      number: number
    }
  | {
      ok: true
      provider: ForgeProviderId
      kind: 'commit'
      owner: string
      repo: string
      sha: string
    }
  | {
      ok: true
      provider: ForgeProviderId
      kind: 'file'
      owner: string
      repo: string
      ref: string
      path: string
    }
  | { ok: true; provider: ForgeProviderId; kind: 'ci'; owner: string; repo: string; runId: number }
  | { ok: false; reason: string }

/**
 * The CI-log grammar ("Logs trimmed to failures." parity, per forge):
 * Gitea Actions emits GitHub-compatible `##[group]` groups; GitLab emits
 * `section_start:<ts>:<name>` / `section_end` markers with the `ERROR:`
 * failure convention; Bitbucket's step log is a single stream with no
 * step markers.
 */
export type ForgeLogGrammar = 'github-groups' | 'gitlab-sections' | 'single-stream'

/** One forge's contract: the facts every seam reads instead of guessing. */
export interface ForgeProvider {
  id: ForgeProviderId
  /** The page host the router matches (exact). */
  host: string
  /** The API root the endpoint map is built on. */
  apiBase: string
  /** The Authorization scheme the forge's API expects (value BY REFERENCE). */
  authScheme: 'private-token' | 'basic' | 'bearer'
  /** The CI-log grammar this forge speaks. */
  logGrammar: ForgeLogGrammar
  /** The display name for the composed header ("### GitLab — …"). */
  displayName: string
}

export const FORGE_PROVIDERS: Record<ForgeProviderId, ForgeProvider> = {
  gitlab: {
    id: 'gitlab',
    host: 'gitlab.com',
    apiBase: 'https://gitlab.com/api/v4',
    authScheme: 'private-token',
    logGrammar: 'gitlab-sections',
    displayName: 'GitLab',
  },
  bitbucket: {
    id: 'bitbucket',
    host: 'bitbucket.org',
    apiBase: 'https://api.bitbucket.org/2.0',
    authScheme: 'basic',
    logGrammar: 'single-stream',
    displayName: 'Bitbucket',
  },
  gitea: {
    id: 'gitea',
    host: 'gitea.com',
    apiBase: 'https://gitea.com/api/v1',
    authScheme: 'bearer',
    logGrammar: 'github-groups',
    displayName: 'Gitea',
  },
}

const FORGE_HOSTS: ReadonlyMap<string, ForgeProviderId> = new Map(
  FORGE_PROVIDER_IDS.map((id) => [FORGE_PROVIDERS[id].host, id])
)

const OWNER_REPO_RE = /^[\w.-]+$/
const SHA_RE = /^[0-9a-f]{7,64}$/

/**
 * The fail-closed forge URL router — the M166 `parseGithubUrl` shape
 * generalized over the three forges. Anything that is not one of the
 * five kinds (or that carries a hostile shape) refuses; the buttons
 * never render on a page the router cannot name.
 */
export function parseForgeUrl(url: string): ForgePage {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return { ok: false, reason: 'not a URL' }
  }
  if (parsed.protocol !== 'https:') return { ok: false, reason: 'not an https forge page' }
  const providerId = FORGE_HOSTS.get(parsed.host)
  if (providerId === undefined) return { ok: false, reason: 'not a forge host' }
  const segments = parsed.pathname.split('/').filter((s) => s !== '')
  if (segments.length < 3) return { ok: false, reason: 'not a repository page' }
  const owner = segments[0]!
  const repo = segments[1]!
  if (!OWNER_REPO_RE.test(owner) || !OWNER_REPO_RE.test(repo)) {
    return { ok: false, reason: 'malformed owner/repo' }
  }
  const numberPage = (kind: 'pull' | 'issue', value: string): ForgePage => {
    const number = Number(value)
    if (!Number.isInteger(number) || number <= 0) {
      return { ok: false, reason: 'malformed ' + kind + ' number' }
    }
    return { ok: true, provider: providerId, kind, owner, repo, number }
  }
  // GitLab nests every context page under the `/-/` project sub-prefix.
  if (providerId === 'gitlab') {
    if (segments[2] !== '-') return { ok: false, reason: 'not a context page' }
    const kind = segments[3]
    const rest = segments.slice(4)
    if (kind === 'merge_requests') {
      if (rest.length !== 1) return { ok: false, reason: 'malformed merge request page' }
      return numberPage('pull', rest[0] ?? '')
    }
    if (kind === 'issues') {
      if (rest.length !== 1) return { ok: false, reason: 'malformed issue page' }
      return numberPage('issue', rest[0] ?? '')
    }
    if (kind === 'commit') {
      const sha = rest[0] ?? ''
      if (rest.length !== 1 || !SHA_RE.test(sha)) {
        return { ok: false, reason: 'malformed commit sha' }
      }
      return { ok: true, provider: providerId, kind: 'commit', owner, repo, sha }
    }
    if (kind === 'blob') {
      if (rest.length < 2) return { ok: false, reason: 'malformed blob path' }
      return {
        ok: true,
        provider: providerId,
        kind: 'file',
        owner,
        repo,
        ref: rest[0]!,
        path: rest.slice(1).join('/'),
      }
    }
    if (kind === 'pipelines') {
      const runId = Number(rest[0])
      if (rest.length !== 1 || !Number.isInteger(runId) || runId <= 0) {
        return { ok: false, reason: 'malformed pipeline id' }
      }
      return { ok: true, provider: providerId, kind: 'ci', owner, repo, runId }
    }
    return { ok: false, reason: 'not a context page (merge_requests/issues/commit/blob/pipelines)' }
  }
  const kind = segments[2]!
  const rest = segments.slice(3)
  if (providerId === 'bitbucket') {
    if (kind === 'pull-requests') {
      if (rest.length !== 1) return { ok: false, reason: 'malformed pull request page' }
      return numberPage('pull', rest[0] ?? '')
    }
    if (kind === 'issues') {
      if (rest.length !== 1) return { ok: false, reason: 'malformed issue page' }
      return numberPage('issue', rest[0] ?? '')
    }
    if (kind === 'commits') {
      const sha = rest[0] ?? ''
      if (rest.length !== 1 || !SHA_RE.test(sha)) {
        return { ok: false, reason: 'malformed commit sha' }
      }
      return { ok: true, provider: providerId, kind: 'commit', owner, repo, sha }
    }
    if (kind === 'src') {
      if (rest.length < 2) return { ok: false, reason: 'malformed src path' }
      return {
        ok: true,
        provider: providerId,
        kind: 'file',
        owner,
        repo,
        ref: rest[0]!,
        path: rest.slice(1).join('/'),
      }
    }
    if (kind === 'pipelines') {
      if (rest[0] !== 'results') return { ok: false, reason: 'not a pipeline run page' }
      const runId = Number(rest[1])
      if (rest.length !== 2 || !Number.isInteger(runId) || runId <= 0) {
        return { ok: false, reason: 'malformed pipeline id' }
      }
      return { ok: true, provider: providerId, kind: 'ci', owner, repo, runId }
    }
    return { ok: false, reason: 'not a context page (pull-requests/issues/commits/src/pipelines)' }
  }
  // Gitea (gitea.com).
  if (kind === 'pulls') {
    if (rest.length !== 1) return { ok: false, reason: 'malformed pull request page' }
    return numberPage('pull', rest[0] ?? '')
  }
  if (kind === 'issues') {
    if (rest.length !== 1) return { ok: false, reason: 'malformed issue page' }
    return numberPage('issue', rest[0] ?? '')
  }
  if (kind === 'commit') {
    const sha = rest[0] ?? ''
    if (rest.length !== 1 || !SHA_RE.test(sha)) {
      return { ok: false, reason: 'malformed commit sha' }
    }
    return { ok: true, provider: providerId, kind: 'commit', owner, repo, sha }
  }
  if (kind === 'src') {
    const refKind = rest[0]
    if (refKind !== 'branch' && refKind !== 'tag' && refKind !== 'commit') {
      return { ok: false, reason: 'malformed src path' }
    }
    if (rest.length < 3) return { ok: false, reason: 'malformed src path' }
    return {
      ok: true,
      provider: providerId,
      kind: 'file',
      owner,
      repo,
      ref: rest[1]!,
      path: rest.slice(2).join('/'),
    }
  }
  if (kind === 'actions') {
    if (rest[0] !== 'runs') return { ok: false, reason: 'not an actions run page' }
    const runId = Number(rest[1])
    if (rest.length !== 2 || !Number.isInteger(runId) || runId <= 0) {
      return { ok: false, reason: 'malformed actions run id' }
    }
    return { ok: true, provider: providerId, kind: 'ci', owner, repo, runId }
  }
  return { ok: false, reason: 'not a context page (pulls/issues/commit/src/actions)' }
}

// ---------------------------------------------------------------------------
// The intent guard (the M163 discipline carries over unchanged)
// ---------------------------------------------------------------------------

export {
  resolveGithubIntent as resolveForgeIntent,
  type GithubIntentVerdict as ForgeIntentVerdict,
} from './github-context.ts'

// ---------------------------------------------------------------------------
// Limits — the M166 numbers (parity where APIs allow)
// ---------------------------------------------------------------------------

export const FORGE_CONTEXT_LIMITS = {
  /** Max characters of a composed payload (the composer insert cap). */
  maxPayloadChars: 20_000,
  /** Max comments in one thread attach. */
  maxComments: 20,
  /** Max lines of a file context. */
  maxFileLines: 400,
  /** Max characters of a CI log trim. */
  maxLogChars: 16_000,
  /** Max characters of a diff trim. */
  maxDiffChars: 16_000,
} as const

// ---------------------------------------------------------------------------
// The trimmers — the M166 ones ARE the generalized ones (re-exported
// forge-neutrally); the per-forge CI grammars are new.
// ---------------------------------------------------------------------------

export {
  trimGithubDiff as trimForgeDiff,
  trimGithubComments as trimForgeComments,
  trimGithubFile as trimForgeFile,
  trimGithubActionsLog as trimForgeGroupsLog,
}
export type ForgeComment = GithubComment
export type ForgeTrim = GithubTrim

function cutAtLineBoundary(lines: readonly string[], maxChars: number, marker: string): ForgeTrim {
  const out: string[] = []
  let used = 0
  let omitted = 0
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    if (used + line.length + 1 > maxChars) {
      // The FIRST line alone exceeds the budget: the fact is not
      // representable at this budget — refuse honestly (the M166 rule).
      if (i === 0) return { ok: false, reason: 'over-budget' }
      omitted = lines.length - i
      out.push(marker.replace('{n}', String(omitted)))
      return { ok: true, text: out.join('\n'), omitted }
    }
    out.push(line)
    used += line.length + 1
  }
  return { ok: true, text: out.join('\n'), omitted: 0 }
}

/**
 * The GitLab job-log trim: the trace splits on the runner's
 * `section_start:<ts>:<name>` / `section_end:<ts>:<name>` markers; a
 * section FAILS when it contains a line matching the runner's failure
 * convention (`ERROR:` / `FATAL:` prefixes or the GitHub-compatible
 * `##[error]` marker). Failing sections are kept whole; successful
 * sections are COUNTED, never attached ("Logs trimmed to failures.").
 */
export function trimGitlabJobLog(log: string, opts: { maxChars: number }): ForgeTrim {
  if (log.trim().length === 0) return { ok: false, reason: 'empty log' }
  const lines = log.split('\n')
  const sections: Array<{ label: string; lines: string[]; failed: boolean }> = []
  let current: { label: string; lines: string[]; failed: boolean } | null = null
  for (const line of lines) {
    const open = line.match(/section_start:\d+:(\S+)\s*\r?$/)
    if (open !== null) {
      if (current !== null) sections.push(current)
      current = { label: open[1]!, lines: [line], failed: false }
      continue
    }
    if (current === null) continue
    current.lines.push(line)
    // GitLab traces timestamp every line, so the failure markers match
    // mid-line (the M166 `##[error]` rule is also a contains-rule).
    if (line.includes('ERROR:') || line.includes('FATAL:') || line.includes('##[error]')) {
      current.failed = true
    }
    if (/section_end:\d+:\S+\s*\r?$/.test(line)) {
      sections.push(current)
      current = null
    }
  }
  if (current !== null) sections.push(current)
  if (sections.length === 0) return { ok: false, reason: 'no sections in the log' }
  const failed = sections.filter((s) => s.failed)
  if (failed.length === 0) return { ok: true, text: 'No failing steps in this run.', omitted: 0 }
  const omitted = sections.length - failed.length
  const body = failed.map((s) => s.lines.join('\n')).join('\n')
  const marker =
    '[… ' + String(omitted) + ' successful section' + (omitted === 1 ? '' : 's') + ' omitted …]'
  if (omitted > 0 && body.length + marker.length + 1 > opts.maxChars) {
    const capped = cutAtLineBoundary(
      body.split('\n'),
      opts.maxChars - marker.length - 1,
      '[… older failing lines omitted …]'
    )
    if (!capped.ok) return capped
    return { ok: true, text: capped.text + '\n' + marker, omitted }
  }
  return {
    ok: true,
    text: (omitted > 0 ? marker + '\n' : '') + body,
    omitted,
  }
}

/**
 * The Bitbucket log trim: the step log has NO step markers (the
 * single-stream grammar), so the whole stream is the failure surface —
 * kept (capped at line boundaries, the cut named) when it carries a
 * failure line, honestly named empty otherwise. That is the honest
 * ceiling of "parity where APIs allow" for this forge.
 */
export function trimBitbucketStreamLog(log: string, opts: { maxChars: number }): ForgeTrim {
  if (log.trim().length === 0) return { ok: false, reason: 'empty log' }
  const failed = log
    .split('\n')
    .some(
      (line) => line.includes('ERROR:') || line.includes('FATAL:') || line.includes('##[error]')
    )
  if (!failed) return { ok: true, text: 'No failing steps in this run.', omitted: 0 }
  const marker = '[… the stream is the failure surface for this forge …]'
  const capped = cutAtLineBoundary(
    log.split('\n'),
    opts.maxChars,
    '[… older failing lines omitted …]'
  )
  if (!capped.ok) return capped
  return {
    ok: true,
    text: capped.text + (capped.omitted > 0 ? '\n' + marker : ''),
    omitted: capped.omitted,
  }
}

/** The per-provider CI-log trim dispatch (the provider table's grammar). */
export function trimForgeLog(log: string, provider: ForgeProviderId, maxChars: number): ForgeTrim {
  const grammar = FORGE_PROVIDERS[provider].logGrammar
  if (grammar === 'gitlab-sections') return trimGitlabJobLog(log, { maxChars })
  if (grammar === 'single-stream') return trimBitbucketStreamLog(log, { maxChars })
  return trimGithubActionsLog(log, { maxChars })
}

// ---------------------------------------------------------------------------
// The API decision (scope: "Token handling via keychain.")
// ---------------------------------------------------------------------------

/**
 * The per-forge endpoint for a context page and the Authorization header
 * VALUE BY REFERENCE — the M86 keychain resolves the reference at
 * request time (the companion's seam, ADR 0117); token bytes never enter
 * a plan, an audit row or a payload.
 */
export type ForgeApiPlan =
  | {
      ok: true
      endpoint: string
      authorization: string
      accept: string
    }
  | { ok: false; reason: 'unknown-kind' | 'auth-required' | string }

export function planForgeApiRequest(input: {
  url: string
  /** The M86 keychain reference — `keychain:<forge>` — never the token. */
  tokenRef: string
}): ForgeApiPlan {
  if (input.tokenRef.trim() === '') return { ok: false, reason: 'auth-required' }
  const page = parseForgeUrl(input.url)
  if (!page.ok) return { ok: false, reason: page.reason }
  const provider = FORGE_PROVIDERS[page.provider]
  let endpoint: string
  let accept = 'application/json'
  if (page.provider === 'gitlab') {
    const project = encodeURIComponent(page.owner + '/' + page.repo)
    if (page.kind === 'pull') {
      endpoint =
        provider.apiBase +
        '/projects/' +
        project +
        '/merge_requests/' +
        String(page.number) +
        '.diff'
      accept = 'text/plain'
    } else if (page.kind === 'issue') {
      endpoint = provider.apiBase + '/projects/' + project + '/issues/' + String(page.number)
    } else if (page.kind === 'commit') {
      endpoint =
        provider.apiBase + '/projects/' + project + '/repository/commits/' + page.sha + '/diff'
      accept = 'text/plain'
    } else if (page.kind === 'file') {
      endpoint =
        provider.apiBase +
        '/projects/' +
        project +
        '/repository/files/' +
        encodeURIComponent(page.path) +
        '/raw?ref=' +
        encodeURIComponent(page.ref)
    } else {
      // The pipeline's job list — the per-job trace rides the job ids.
      endpoint =
        provider.apiBase + '/projects/' + project + '/pipelines/' + String(page.runId) + '/jobs'
    }
  } else if (page.provider === 'bitbucket') {
    const repo = '/repositories/' + page.owner + '/' + page.repo
    if (page.kind === 'pull') {
      endpoint = provider.apiBase + repo + '/pullrequests/' + String(page.number) + '/diff'
      accept = 'text/plain'
    } else if (page.kind === 'issue') {
      endpoint = provider.apiBase + repo + '/issues/' + String(page.number)
    } else if (page.kind === 'commit') {
      endpoint = provider.apiBase + repo + '/commit/' + page.sha + '/diff'
      accept = 'text/plain'
    } else if (page.kind === 'file') {
      endpoint = provider.apiBase + repo + '/src/' + encodeURIComponent(page.ref) + '/' + page.path
      accept = 'text/plain'
    } else {
      // The pipeline's steps list — the per-step log rides the step ids.
      endpoint = provider.apiBase + repo + '/pipelines/' + String(page.runId)
    }
  } else {
    const repo = '/repos/' + page.owner + '/' + page.repo
    if (page.kind === 'pull') {
      endpoint = provider.apiBase + repo + '/pulls/' + String(page.number) + '.diff'
      accept = 'text/plain'
    } else if (page.kind === 'issue') {
      endpoint = provider.apiBase + repo + '/issues/' + String(page.number)
    } else if (page.kind === 'commit') {
      endpoint = provider.apiBase + repo + '/git/commits/' + page.sha + '.diff'
      accept = 'text/plain'
    } else if (page.kind === 'file') {
      endpoint =
        provider.apiBase + repo + '/raw/' + page.path + '?ref=' + encodeURIComponent(page.ref)
    } else {
      endpoint = provider.apiBase + repo + '/actions/runs/' + String(page.runId)
    }
  }
  const scheme =
    provider.authScheme === 'private-token'
      ? 'private-token '
      : provider.authScheme === 'basic'
        ? 'basic '
        : 'bearer '
  return { ok: true, endpoint, authorization: scheme + input.tokenRef, accept }
}

// ---------------------------------------------------------------------------
// The compose plan (privacy controls + the no-send attach — M166 parity)
// ---------------------------------------------------------------------------

export interface ForgeContextFacts {
  /** The PR/commit unified diff (pull/commit kinds). */
  diff?: string
  /** The issue thread comments (issue kind). */
  comments?: readonly ForgeComment[]
  /** The commit message (commit kind). */
  commitMessage?: string
  /** The file content (file kind). */
  file?: string
  /** The CI log (ci kind). */
  log?: string
  /** The page title when the page has one. */
  title?: string
}

/** The trim refusal mapping (the M166 semantics). */
function trimRefusal(reason: string): string {
  return reason === 'over-budget' ? 'payload-over-budget' : 'empty-context'
}

export type ForgeContextPlan =
  | {
      ok: true
      payload: string
      /** The composer insert — there is no send member on this plan. */
      insert: { position: 'append' }
      /** True when the payload came from a private repo (the warning). */
      requiresConfirmation: boolean
      secretFindings: readonly SecretFinding[]
    }
  | {
      ok: false
      reason:
        | 'auth-required'
        | 'private-confirm-required'
        | 'empty-context'
        | 'payload-over-budget'
        | 'blocked-secrets'
        | string
    }

const SECRET_MODE: SecretMode = 'redact'

/** The per-kind provenance URL (review template + composed header). */
export function forgePageUrl(
  provider: ForgeProviderId,
  kind: ForgeContextKind,
  page: {
    owner: string
    repo: string
    number?: number
    sha?: string
    ref?: string
    path?: string
    runId?: number
  }
): string {
  const base = 'https://' + FORGE_PROVIDERS[provider].host + '/' + page.owner + '/' + page.repo
  if (kind === 'pull') {
    if (provider === 'gitlab') return base + '/-/merge_requests/' + String(page.number)
    if (provider === 'bitbucket') return base + '/pull-requests/' + String(page.number)
    return base + '/pulls/' + String(page.number)
  }
  if (kind === 'issue') {
    if (provider === 'gitlab') return base + '/-/issues/' + String(page.number)
    return base + '/issues/' + String(page.number)
  }
  if (kind === 'commit') {
    if (provider === 'gitlab') return base + '/-/commit/' + (page.sha ?? '')
    if (provider === 'bitbucket') return base + '/commits/' + (page.sha ?? '')
    return base + '/commit/' + (page.sha ?? '')
  }
  if (kind === 'file') {
    if (provider === 'gitlab') return base + '/-/blob/' + (page.ref ?? '') + '/' + (page.path ?? '')
    if (provider === 'bitbucket') return base + '/src/' + (page.ref ?? '') + '/' + (page.path ?? '')
    return base + '/src/branch/' + (page.ref ?? '') + '/' + (page.path ?? '')
  }
  if (provider === 'gitea') return base + '/actions/runs/' + String(page.runId)
  if (provider === 'bitbucket') return base + '/pipelines/results/' + String(page.runId)
  return base + '/-/pipelines/' + String(page.runId)
}

/** The per-forge subject label (GitLab marks MRs with `!`, the rest `#`). */
export function forgeSubject(
  provider: ForgeProviderId,
  kind: ForgeContextKind,
  page: {
    owner: string
    repo: string
    number?: number
    sha?: string
    path?: string
    runId?: number
  }
): string {
  const base = page.owner + '/' + page.repo
  if (kind === 'pull')
    return provider === 'gitlab'
      ? base + '!' + String(page.number)
      : base + '#' + String(page.number)
  if (kind === 'issue') return base + '#' + String(page.number)
  if (kind === 'commit') return base + '@' + (page.sha ?? '').slice(0, 12)
  if (kind === 'file') return base + '/' + (page.path ?? '')
  return provider === 'gitea'
    ? base + ' actions run ' + String(page.runId)
    : base + ' pipeline ' + String(page.runId)
}

/**
 * The compose gate, in order (the M166 chain, forge-neutrally): auth
 * (the M86 keychain reference) → the private-visibility warning
 * (explicit confirmation required) → the per-kind extractor trim → the
 * M18 outbound secret policy (redact mode) → the payload cap. The insert
 * is ALWAYS `position: append` on the existing attach path — no send
 * member exists on this plan.
 */
export function planForgeContext(input: {
  page: ForgePage
  /** The repo visibility — private needs confirmation; unknown fails closed. */
  visibility: 'public' | 'private'
  tokenRef: string
  facts: ForgeContextFacts
  confirmedPrivate: boolean
  now: number
  secretMode?: SecretMode
}): ForgeContextPlan {
  if (input.tokenRef.trim() === '') return { ok: false, reason: 'auth-required' }
  const page = input.page
  if (!page.ok) return { ok: false, reason: page.reason }
  const isPrivate = input.visibility === 'private'
  if (isPrivate && input.confirmedPrivate !== true) {
    return { ok: false, reason: 'private-confirm-required' }
  }
  let context = ''
  if (page.kind === 'pull' || page.kind === 'commit') {
    const trimmed = trimGithubDiff(input.facts.diff ?? '', {
      maxChars: FORGE_CONTEXT_LIMITS.maxDiffChars,
    })
    if (!trimmed.ok) return { ok: false, reason: trimRefusal(trimmed.reason) }
    context = trimmed.text
    if (input.facts.commitMessage !== undefined && page.kind === 'commit') {
      context = input.facts.commitMessage + '\n\n' + context
    }
  } else if (page.kind === 'issue') {
    const trimmed = trimGithubComments(input.facts.comments ?? [], {
      maxComments: FORGE_CONTEXT_LIMITS.maxComments,
    })
    if (!trimmed.ok) return { ok: false, reason: trimRefusal(trimmed.reason) }
    context = trimmed.text
  } else if (page.kind === 'file') {
    const trimmed = trimGithubFile(input.facts.file ?? '', {
      maxLines: FORGE_CONTEXT_LIMITS.maxFileLines,
    })
    if (!trimmed.ok) return { ok: false, reason: trimRefusal(trimmed.reason) }
    context = trimmed.text
  } else {
    const trimmed = trimForgeLog(
      input.facts.log ?? '',
      page.provider,
      FORGE_CONTEXT_LIMITS.maxLogChars
    )
    if (!trimmed.ok) return { ok: false, reason: trimRefusal(trimmed.reason) }
    context = trimmed.text
  }
  const pageUrl = forgePageUrl(page.provider, page.kind, page)
  const header =
    '### ' +
    FORGE_PROVIDERS[page.provider].displayName +
    ' — ' +
    forgeSubject(page.provider, page.kind, page) +
    (input.facts.title !== undefined ? ' — ' + input.facts.title : '') +
    '\n' +
    'Provenance: ' +
    pageUrl.replace('https://', '') +
    '.' +
    (isPrivate
      ? '\nWarning: this is a private repository — the attached content is confidential.'
      : '') +
    '\n\n'
  const candidate = header + context + '\n'
  if (candidate.length > FORGE_CONTEXT_LIMITS.maxPayloadChars) {
    return { ok: false, reason: 'payload-over-budget' }
  }
  const policy = applySecretPolicy(candidate, input.secretMode ?? SECRET_MODE)
  if (policy.action === 'blocked') return { ok: false, reason: 'blocked-secrets' }
  return {
    ok: true,
    payload: policy.action === 'redacted' ? policy.content : candidate,
    insert: { position: 'append' },
    requiresConfirmation: isPrivate,
    secretFindings: policy.findings,
  }
}

// ---------------------------------------------------------------------------
// The review-mode template (M166 parity, forge-shaped provenance)
// ---------------------------------------------------------------------------

/**
 * The review-mode template: the provenance header and the fixed
 * checklist are the M166 review-mode discipline with the per-forge page
 * URL — the reviewer edits and sends it, the composer never does.
 */
export function buildForgeReviewTemplate(facts: {
  provider: ForgeProviderId
  kind: ForgeContextKind
  owner: string
  repo: string
  number?: number
  sha?: string
  path?: string
  ref?: string
  runId?: number
  title?: string
  context: string
}): string {
  const subject = forgeSubject(facts.provider, facts.kind, facts)
  const pageUrl = forgePageUrl(facts.provider, facts.kind, facts)
  return [
    '## Review — ' + subject,
    facts.title !== undefined ? 'Title: ' + facts.title : '',
    'Provenance: ' + pageUrl.replace('https://', ''),
    '',
    '### Checklist',
    '- [ ] Correctness: does the change do what it claims?',
    '- [ ] Tests: are the new paths covered?',
    '- [ ] Security: secrets, injection and permission changes?',
    '- [ ] Compatibility: does anything depend on the old shape?',
    '',
    '### Attached context',
    '',
    facts.context,
  ]
    .filter((line) => line !== '')
    .join('\n')
}
