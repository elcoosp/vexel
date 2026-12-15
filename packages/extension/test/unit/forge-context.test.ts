/**
 * M167 — GitLab, Bitbucket and Gitea context providers (pure half).
 *
 * milestones/M167.md scope, quoted verbatim:
 *   - "Provider interface generalized from GitHub integration."
 *   - "Implementations for the three forges."
 *   - "Token handling via keychain."
 *   - "Fixtures and canaries."
 *   - "Docs."
 *
 * Plan acceptance criteria pinned here (quoted verbatim):
 *   - "Parity with GitHub features where APIs allow." — the same five
 *     context kinds, the same trimmer discipline (the M166 trimmers are
 *     the generalized ones, re-exported forge-neutrally), a per-forge
 *     CI-log grammar (Gitea Actions is GitHub-compatible; GitLab rides
 *     section markers; Bitbucket's log is a single stream), the same
 *     compose gate chain (auth → private-confirm → trim → M18 scan →
 *     cap → no-send insert) and the same review checklist.
 *   - "No tokens in browser storage." — the token exists ONLY as the
 *     M86 keychain REFERENCE (`keychain:<forge>`); plans carry the
 *     reference, never bytes, and an empty reference refuses with
 *     `auth-required`.
 *   - "Canary live." — the fixture corpus (the dom suite) pins the
 *     harvest shapes; the provider table pins the URL grammars.
 *
 * PURE module (no DOM, no chrome.*, no fetch — exactly the M166
 * github-context discipline).
 */
import { describe, expect, it } from 'vitest'
import {
  FORGE_CONTEXT_LIMITS,
  FORGE_PROVIDER_IDS,
  FORGE_PROVIDERS,
  buildForgeReviewTemplate,
  parseForgeUrl,
  planForgeApiRequest,
  planForgeContext,
  resolveForgeIntent,
  trimGitlabJobLog,
  trimBitbucketStreamLog,
  trimForgeComments,
  trimForgeDiff,
  trimForgeFile,
} from '../../src/features/forge-context'

describe('M167 scope: "Provider interface generalized from GitHub integration."', () => {
  it('registers exactly the three forges with their API bases and auth schemes', () => {
    expect(FORGE_PROVIDER_IDS).toEqual(['gitlab', 'bitbucket', 'gitea'])
    expect(FORGE_PROVIDERS.gitlab?.host).toBe('gitlab.com')
    expect(FORGE_PROVIDERS.gitlab?.apiBase).toBe('https://gitlab.com/api/v4')
    expect(FORGE_PROVIDERS.gitlab?.authScheme).toBe('private-token')
    expect(FORGE_PROVIDERS.bitbucket?.host).toBe('bitbucket.org')
    expect(FORGE_PROVIDERS.bitbucket?.apiBase).toBe('https://api.bitbucket.org/2.0')
    expect(FORGE_PROVIDERS.bitbucket?.authScheme).toBe('basic')
    expect(FORGE_PROVIDERS.gitea?.host).toBe('gitea.com')
    expect(FORGE_PROVIDERS.gitea?.apiBase).toBe('https://gitea.com/api/v1')
    expect(FORGE_PROVIDERS.gitea?.authScheme).toBe('bearer')
  })

  it('routes the five context kinds on all three forges, fail-closed', () => {
    const pull = parseForgeUrl('https://gitlab.com/acme/widget/-/merge_requests/128')
    expect(pull).toMatchObject({
      ok: true,
      provider: 'gitlab',
      kind: 'pull',
      owner: 'acme',
      repo: 'widget',
      number: 128,
    })
    const issue = parseForgeUrl('https://bitbucket.org/acme/widget/issues/42')
    expect(issue).toMatchObject({
      ok: true,
      provider: 'bitbucket',
      kind: 'issue',
      number: 42,
    })
    const commit = parseForgeUrl('https://gitea.com/acme/widget/commit/abc123def456')
    expect(commit).toMatchObject({
      ok: true,
      provider: 'gitea',
      kind: 'commit',
      sha: 'abc123def456',
    })
    const file = parseForgeUrl('https://gitlab.com/acme/widget/-/blob/main/src/a.ts')
    expect(file).toMatchObject({ ok: true, kind: 'file', path: 'src/a.ts', ref: 'main' })
    const run = parseForgeUrl('https://bitbucket.org/acme/widget/pipelines/results/815')
    expect(run).toMatchObject({ ok: true, kind: 'ci', runId: 815 })
    const pipeline = parseForgeUrl('https://gitlab.com/acme/widget/-/pipelines/9912')
    expect(pipeline).toMatchObject({ ok: true, provider: 'gitlab', kind: 'ci', runId: 9912 })
  })

  it('refuses non-forge hosts, sub-page noise and malformed numbers by name', () => {
    expect(parseForgeUrl('https://github.com/acme/widget/pull/1').ok).toBe(false)
    expect(parseForgeUrl('https://gitlab.com/acme/widget/-/merge_requests/not-a-number').ok).toBe(
      false
    )
    expect(parseForgeUrl('https://bitbucket.org/acme').ok).toBe(false)
    expect(parseForgeUrl('javascript:alert(1)').ok).toBe(false)
    expect(parseForgeUrl('https://gitlab.com/acme/widget/-/merge_requests/128/diffs').ok).toBe(
      false
    )
  })
})

describe('M167 scope: "Token handling via keychain."', () => {
  it('plans per-forge endpoints with the authorization value BY REFERENCE', () => {
    const plan = planForgeApiRequest({
      url: 'https://gitlab.com/acme/widget/-/merge_requests/128',
      tokenRef: 'keychain:gitlab',
    })
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    expect(plan.endpoint).toBe(
      'https://gitlab.com/api/v4/projects/acme%2Fwidget/merge_requests/128.diff'
    )
    expect(plan.authorization).toBe('private-token keychain:gitlab')
    expect(plan.authorization).not.toContain('glpat-')
    const bb = planForgeApiRequest({
      url: 'https://bitbucket.org/acme/widget/pull-requests/7',
      tokenRef: 'keychain:bitbucket',
    })
    expect(bb.ok).toBe(true)
    if (!bb.ok) return
    expect(bb.endpoint).toBe(
      'https://api.bitbucket.org/2.0/repositories/acme/widget/pullrequests/7/diff'
    )
    expect(bb.authorization).toBe('basic keychain:bitbucket')
    const gt = planForgeApiRequest({
      url: 'https://gitea.com/acme/widget/pulls/3',
      tokenRef: 'keychain:gitea',
    })
    expect(gt.ok).toBe(true)
    if (!gt.ok) return
    expect(gt.endpoint).toBe('https://gitea.com/api/v1/repos/acme/widget/pulls/3.diff')
    expect(gt.authorization).toBe('bearer keychain:gitea')
  })

  it("acceptance: 'No tokens in browser storage.' — an empty reference refuses with auth-required", () => {
    const refused = planForgeApiRequest({
      url: 'https://gitlab.com/acme/widget/-/issues/9',
      tokenRef: '   ',
    })
    expect(refused).toMatchObject({ ok: false, reason: 'auth-required' })
  })
})

describe("M167 acceptance: 'Parity with GitHub features where APIs allow.'", () => {
  it('keeps the diff/comment/file trimmers (the generalized M166 ones)', () => {
    const diff = 'diff --git a/src/a.ts b/src/a.ts\n-const a = 1\n+const a = 2'
    const trimmed = trimForgeDiff(diff, { maxChars: FORGE_CONTEXT_LIMITS.maxDiffChars })
    expect(trimmed.ok).toBe(true)
    const thread = trimForgeComments(
      [
        { author: 'u0', body: 'opener' },
        { author: 'u1', body: 'reply' },
      ],
      { maxComments: 5 }
    )
    expect(thread.ok).toBe(true)
    const file = trimForgeFile('l1\nl2', { maxLines: 400 })
    expect(file.ok).toBe(true)
  })

  it("trims CI logs to failures — 'Logs trimmed to failures.' parity, per-forge grammar", () => {
    // GitLab: section_start/section_end markers, the ERROR: convention.
    const gitlabLog = [
      '2026-01-01T00:00:00Z section_start:1:build\r',
      '2026-01-01T00:00:01Z make all',
      '2026-01-01T00:00:02Z section_end:2:build\r',
      '2026-01-01T00:00:03Z section_start:3:deploy\r',
      '2026-01-01T00:00:04Z ERROR: Job failed: deploy refused',
      '2026-01-01T00:00:05Z section_end:5:deploy\r',
    ].join('\n')
    const gitlab = trimGitlabJobLog(gitlabLog, { maxChars: FORGE_CONTEXT_LIMITS.maxLogChars })
    expect(gitlab.ok).toBe(true)
    if (!gitlab.ok) return
    expect(gitlab.text).toContain('ERROR: Job failed: deploy refused')
    expect(gitlab.text).toContain('section_start:3:deploy')
    expect(gitlab.text).not.toContain('make all')
    expect(gitlab.omitted).toBe(1)
    // Bitbucket: no step markers — the single stream is the failure
    // surface when it carries a failure line, otherwise named empty.
    const bbLog = ['clone ok', 'build ok', 'ERROR: xcodebuild exited 65'].join('\n')
    const bb = trimBitbucketStreamLog(bbLog, { maxChars: FORGE_CONTEXT_LIMITS.maxLogChars })
    expect(bb.ok).toBe(true)
    if (!bb.ok) return
    expect(bb.text).toContain('ERROR: xcodebuild exited 65')
    const bbClean = trimBitbucketStreamLog('all steps passed\n', {
      maxChars: FORGE_CONTEXT_LIMITS.maxLogChars,
    })
    expect(bbClean.ok).toBe(true)
    if (!bbClean.ok) return
    expect(bbClean.text).toBe('No failing steps in this run.')
  })

  it('composes through the same gate chain: private-confirm, M18 redact, cap, no-send', () => {
    const page = parseForgeUrl('https://gitlab.com/acme/widget/-/merge_requests/128')
    expect(page.ok).toBe(true)
    if (!page.ok) return
    const refused = planForgeContext({
      page,
      visibility: 'private',
      tokenRef: 'keychain:gitlab',
      facts: { diff: 'diff --git a/src/a.ts b/src/a.ts\n+secret\n' },
      confirmedPrivate: false,
      now: 1_700_000_000_000,
    })
    expect(refused).toMatchObject({ ok: false, reason: 'private-confirm-required' })
    const composed = planForgeContext({
      page,
      visibility: 'private',
      tokenRef: 'keychain:gitlab',
      facts: { diff: 'diff --git a/src/a.ts b/src/a.ts\n+token: AKIAABCDEFGHIJKLMNOP\n' },
      confirmedPrivate: true,
      now: 1_700_000_000_000,
    })
    expect(composed.ok).toBe(true)
    if (!composed.ok) return
    expect(composed.requiresConfirmation).toBe(true)
    expect(composed.insert).toEqual({ position: 'append' })
    expect(composed.payload).toContain('### GitLab — acme/widget!128')
    expect(composed.payload).toContain('Provenance: gitlab.com/acme/widget/-/merge_requests/128')
    expect(composed.payload).not.toContain('AKIAABCDEFGHIJKLMNOP')
    expect(composed.payload).toContain('<REDACTED:')
    expect(composed.secretFindings.length).toBeGreaterThan(0)
  })
})

describe('M167 scope: "Review mode template with checklists." (forge-parity)', () => {
  it('renders per-forge provenance and the fixed checklist', () => {
    const template = buildForgeReviewTemplate({
      provider: 'gitea',
      kind: 'pull',
      owner: 'acme',
      repo: 'widget',
      number: 12,
      title: 'Fix the overflow',
      context: 'diff body',
    })
    expect(template).toContain('## Review — acme/widget#12')
    expect(template).toContain('Provenance: gitea.com/acme/widget/pulls/12')
    expect(template).toContain('- [ ] Correctness')
    const bb = buildForgeReviewTemplate({
      provider: 'bitbucket',
      kind: 'pull',
      owner: 'acme',
      repo: 'widget',
      number: 4,
      context: 'diff body',
    })
    expect(bb).toContain('Provenance: bitbucket.org/acme/widget/pull-requests/4')
  })
})

describe('M166-parity intent guard', () => {
  it('refuses send-shaped intents (the M163 discipline carries over)', () => {
    expect(resolveForgeIntent('attach-diff')).toMatchObject({ ok: true, intent: 'attach-diff' })
    expect(resolveForgeIntent('send the message')).toMatchObject({ ok: false })
  })
})
