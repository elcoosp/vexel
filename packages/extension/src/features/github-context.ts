/**
 * features/github-context — the M166 GitHub integration semantics
 * (pure half).
 *
 * M166 (milestones/M166.md): "On GitHub pages, add Ask AI about this
 * actions (PR diff, issue, commit, failing Actions log) that attach
 * clean context to the composer of the user's chosen assistant."
 *
 * Scope lines pinned here (quoted verbatim):
 *   - "Content script on github.com (optional permission) producing
 *     context via DOM and API with the user's token from keychain." —
 *     {@link parseGithubUrl} is the URL router and
 *     {@link planGithubApiRequest} the API decision; the token exists
 *     here only as the M86 keychain REFERENCE (`keychain:…`), never as
 *     bytes.
 *   - "PR diff, issue thread, commit, file and Actions log extractors
 *     with trimming." — the four trimmers ({@link trimGithubDiff},
 *     {@link trimGithubComments}, {@link trimGithubActionsLog},
 *     {@link trimGithubFile}) cut at line boundaries and name what they
 *     dropped (the M47 payload-marker discipline).
 *   - "Review mode template with checklists." —
 *     {@link buildGithubReviewTemplate}.
 *   - "Open or focus the assistant tab and insert (no send)." — the
 *     attach plan carries ONLY the composer insert (`position:
 *     append`); {@link resolveGithubIntent} refuses send-shaped intents
 *     with `send-refused` (the M96/M146/M163 discipline).
 *   - "Privacy controls and private repo warnings." — a private repo
 *     refuses until the user confirms, the composed payload says so,
 *     and the outbound secret scan rides the M18 policy exactly like the
 *     web clipper.
 *
 * Plan acceptance criteria pinned here (quoted verbatim):
 *   - "Works on public and private repos with user's own auth." —
 *     private visibility requires the explicit confirmation, auth
 *     requires the keychain reference.
 *   - "No data leaves except into the user's chosen assistant
 *     composer." — the plan has no send member and the payload rides
 *     the existing attach path only.
 *   - "Logs trimmed to failures." — successful Actions steps are
 *     counted and never attached.
 *
 * Risk mitigation kept structural ("prefer API and canary"): the
 * harvesters are thin walkers over fixture-shaped DOM (the dom suite),
 * and the engine consumes FACTS — a missing canary is an honest empty
 * extraction, never a guess.
 *
 * PURE module (no DOM, no chrome.*, no fetch — exactly the web-clipper
 * discipline).
 */
import { applySecretPolicy, type SecretFinding, type SecretMode } from '@vexel/core'

// ---------------------------------------------------------------------------
// The URL router (scope: "Content script on github.com (optional
// permission)")
// ---------------------------------------------------------------------------

/** The five context kinds — the "Ask AI about this" actions. */
export const GITHUB_CONTEXT_KINDS = ['pull', 'issue', 'commit', 'file', 'actions'] as const

export type GithubContextKind = (typeof GITHUB_CONTEXT_KINDS)[number]

export type GithubPage =
  | { ok: true; kind: 'pull'; owner: string; repo: string; number: number }
  | { ok: true; kind: 'issue'; owner: string; repo: string; number: number }
  | { ok: true; kind: 'commit'; owner: string; repo: string; sha: string }
  | { ok: true; kind: 'file'; owner: string; repo: string; ref: string; path: string }
  | { ok: true; kind: 'actions'; owner: string; repo: string; runId: number }
  | { ok: false; reason: string }

const OWNER_REPO_RE = /^[\w.-]+$/

/**
 * The fail-closed GitHub URL router. Anything that is not one of the
 * five kinds (or that carries a hostile shape — non-github host,
 * malformed number, script URL) refuses; the buttons never render on a
 * page the router cannot name.
 */
export function parseGithubUrl(url: string): GithubPage {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return { ok: false, reason: 'not a URL' }
  }
  if (parsed.protocol !== 'https:' || parsed.host !== 'github.com') {
    return { ok: false, reason: 'not a github.com page' }
  }
  const segments = parsed.pathname.split('/').filter((s) => s !== '')
  if (segments.length < 3) return { ok: false, reason: 'not a repository page' }
  const owner = segments[0]!
  const repo = segments[1]!
  if (!OWNER_REPO_RE.test(owner) || !OWNER_REPO_RE.test(repo)) {
    return { ok: false, reason: 'malformed owner/repo' }
  }
  const kind = segments[2]!
  const rest = segments.slice(3)
  if (kind === 'pull' || kind === 'issues') {
    const number = Number(rest[0])
    if (rest.length !== 1 || !Number.isInteger(number) || number <= 0) {
      return { ok: false, reason: 'malformed ' + kind + ' number' }
    }
    return {
      ok: true,
      kind: kind === 'pull' ? 'pull' : 'issue',
      owner,
      repo,
      number,
    }
  }
  if (kind === 'commit') {
    const sha = rest[0] ?? ''
    if (!/^[0-9a-f]{7,40}$/.test(sha)) return { ok: false, reason: 'malformed commit sha' }
    return { ok: true, kind: 'commit', owner, repo, sha }
  }
  if (kind === 'blob') {
    if (rest.length < 2) return { ok: false, reason: 'malformed blob path' }
    return {
      ok: true,
      kind: 'file',
      owner,
      repo,
      ref: rest[0]!,
      path: rest.slice(1).join('/'),
    }
  }
  if (kind === 'actions') {
    if (rest[0] !== 'runs') return { ok: false, reason: 'not an actions run page' }
    const runId = Number(rest[1])
    if (!Number.isInteger(runId) || runId <= 0) {
      return { ok: false, reason: 'malformed actions run id' }
    }
    return { ok: true, kind: 'actions', owner, repo, runId }
  }
  return { ok: false, reason: 'not a context page (pull/issues/commit/blob/actions)' }
}

/** The intent guard — the M163 discipline restated: send-shaped intents refuse. */
export type GithubIntentVerdict =
  | {
      ok: true
      intent:
        | 'attach-diff'
        | 'attach-thread'
        | 'attach-commit'
        | 'attach-file'
        | 'attach-log'
        | 'review-mode'
    }
  | { ok: false; reason: 'send-refused' | 'unknown-intent' }

export function resolveGithubIntent(name: string): GithubIntentVerdict {
  const normalized = name.trim().toLowerCase()
  const intents: readonly (
    | 'attach-diff'
    | 'attach-thread'
    | 'attach-commit'
    | 'attach-file'
    | 'attach-log'
    | 'review-mode'
  )[] = [
    'attach-diff',
    'attach-thread',
    'attach-commit',
    'attach-file',
    'attach-log',
    'review-mode',
  ]
  if (intents.includes(normalized as (typeof intents)[number])) {
    return { ok: true, intent: normalized as (typeof intents)[number] }
  }
  if (/\bsend|submit|post|comment|press|enter\b/i.test(normalized)) {
    return { ok: false, reason: 'send-refused' }
  }
  return { ok: false, reason: 'unknown-intent' }
}

// ---------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------

export const GITHUB_CONTEXT_LIMITS = {
  /** Max characters of a composed payload (the composer insert cap). */
  maxPayloadChars: 20_000,
  /** Max comments in one thread attach. */
  maxComments: 20,
  /** Max lines of a file context. */
  maxFileLines: 400,
  /** Max characters of an Actions log trim. */
  maxLogChars: 16_000,
  /** Max characters of a diff trim. */
  maxDiffChars: 16_000,
} as const

// ---------------------------------------------------------------------------
// The trimmers (scope: "… extractors with trimming"; acceptance: "Logs
// trimmed to failures.")
// ---------------------------------------------------------------------------

export type GithubTrim = { ok: true; text: string; omitted: number } | { ok: false; reason: string }

function cutAtLineBoundary(lines: readonly string[], maxChars: number, marker: string): GithubTrim {
  const out: string[] = []
  let used = 0
  let omitted = 0
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    if (used + line.length + 1 > maxChars) {
      // The FIRST line alone exceeds the budget: the fact is not
      // representable at this budget — refuse honestly instead of
      // silently replacing the content with a marker.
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
 * The PR/commit diff trim: cut at line boundaries, keep every file
 * header (`diff --git …`) seen before the cut, name the omitted file
 * count honestly. The header lines are cheap and give the composer's
 * model the file map even when hunks were dropped.
 */
export function trimGithubDiff(diff: string, opts: { maxChars: number }): GithubTrim {
  if (diff.length === 0) return { ok: false, reason: 'empty diff' }
  const lines = diff.split('\n')
  const result = cutAtLineBoundary(lines, opts.maxChars, '[… {n} lines of diff omitted …]')
  if (!result.ok) return result
  // Count whole file sections that fell past the cut: a file header
  // after the marker position means its section is not represented.
  const markerIndex = result.omitted > 0 ? result.text.indexOf('[…') : -1
  if (markerIndex === -1) return result
  const dropped = diff
    .slice(0)
    .split('\n')
    .slice(lines.length - result.omitted)
    .join('\n')
  const omittedFiles = (dropped.match(/^diff --git /gm) ?? []).length
  const keptFiles = (result.text.match(/^diff --git /gm) ?? []).length
  const totalFiles = keptFiles + omittedFiles
  if (omittedFiles === 0) return result
  return {
    ok: true,
    text: result.text.replace(
      '[… ' + String(result.omitted) + ' lines of diff omitted …]',
      '[… ' +
        String(totalFiles - keptFiles) +
        ' file diff' +
        (totalFiles - keptFiles === 1 ? '' : 's') +
        ' omitted …]'
    ),
    omitted: result.omitted,
  }
}

export interface GithubComment {
  author: string
  body: string
}

/**
 * The issue-thread trim: the opener plus the NEWEST comments within the
 * cap, with the earlier count named — review context is dominated by
 * the latest state, the opener frames it.
 */
export function trimGithubComments(
  comments: readonly GithubComment[],
  opts: { maxComments: number }
): GithubTrim {
  if (comments.length === 0) return { ok: false, reason: 'empty thread' }
  const max = Math.max(1, opts.maxComments)
  const head = comments.slice(0, 1)
  const newest = comments.slice(Math.max(1, comments.length - max))
  const omitted = comments.length - head.length - newest.length
  const render = (c: GithubComment): string => '@' + c.author + ':\n' + c.body
  const parts: string[] = []
  for (const c of head) parts.push(render(c))
  if (omitted > 0) parts.push('[… ' + String(omitted) + ' earlier comments omitted …]')
  for (const c of newest) {
    if (head.some((h) => h === c)) continue
    parts.push(render(c))
  }
  return { ok: true, text: parts.join('\n\n'), omitted }
}

/**
 * The Actions-log trim — "Logs trimmed to failures.": the log splits on
 * the `##[group]…##[endgroup]` step delimiters, a step FAILS when it
 * contains an `##[error]` marker, failing steps are kept whole and
 * successful steps are COUNTED (never attached). The step labels ride
 * the `## [group]Run …` heading.
 */
export function trimGithubActionsLog(log: string, opts: { maxChars: number }): GithubTrim {
  if (log.trim().length === 0) return { ok: false, reason: 'empty log' }
  const lines = log.split('\n')
  const steps: Array<{ label: string; lines: string[]; failed: boolean }> = []
  let current: { label: string; lines: string[]; failed: boolean } | null = null
  for (const line of lines) {
    const open = line.match(/##\[group\](.+)$/)
    if (open !== null) {
      if (current !== null) steps.push(current)
      current = { label: open[1]!.trim(), lines: [line], failed: false }
      continue
    }
    if (current === null) continue
    current.lines.push(line)
    if (line.includes('##[error]')) current.failed = true
    if (line.includes('##[endgroup]')) {
      steps.push(current)
      current = null
    }
  }
  if (current !== null) steps.push(current)
  if (steps.length === 0) return { ok: false, reason: 'no step groups in the log' }
  const failed = steps.filter((s) => s.failed)
  if (failed.length === 0) return { ok: true, text: 'No failing steps in this run.', omitted: 0 }
  const omitted = steps.length - failed.length
  const body = failed.map((s) => s.lines.join('\n')).join('\n')
  const marker =
    '[… ' + String(omitted) + ' successful step' + (omitted === 1 ? '' : 's') + ' omitted …]'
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

/** The file-context trim: the head of the file plus the honest marker. */
export function trimGithubFile(content: string, opts: { maxLines: number }): GithubTrim {
  const lines = content.split('\n')
  if (lines.length <= opts.maxLines) {
    return { ok: true, text: content.endsWith('\n') ? content.slice(0, -1) : content, omitted: 0 }
  }
  const kept = lines.slice(0, opts.maxLines)
  const omitted = lines.length - opts.maxLines
  return {
    ok: true,
    text: kept.join('\n') + '\n[… ' + String(omitted) + ' lines omitted …]',
    omitted,
  }
}

// ---------------------------------------------------------------------------
// The review-mode template (scope: "Review mode template with
// checklists")
// ---------------------------------------------------------------------------

/**
 * The review-mode template: the provenance header, the summary the
 * attached context fills, and the fixed checklist the reviewer edits in
 * the composer. Deterministic markdown — the composer never auto-sends,
 * the reviewer sends.
 */
export function buildGithubReviewTemplate(facts: {
  kind: GithubContextKind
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
  const subject =
    facts.kind === 'pull' || facts.kind === 'issue'
      ? facts.owner + '/' + facts.repo + '#' + String(facts.number)
      : facts.kind === 'commit'
        ? facts.owner + '/' + facts.repo + '@' + (facts.sha ?? '').slice(0, 12)
        : facts.kind === 'file'
          ? facts.owner + '/' + facts.repo + '/' + (facts.path ?? '')
          : facts.owner + '/' + facts.repo + ' actions run ' + String(facts.runId)
  const pageUrl =
    facts.kind === 'pull'
      ? 'https://github.com/' + facts.owner + '/' + facts.repo + '/pull/' + String(facts.number)
      : facts.kind === 'issue'
        ? 'https://github.com/' + facts.owner + '/' + facts.repo + '/issues/' + String(facts.number)
        : facts.kind === 'commit'
          ? 'https://github.com/' + facts.owner + '/' + facts.repo + '/commit/' + (facts.sha ?? '')
          : facts.kind === 'file'
            ? 'https://github.com/' +
              facts.owner +
              '/' +
              facts.repo +
              '/blob/' +
              encodeURIComponent(facts.ref ?? 'HEAD') +
              '/' +
              (facts.path ?? '')
            : 'https://github.com/' +
              facts.owner +
              '/' +
              facts.repo +
              '/actions/runs/' +
              String(facts.runId)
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

// ---------------------------------------------------------------------------
// The API decision (scope: "… producing context via DOM and API with the
// user's token from keychain")
// ---------------------------------------------------------------------------

/**
 * The api.github.com endpoint for a context page and the Authorization
 * header VALUE BY REFERENCE — the M86 keychain resolves the reference
 * at request time; the token bytes never enter a plan, an audit row or
 * a payload.
 */
export type GithubApiPlan =
  | {
      ok: true
      endpoint: string
      authorization: string
      accept: string
    }
  // The router's refusal reasons ride through verbatim (the M167 forge
  // planner types the same union with `| string`).
  | { ok: false; reason: 'unknown-kind' | 'auth-required' | string }

export function planGithubApiRequest(input: {
  url: string
  kind: GithubContextKind
  /** The M86 keychain reference — `keychain:<entry>` — never the token. */
  tokenRef: string
  visibility: 'public' | 'private'
}): GithubApiPlan {
  if (input.tokenRef.trim() === '') return { ok: false, reason: 'auth-required' }
  const page = parseGithubUrl(input.url)
  if (!page.ok) return { ok: false, reason: page.reason }
  let endpoint: string
  let accept = 'application/vnd.github+json'
  if (page.kind === 'pull') {
    endpoint =
      'https://api.github.com/repos/' +
      page.owner +
      '/' +
      page.repo +
      '/pulls/' +
      String(page.number)
    accept = 'application/vnd.github.v3.diff'
  } else if (page.kind === 'issue') {
    endpoint =
      'https://api.github.com/repos/' +
      page.owner +
      '/' +
      page.repo +
      '/issues/' +
      String(page.number)
  } else if (page.kind === 'commit') {
    endpoint =
      'https://api.github.com/repos/' + page.owner + '/' + page.repo + '/commits/' + page.sha
    accept = 'application/vnd.github.v3.diff'
  } else if (page.kind === 'file') {
    endpoint =
      'https://api.github.com/repos/' +
      page.owner +
      '/' +
      page.repo +
      '/contents/' +
      page.path +
      '?ref=' +
      encodeURIComponent(page.ref)
  } else {
    endpoint =
      'https://api.github.com/repos/' +
      page.owner +
      '/' +
      page.repo +
      '/actions/runs/' +
      String(page.runId) +
      '/logs'
  }
  return { ok: true, endpoint, authorization: 'bearer ' + input.tokenRef, accept }
}

// ---------------------------------------------------------------------------
// The compose plan (privacy controls + the no-send attach)
// ---------------------------------------------------------------------------

export interface GithubContextFacts {
  /** The PR/commit unified diff (pull/commit kinds). */
  diff?: string
  /** The issue thread comments (issue kind). */
  comments?: readonly GithubComment[]
  /** The commit message + stat (commit kind). */
  commitMessage?: string
  /** The file content (file kind). */
  file?: string
  /** The Actions log (actions kind). */
  log?: string
  /** The page title when the page has one. */
  title?: string
}

/** The trim refusal mapping: an unrepresentable fact is a payload cap
 * refusal, an empty fact is empty — both honest, both typed. */
function trimRefusal(reason: string): string {
  return reason === 'over-budget' ? 'payload-over-budget' : 'empty-context'
}

export type GithubContextPlan =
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

/**
 * The compose gate, in order: auth (the M86 keychain reference) → the
 * private-visibility warning (explicit confirmation required — the
 * composed payload carries the warning line) → the per-kind extractor
 * trim → the M18 outbound secret policy (redact mode: findings ride the
 * verdict, redacted bytes ride the payload) → the payload cap (an
 * over-budget compose refuses honestly). The insert is ALWAYS
 * `position: append` on the existing attach path — "Open or focus the
 * assistant tab and insert (no send)."
 */
export function planGithubContext(input: {
  page: GithubPage
  /** The repo visibility from the page/API — private needs confirmation. */
  visibility: 'public' | 'private'
  tokenRef: string
  facts: GithubContextFacts
  confirmedPrivate: boolean
  now: number
  secretMode?: SecretMode
}): GithubContextPlan {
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
      maxChars: GITHUB_CONTEXT_LIMITS.maxDiffChars,
    })
    if (!trimmed.ok) return { ok: false, reason: trimRefusal(trimmed.reason) }
    context = trimmed.text
    if (input.facts.commitMessage !== undefined && page.kind === 'commit') {
      context = input.facts.commitMessage + '\n\n' + context
    }
  } else if (page.kind === 'issue') {
    const trimmed = trimGithubComments(input.facts.comments ?? [], {
      maxComments: GITHUB_CONTEXT_LIMITS.maxComments,
    })
    if (!trimmed.ok) return { ok: false, reason: trimRefusal(trimmed.reason) }
    context = trimmed.text
  } else if (page.kind === 'file') {
    const trimmed = trimGithubFile(input.facts.file ?? '', {
      maxLines: GITHUB_CONTEXT_LIMITS.maxFileLines,
    })
    if (!trimmed.ok) return { ok: false, reason: trimRefusal(trimmed.reason) }
    context = trimmed.text
  } else {
    const trimmed = trimGithubActionsLog(input.facts.log ?? '', {
      maxChars: GITHUB_CONTEXT_LIMITS.maxLogChars,
    })
    if (!trimmed.ok) return { ok: false, reason: trimRefusal(trimmed.reason) }
    context = trimmed.text
  }
  const pageUrl =
    page.kind === 'pull'
      ? 'https://github.com/' + page.owner + '/' + page.repo + '/pull/' + String(page.number)
      : page.kind === 'issue'
        ? 'https://github.com/' + page.owner + '/' + page.repo + '/issues/' + String(page.number)
        : page.kind === 'commit'
          ? 'https://github.com/' + page.owner + '/' + page.repo + '/commit/' + page.sha
          : page.kind === 'file'
            ? 'https://github.com/' +
              page.owner +
              '/' +
              page.repo +
              '/blob/' +
              encodeURIComponent(page.ref) +
              '/' +
              page.path
            : 'https://github.com/' +
              page.owner +
              '/' +
              page.repo +
              '/actions/runs/' +
              String(page.runId)
  const header =
    '### GitHub — ' +
    page.owner +
    '/' +
    page.repo +
    (page.kind === 'pull' || page.kind === 'issue' ? '#' + String(page.number) : '') +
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
  if (candidate.length > GITHUB_CONTEXT_LIMITS.maxPayloadChars) {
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
