/**
 * M168 — issue tracker providers: Linear, Jira and Notion tasks (the
 * pure half).
 *
 * milestones/M168.md scope, quoted verbatim:
 *   - "Provider plugins using the plugin API as proof of the SDK." —
 *     the plugin half lives in packages/plugin-trackers; THIS module is
 *     the pure engine those plugins consume (every endpoint, header and
 *     parse decision is planned here, exactly the M166/M167 discipline).
 *   - "OAuth via companion/keychain." — the token exists ONLY as the
 *     M86 keychain REFERENCE (`keychain:<tracker>`); request plans
 *     carry the reference, never bytes.
 *   - "Search and attach issues; create issues from tasks." — the
 *     search/create planners over the three trackers' real API shapes.
 *   - "Rate-limit and error handling." — the failure taxonomy (429 with
 *     Retry-After, auth-invalid, transient, permanent) and the bounded
 *     offline queue.
 *
 * Plan acceptance criteria pinned here (quoted verbatim):
 *   - "OAuth tokens never exposed to the browser." — an empty keychain
 *     reference refuses with `auth-required`; no plan carries token
 *     bytes.
 *   - "Works offline gracefully." — failures classify transiently, the
 *     bounded queue refuses growth past the cap, and nothing throws.
 */
import { describe, expect, it } from 'vitest'
import {
  ISSUE_TRACKER_IDS,
  ISSUE_TRACKERS,
  TRACKER_QUEUE_CAP,
  classifyTrackerFailure,
  parseIssueCreateResponse,
  parseIssueSearch,
  planIssueCreate,
  planIssueSearch,
  planTrackerQueueEntry,
} from '../src/issue-providers'

describe('M168 scope: the tracker provider table', () => {
  it('registers exactly the three trackers with their real API bases', () => {
    expect(ISSUE_TRACKER_IDS).toEqual(['linear', 'jira', 'notion'])
    expect(ISSUE_TRACKERS.linear?.apiBase).toBe('https://api.linear.app')
    expect(ISSUE_TRACKERS.linear?.authScheme).toBe('bearer')
    expect(ISSUE_TRACKERS.jira?.authScheme).toBe('basic')
    expect(ISSUE_TRACKERS.jira?.apiBase).toBe(null) // the per-user site rides baseUrl
    expect(ISSUE_TRACKERS.notion?.apiBase).toBe('https://api.notion.com')
    expect(ISSUE_TRACKERS.notion?.extraHeaders?.['Notion-Version']).toBeTruthy()
  })
})

describe("M168 acceptance: 'OAuth tokens never exposed to the browser.'", () => {
  it('plans search requests with the authorization value BY REFERENCE', () => {
    const linear = planIssueSearch({
      tracker: 'linear',
      tokenRef: 'keychain:linear',
      query: 'crash on save',
      limit: 5,
    })
    expect(linear.ok).toBe(true)
    if (!linear.ok) return
    expect(linear.url).toBe('https://api.linear.app/graphql')
    expect(linear.method).toBe('POST')
    expect(linear.authorization).toBe('bearer keychain:linear')
    expect(linear.body).toContain('crash on save')
    expect(linear.body).not.toContain('lin_api_')

    const jira = planIssueSearch({
      tracker: 'jira',
      tokenRef: 'keychain:jira',
      query: 'crash on save',
      baseUrl: 'https://acme.atlassian.net',
    })
    expect(jira.ok).toBe(true)
    if (!jira.ok) return
    expect(jira.url).toBe('https://acme.atlassian.net/rest/api/3/search/jql')
    expect(jira.authorization).toBe('basic keychain:jira')

    const notion = planIssueSearch({
      tracker: 'notion',
      tokenRef: 'keychain:notion',
      query: 'crash on save',
    })
    expect(notion.ok).toBe(true)
    if (!notion.ok) return
    expect(notion.url).toBe('https://api.notion.com/v1/search')
    expect(notion.authorization).toBe('bearer keychain:notion')
  })

  it('refuses an empty keychain reference with auth-required', () => {
    const refused = planIssueSearch({ tracker: 'linear', tokenRef: '  ', query: 'x' })
    expect(refused).toMatchObject({ ok: false, reason: 'auth-required' })
  })

  it('refuses a non-https jira site and a foreign baseUrl shape', () => {
    expect(
      planIssueSearch({
        tracker: 'jira',
        tokenRef: 'k',
        query: 'x',
        baseUrl: 'http://acme.example',
      })
    ).toMatchObject({ ok: false, reason: 'jira-site-must-be-https' })
    expect(
      planIssueSearch({ tracker: 'jira', tokenRef: 'k', query: 'x', baseUrl: 'not a url' })
    ).toMatchObject({ ok: false, reason: 'jira-site-invalid' })
  })
})

describe('M168 scope: "Search and attach issues; create issues from tasks."', () => {
  it("parses the three trackers' search responses into attach items", () => {
    const linear = parseIssueSearch({
      tracker: 'linear',
      body: JSON.stringify({
        data: {
          searchIssues: {
            nodes: [
              {
                id: 'iss_1',
                identifier: 'WID-12',
                title: 'Crash on save',
                url: 'https://linear.app/acme/issue/WID-12',
                state: { name: 'In Progress' },
              },
            ],
          },
        },
      }),
    })
    expect(linear.ok).toBe(true)
    if (!linear.ok) return
    expect(linear.items[0]).toMatchObject({ id: 'iss_1', key: 'WID-12', title: 'Crash on save' })

    const jira = parseIssueSearch({
      tracker: 'jira',
      baseUrl: 'https://acme.atlassian.net',
      body: JSON.stringify({
        issues: [
          {
            id: '10001',
            key: 'WID-9',
            fields: { summary: 'Crash on save', status: { name: 'Open' } },
          },
        ],
      }),
    })
    expect(jira.ok).toBe(true)
    if (!jira.ok) return
    expect(jira.items[0]).toMatchObject({
      id: '10001',
      key: 'WID-9',
      url: 'https://acme.atlassian.net/browse/WID-9',
    })

    const notion = parseIssueSearch({
      tracker: 'notion',
      body: JSON.stringify({
        results: [
          {
            object: 'page',
            id: 'page-1',
            url: 'https://notion.so/page-1',
            properties: { Name: { type: 'title', title: [{ plain_text: 'Crash on save' }] } },
          },
        ],
      }),
    })
    expect(notion.ok).toBe(true)
    if (!notion.ok) return
    expect(notion.items[0]).toMatchObject({ id: 'page-1', title: 'Crash on save' })
  })

  it('plans create requests per tracker and parses the created issue', () => {
    const linear = planIssueCreate({
      tracker: 'linear',
      tokenRef: 'keychain:linear',
      title: 'Crash on save',
      description: 'Steps…',
      projectId: 'team_1',
    })
    expect(linear.ok).toBe(true)
    if (!linear.ok) return
    expect(linear.url).toBe('https://api.linear.app/graphql')
    expect(linear.body).toContain('issueCreate')

    const jira = planIssueCreate({
      tracker: 'jira',
      tokenRef: 'keychain:jira',
      title: 'Crash on save',
      description: 'Steps…',
      baseUrl: 'https://acme.atlassian.net',
      projectId: 'WID',
    })
    expect(jira.ok).toBe(true)
    if (!jira.ok) return
    expect(jira.url).toBe('https://acme.atlassian.net/rest/api/3/issue')
    expect(jira.body).toContain('"summary":"Crash on save"')

    const created = parseIssueCreateResponse({
      tracker: 'linear',
      body: JSON.stringify({
        data: {
          issueCreate: {
            success: true,
            issue: {
              id: 'iss_9',
              identifier: 'WID-77',
              url: 'https://linear.app/acme/issue/WID-77',
            },
          },
        },
      }),
    })
    expect(created.ok).toBe(true)
    if (!created.ok) return
    expect(created.item.key).toBe('WID-77')
  })
})

describe('M168 scope: "Rate-limit and error handling."', () => {
  it('classifies failures honestly across the taxonomy', () => {
    const rate = classifyTrackerFailure({ status: 429, retryAfterSeconds: 45, now: 1_000 })
    expect(rate).toMatchObject({ kind: 'rate-limited', retryAfterMs: 45_000 })
    const rateDefault = classifyTrackerFailure({ status: 429, now: 1_000 })
    expect(rateDefault).toMatchObject({ kind: 'rate-limited', retryAfterMs: 30_000 })
    expect(classifyTrackerFailure({ status: 401, now: 1_000 })).toMatchObject({
      kind: 'auth-invalid',
    })
    expect(classifyTrackerFailure({ status: 503, now: 1_000 })).toMatchObject({ kind: 'transient' })
    expect(classifyTrackerFailure({ networkError: true, now: 1_000 })).toMatchObject({
      kind: 'transient',
    })
    expect(classifyTrackerFailure({ status: 422, now: 1_000 })).toMatchObject({ kind: 'permanent' })
    expect(classifyTrackerFailure({ status: 200, now: 1_000 })).toMatchObject({ kind: 'ok' })
  })
})

describe("M168 acceptance: 'Works offline gracefully.'", () => {
  it('queues offline creates into a bounded, deduped queue', () => {
    const entry = planTrackerQueueEntry({
      tracker: 'linear',
      title: 'Crash on save',
      queuedBefore: 0,
      now: 1_700_000_000_000,
    })
    expect(entry.ok).toBe(true)
    if (!entry.ok) return
    expect(entry.entry.key).toBe('linear:crash-on-save')
    const again = planTrackerQueueEntry({
      tracker: 'linear',
      title: 'Crash on save',
      queuedBefore: 0,
      now: 1_700_000_000_000,
    })
    expect(again.ok).toBe(true)
    if (!again.ok) return
    expect(again.entry.key).toBe(entry.entry.key) // the dedupe key matches
    const full = planTrackerQueueEntry({
      tracker: 'jira',
      title: 'another task',
      queuedBefore: TRACKER_QUEUE_CAP,
      now: 1_700_000_000_000,
    })
    expect(full).toMatchObject({ ok: false, reason: 'queue-full' })
    expect(
      planTrackerQueueEntry({ tracker: 'jira', title: '   ', queuedBefore: 0, now: 1 })
    ).toMatchObject({ ok: false, reason: 'empty-title' })
  })
})
