/**
 * M166 — GitHub integration (pure half): context buttons, review mode,
 * Actions logs.
 *
 * milestones/M166.md scope, quoted verbatim:
 *   - "Content script on github.com (optional permission) producing
 *     context via DOM and API with the user's token from keychain."
 *   - "PR diff, issue thread, commit, file and Actions log extractors
 *     with trimming."
 *   - "Review mode template with checklists."
 *   - "Open or focus the assistant tab and insert (no send)."
 *   - "Privacy controls and private repo warnings."
 *
 * Plan acceptance criteria pinned here (quoted verbatim):
 *   - "Works on public and private repos with user's own auth." — the
 *     auth decision carries the M86 keychain REFERENCE (never the
 *     token bytes) and the private-visibility verdict requires the
 *     explicit user confirmation before any context is composed.
 *   - "No data leaves except into the user's chosen assistant
 *     composer." — the attach plan has NO send member: it composes the
 *     payload for the existing insert/attach path only, and a
 *     send-shaped intent refuses with `send-refused`.
 *   - "Logs trimmed to failures." — the Actions-log trim keeps ONLY the
 *     failing steps (successful steps are counted, never attached).
 *
 * PURE module (no DOM, no chrome.*, no fetch — exactly the web-clipper
 * discipline): the page harvester, the background gate and the buttons
 * are caller seams (github-net.ts / the dom suite).
 */
import { describe, expect, it } from 'vitest'
import {
  GITHUB_CONTEXT_KINDS,
  GITHUB_CONTEXT_LIMITS,
  buildGithubReviewTemplate,
  parseGithubUrl,
  planGithubApiRequest,
  planGithubContext,
  resolveGithubIntent,
  trimGithubActionsLog,
  trimGithubComments,
  trimGithubDiff,
  trimGithubFile,
} from '../../src/features/github-context'

const PR_URL = 'https://github.com/acme/widget/pull/128'
const prPage = () => parseGithubUrl(PR_URL)

describe('M166 the URL router (scope: context buttons on github.com)', () => {
  it('routes the five context kinds fail-closed', () => {
    expect(GITHUB_CONTEXT_KINDS).toEqual(['pull', 'issue', 'commit', 'file', 'actions'])
    const pr = parseGithubUrl('https://github.com/acme/widget/pull/128')
    expect(pr).toMatchObject({ ok: true, kind: 'pull', owner: 'acme', repo: 'widget', number: 128 })
    const issue = parseGithubUrl('https://github.com/acme/widget/issues/42')
    expect(issue).toMatchObject({ ok: true, kind: 'issue', number: 42 })
    const commit = parseGithubUrl('https://github.com/acme/widget/commit/abc123def456')
    expect(commit).toMatchObject({ ok: true, kind: 'commit', sha: 'abc123def456' })
    const file = parseGithubUrl('https://github.com/acme/widget/blob/main/src/a.ts')
    expect(file).toMatchObject({ ok: true, kind: 'file', path: 'src/a.ts', ref: 'main' })
    const run = parseGithubUrl('https://github.com/acme/widget/actions/runs/8155390136')
    expect(run).toMatchObject({ ok: true, kind: 'actions', runId: 8155390136 })
  })

  it('refuses non-github hosts and malformed paths by name', () => {
    expect(parseGithubUrl('https://gitlab.com/acme/widget/pull/1').ok).toBe(false)
    expect(parseGithubUrl('https://github.com/acme').ok).toBe(false)
    expect(parseGithubUrl('https://github.com/acme/widget/pull/not-a-number').ok).toBe(false)
    expect(parseGithubUrl('javascript:alert(1)').ok).toBe(false)
  })
})

describe('M166 scope: "PR diff, issue thread, commit, file and Actions log extractors with trimming."', () => {
  it('trims a PR diff at line boundaries, keeping file headers and naming the cut', () => {
    const diff = [
      'diff --git a/src/a.ts b/src/a.ts',
      'index 111..222 100644',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -1,3 +1,3 @@',
      ' keep me',
      '-const a = 1',
      '+const a = 2',
      ' keep me too',
      'diff --git a/src/huge.ts b/src/huge.ts',
      '--- a/src/huge.ts',
      '+++ b/src/huge.ts',
      '@@ -1,2 +1,2 @@',
      '-drop line one',
      '+drop line one changed',
    ].join('\n')
    const trimmed = trimGithubDiff(diff, { maxChars: 160 })
    expect(trimmed.ok).toBe(true)
    if (!trimmed.ok) return
    expect(trimmed.text).toContain('diff --git a/src/a.ts b/src/a.ts')
    expect(trimmed.text).toContain('+const a = 2')
    expect(trimmed.text).toContain('[… 1 file diff omitted …]')
    // Line boundaries: no partial line survives.
    for (const line of trimmed.text.split('\n')) {
      expect(line.endsWith('const a =')).toBe(false)
    }
  })

  it('trims an issue thread to the opener plus the newest comments', () => {
    const comments = Array.from({ length: 12 }, (_, i) => ({
      author: 'user' + String(i),
      body: 'comment body ' + String(i),
    }))
    const trimmed = trimGithubComments(comments, { maxComments: 3 })
    expect(trimmed.ok).toBe(true)
    if (!trimmed.ok) return
    expect(trimmed.text).toContain('@user0')
    expect(trimmed.text).toContain('comment body 0')
    expect(trimmed.text).toContain('@user11')
    expect(trimmed.text).toContain('[… 8 earlier comments omitted …]')
    expect(trimmed.text).not.toContain('comment body 7')
  })

  it("acceptance: 'Logs trimmed to failures.' — successful steps are counted, never attached", () => {
    const log = [
      '2026-01-01T00:00:00Z ##[group]Run build',
      '2026-01-01T00:00:01Z node build.js',
      '2026-01-01T00:00:02Z ##[endgroup]',
      '2026-01-01T00:00:03Z ##[group]Run tests',
      '2026-01-01T00:00:04Z vitest run',
      '2026-01-01T00:00:05Z ##[endgroup]',
      '2026-01-01T00:00:06Z ##[group]Run deploy',
      '2026-01-01T00:00:07Z Error: the deploy failed',
      '2026-01-01T00:00:08Z ##[error]Process completed with exit code 1.',
      '2026-01-01T00:00:09Z ##[endgroup]',
    ].join('\n')
    const trimmed = trimGithubActionsLog(log, { maxChars: 400 })
    expect(trimmed.ok).toBe(true)
    if (!trimmed.ok) return
    expect(trimmed.text).toContain('Run deploy')
    expect(trimmed.text).toContain('the deploy failed')
    expect(trimmed.text).toContain('##[error]Process completed with exit code 1.')
    expect(trimmed.text).not.toContain('node build.js')
    expect(trimmed.text).toContain('[… 2 successful steps omitted …]')
  })

  it('trims a file context with the honest omission marker', () => {
    const lines = Array.from({ length: 500 }, (_, i) => 'line ' + String(i))
    const trimmed = trimGithubFile(lines.join('\n'), { maxLines: 50 })
    expect(trimmed.ok).toBe(true)
    if (!trimmed.ok) return
    expect(trimmed.text.split('\n').length).toBe(51) // 50 lines + the marker
    expect(trimmed.text).toContain('[… 450 lines omitted …]')
  })
})

describe('M166 scope: "Review mode template with checklists."', () => {
  it('renders the review template over the attached context with real checkboxes', () => {
    const template = buildGithubReviewTemplate({
      kind: 'pull',
      owner: 'acme',
      repo: 'widget',
      number: 128,
      title: 'Fix the overflow',
      context: 'diff --git a/src/a.ts b/src/a.ts',
    })
    expect(template).toContain('## Review — acme/widget#128')
    expect(template).toContain('Fix the overflow')
    expect(template).toContain('- [ ] Correctness: does the change do what it claims?')
    expect(template).toContain('- [ ] Tests: are the new paths covered?')
    expect(template).toContain('- [ ] Security: secrets, injection and permission changes?')
    expect(template).toContain('diff --git a/src/a.ts b/src/a.ts')
    // The provenance header the composer can trace.
    expect(template).toContain('Provenance: github.com/acme/widget/pull/128')
  })
})

describe("M166 acceptance: 'Works on public and private repos with user's own auth.'", () => {
  it('carries the M86 keychain REFERENCE, never token bytes', () => {
    const plan = planGithubApiRequest({
      url: 'https://github.com/acme/widget/pull/128',
      kind: 'pull',
      tokenRef: 'keychain:github-token',
      visibility: 'private',
    })
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    expect(plan.endpoint).toBe('https://api.github.com/repos/acme/widget/pulls/128')
    expect(plan.authorization).toBe('bearer keychain:github-token')
    expect(JSON.stringify(plan)).not.toContain('ghp_')
  })

  it('private repos warn and refuse until the user confirms; public repos pass', () => {
    const publicPlan = planGithubContext({
      page: prPage(),
      visibility: 'public',
      tokenRef: 'keychain:github-token',
      facts: { diff: 'diff --git a/src/a.ts b/src/a.ts\n+const a = 2\n' },
      confirmedPrivate: false,
      now: 1_700_000_000_000,
    })
    expect(publicPlan.ok).toBe(true)
    if (publicPlan.ok) {
      expect(publicPlan.payload).toContain('Provenance: github.com/acme/widget/pull/128')
      expect(publicPlan.requiresConfirmation).toBe(false)
    }

    const privateRefused = planGithubContext({
      page: prPage(),
      visibility: 'private',
      tokenRef: 'keychain:github-token',
      facts: { diff: 'diff --git a/src/a.ts b/src/a.ts\n+const a = 2\n' },
      confirmedPrivate: false,
      now: 1_700_000_000_000,
    })
    expect(privateRefused).toMatchObject({ ok: false, reason: 'private-confirm-required' })

    const privateConfirmed = planGithubContext({
      page: prPage(),
      visibility: 'private',
      tokenRef: 'keychain:github-token',
      facts: { diff: 'diff --git a/src/a.ts b/src/a.ts\n+const a = 2\n' },
      confirmedPrivate: true,
      now: 1_700_000_000_000,
    })
    expect(privateConfirmed.ok).toBe(true)
    if (privateConfirmed.ok) {
      expect(privateConfirmed.requiresConfirmation).toBe(true)
      expect(privateConfirmed.payload).toContain('private repository')
    }
  })

  it('refuses to compose without the keychain token reference', () => {
    const plan = planGithubContext({
      page: prPage(),
      tokenRef: '',
      facts: { diff: 'diff --git a/src/a.ts b/src/a.ts\n+const a = 2\n' },
      confirmedPrivate: false,
      now: 1_700_000_000_000,
    })
    expect(plan).toMatchObject({ ok: false, reason: 'auth-required' })
  })
})

describe("M166 acceptance: 'No data leaves except into the user's chosen assistant composer.'", () => {
  it('the attach plan inserts into the composer and structurally cannot send', () => {
    const plan = planGithubContext({
      page: prPage(),
      visibility: 'public',
      tokenRef: 'keychain:github-token',
      facts: { diff: 'diff --git a/src/a.ts b/src/a.ts\n+const a = 2\n' },
      confirmedPrivate: false,
      now: 1_700_000_000_000,
    })
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    expect(plan.insert).toEqual({ position: 'append' })
    expect(Object.keys(plan).some((k) => k.toLowerCase() === 'send')).toBe(false)
    expect(resolveGithubIntent('send')).toEqual({ ok: false, reason: 'send-refused' })
    expect(resolveGithubIntent('attach-diff')).toEqual({ ok: true, intent: 'attach-diff' })
  })

  it('the outbound payload rides the M18 secret policy before anything composes', () => {
    const plan = planGithubContext({
      page: prPage(),
      visibility: 'public',
      tokenRef: 'keychain:github-token',
      facts: {
        diff:
          'diff --git a/.env b/.env\n+SECRET=' +
          ['sk_live_', 'aB3cD4eF5gH6iJ7kL8mN9oP0qR1sT2u'].join('') +
          '\n',
      },
      confirmedPrivate: false,
      now: 1_700_000_000_000,
    })
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    expect(plan.secretFindings.length).toBeGreaterThan(0)
    expect(plan.payload).toContain('<REDACTED:')
    expect(plan.payload).not.toContain(['sk_live_', 'aB3cD4eF5gH6iJ7'].join(''))
  })

  it('over-budget context refuses honestly instead of truncating silently', () => {
    const plan = planGithubContext({
      page: prPage(),
      visibility: 'public',
      tokenRef: 'keychain:github-token',
      facts: { diff: 'x'.repeat(GITHUB_CONTEXT_LIMITS.maxPayloadChars + 1) },
      confirmedPrivate: false,
      now: 1_700_000_000_000,
    })
    expect(plan).toMatchObject({ ok: false, reason: 'payload-over-budget' })
  })
})
