/**
 * issue-providers — the M168 issue-tracker provider engine (pure half).
 *
 * M168 (milestones/M168.md): "Offer plugin-based context providers and
 * task sinks for Linear, Jira and Notion."
 *
 * Scope lines pinned here (quoted verbatim):
 *   - "Provider plugins using the plugin API as proof of the SDK." —
 *     the plugins live in packages/plugin-trackers and consume THIS
 *     engine through the public @vexel/plugin-api surface only; every
 *     endpoint, header and parse decision is planned here, exactly the
 *     M166/M167 pure-half discipline.
 *   - "OAuth via companion/keychain." — the token exists ONLY as the
 *     M86 keychain REFERENCE (`keychain:<tracker>`); request plans
 *     carry the reference, never bytes (the host-side broker resolves
 *     the reference at fetch time — the ADR 0117 seam carried over).
 *   - "Search and attach issues; create issues from tasks." — the
 *     search/create planners over the three trackers' real API shapes
 *     (Linear GraphQL, Jira REST v3, Notion REST v1) plus the response
 *     parsers that turn results into attach items.
 *   - "Rate-limit and error handling." — the honest failure taxonomy
 *     (429 with Retry-After, auth-invalid, transient, permanent) and
 *     the bounded, deduped offline queue.
 *
 * Plan acceptance criteria pinned here (quoted verbatim):
 *   - "Built entirely on the public plugin API." — enforced in the
 *     plugin half's contract tests (the mock host + the real broker);
 *     this module carries no plugin-API dependency, it is the pure
 *     planning the plugins ride.
 *   - "OAuth tokens never exposed to the browser." — an empty keychain
 *     reference refuses with `auth-required`; no plan ever carries
 *     token bytes.
 *   - "Works offline gracefully." — failures classify transiently, the
 *     queue refuses growth past the cap, nothing throws.
 *
 * PURE module (no fetch, no chrome.*, no plugin API — the plugins are
 * the callers).
 */

// ---------------------------------------------------------------------------
// The provider table
// ---------------------------------------------------------------------------

/** The three trackers this milestone implements. */
export const ISSUE_TRACKER_IDS = ['linear', 'jira', 'notion'] as const

export type IssueTrackerId = (typeof ISSUE_TRACKER_IDS)[number]

/** One tracker's contract: the facts every seam reads instead of guessing. */
export interface IssueTrackerProvider {
  id: IssueTrackerId
  /** The display name for notifications and titles. */
  displayName: string
  /**
   * The fixed API base; `null` when the base is per-user (Jira's site
   * origin rides the `baseUrl` planner input, validated https).
   */
  apiBase: string | null
  /** The Authorization scheme the tracker's API expects (value BY REFERENCE). */
  authScheme: 'bearer' | 'basic'
  /** Extra fixed headers the API requires (Notion's version header). */
  extraHeaders?: Readonly<Record<string, string>>
}

export const ISSUE_TRACKERS: Record<IssueTrackerId, IssueTrackerProvider> = {
  linear: {
    id: 'linear',
    displayName: 'Linear',
    apiBase: 'https://api.linear.app',
    authScheme: 'bearer',
  },
  jira: {
    id: 'jira',
    displayName: 'Jira',
    apiBase: null,
    authScheme: 'basic',
  },
  notion: {
    id: 'notion',
    displayName: 'Notion',
    apiBase: 'https://api.notion.com',
    authScheme: 'bearer',
    extraHeaders: { 'Notion-Version': '2022-06-11' },
  },
}

// ---------------------------------------------------------------------------
// The request planners (search + create)
// ---------------------------------------------------------------------------

export type TrackerRequestPlan =
  | {
      ok: true
      tracker: IssueTrackerId
      url: string
      method: 'GET' | 'POST'
      /** The headers EXACTLY as the plugin passes them to api.fetch — the authorization value is the keychain REFERENCE. */
      headers: Record<string, string>
      /** The authorization header value, spelled out for the tests and the audit. */
      authorization: string
      body?: string
    }
  | { ok: false; reason: string }

const SEARCH_LIMIT_DEFAULT = 8
const SEARCH_LIMIT_MAX = 25

/** The Jira site origin validator: https, hostname only, no path/query. */
function parseJiraSite(
  baseUrl: string
): { ok: true; origin: string } | { ok: false; reason: string } {
  let parsed: URL
  try {
    parsed = new URL(baseUrl)
  } catch {
    return { ok: false, reason: 'jira-site-invalid' }
  }
  if (parsed.protocol !== 'https:') return { ok: false, reason: 'jira-site-must-be-https' }
  if (parsed.pathname !== '/' || parsed.search !== '')
    return { ok: false, reason: 'jira-site-invalid' }
  if (parsed.username !== '' || parsed.password !== '')
    return { ok: false, reason: 'jira-site-invalid' }
  return { ok: true, origin: parsed.origin }
}

/** The Jira REST v3 ADF document for a plain-text description. */
function jiraAdf(text: string): string {
  return JSON.stringify({
    type: 'doc',
    version: 1,
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  })
}

/**
 * The search request plan per tracker ("Search and attach issues."),
 * with the authorization value BY REFERENCE — the M86 keychain resolves
 * the reference at fetch time; token bytes never enter a plan.
 */
export function planIssueSearch(input: {
  tracker: IssueTrackerId
  /** The M86 keychain reference — `keychain:<tracker>` — never the token. */
  tokenRef: string
  query: string
  limit?: number
  /** Jira only: the user's site origin (https, hostname only). */
  baseUrl?: string
}): TrackerRequestPlan {
  if (input.tokenRef.trim() === '') return { ok: false, reason: 'auth-required' }
  const query = input.query.trim()
  if (query === '') return { ok: false, reason: 'empty-query' }
  const limit = Math.max(1, Math.min(SEARCH_LIMIT_MAX, input.limit ?? SEARCH_LIMIT_DEFAULT))
  const provider = ISSUE_TRACKERS[input.tracker]
  const authorization = (provider.authScheme === 'bearer' ? 'bearer ' : 'basic ') + input.tokenRef
  if (input.tracker === 'linear') {
    const body = JSON.stringify({
      query:
        'query SearchIssues($term: String!, $first: Int!) { searchIssues(term: $term, first: $first) { nodes { id identifier title url state { name } } } }',
      variables: { term: query, first: limit },
    })
    return {
      ok: true,
      tracker: input.tracker,
      url: provider.apiBase + '/graphql',
      method: 'POST',
      headers: { authorization, 'content-type': 'application/json' },
      authorization,
      body,
    }
  }
  if (input.tracker === 'jira') {
    if (input.baseUrl === undefined) return { ok: false, reason: 'jira-site-required' }
    const site = parseJiraSite(input.baseUrl)
    if (!site.ok) return site
    const body = JSON.stringify({
      jql: 'text ~ "' + query.replace(/["\\]/g, ' ') + '" ORDER BY updated DESC',
      maxResults: limit,
    })
    return {
      ok: true,
      tracker: input.tracker,
      url: site.origin + '/rest/api/3/search/jql',
      method: 'POST',
      headers: { authorization, 'content-type': 'application/json' },
      authorization,
      body,
    }
  }
  const body = JSON.stringify({
    query,
    filter: { property: 'object', value: 'page' },
    page_size: limit,
  })
  return {
    ok: true,
    tracker: input.tracker,
    url: provider.apiBase + '/v1/search',
    method: 'POST',
    headers: { authorization, 'content-type': 'application/json', ...provider.extraHeaders },
    authorization,
    body,
  }
}

/**
 * The create request plan per tracker ("create issues from tasks." —
 * the task text rides the M85 selection; the plugin composes it).
 */
export function planIssueCreate(input: {
  tracker: IssueTrackerId
  /** The M86 keychain reference — never the token. */
  tokenRef: string
  title: string
  description?: string
  /** Jira only: the site origin. */
  baseUrl?: string
  /** Jira: the project key; Linear: the team id; Notion: the database id. */
  projectId?: string
  /** Notion only: the title property name of the target database. */
  titleProperty?: string
}): TrackerRequestPlan {
  if (input.tokenRef.trim() === '') return { ok: false, reason: 'auth-required' }
  const title = input.title.trim()
  if (title === '') return { ok: false, reason: 'empty-title' }
  const provider = ISSUE_TRACKERS[input.tracker]
  const authorization = (provider.authScheme === 'bearer' ? 'bearer ' : 'basic ') + input.tokenRef
  if (input.tracker === 'linear') {
    const variables: Record<string, unknown> = {
      title,
      ...(input.description !== undefined ? { description: input.description } : {}),
    }
    if (input.projectId !== undefined) variables['teamId'] = input.projectId
    const body = JSON.stringify({
      query:
        'mutation IssueCreate($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { id identifier url } } }',
      variables: { input: variables },
    })
    return {
      ok: true,
      tracker: input.tracker,
      url: provider.apiBase + '/graphql',
      method: 'POST',
      headers: { authorization, 'content-type': 'application/json' },
      authorization,
      body,
    }
  }
  if (input.tracker === 'jira') {
    if (input.baseUrl === undefined) return { ok: false, reason: 'jira-site-required' }
    const site = parseJiraSite(input.baseUrl)
    if (!site.ok) return site
    if (input.projectId === undefined || input.projectId.trim() === '') {
      return { ok: false, reason: 'jira-project-required' }
    }
    const body = JSON.stringify({
      fields: {
        project: { key: input.projectId },
        summary: title,
        issuetype: { name: 'Task' },
        ...(input.description !== undefined
          ? { description: JSON.parse(jiraAdf(input.description)) }
          : {}),
      },
    })
    return {
      ok: true,
      tracker: input.tracker,
      url: site.origin + '/rest/api/3/issue',
      method: 'POST',
      headers: { authorization, 'content-type': 'application/json' },
      authorization,
      body,
    }
  }
  if (input.projectId === undefined || input.projectId.trim() === '') {
    return { ok: false, reason: 'notion-database-required' }
  }
  const titleProperty = input.titleProperty ?? 'Name'
  const body = JSON.stringify({
    parent: { database_id: input.projectId },
    properties: { [titleProperty]: { title: [{ text: { content: title } }] } },
  })
  return {
    ok: true,
    tracker: input.tracker,
    url: provider.apiBase + '/v1/pages',
    method: 'POST',
    headers: { authorization, 'content-type': 'application/json', ...provider.extraHeaders },
    authorization,
    body,
  }
}

// ---------------------------------------------------------------------------
// The response parsers
// ---------------------------------------------------------------------------

export interface TrackerIssueItem {
  id: string
  /** The human key when the tracker has one (WID-12). */
  key?: string
  title: string
  /** The tracker URL when the response carries one (the attach target). */
  url?: string
  state?: string
}

type Parsed<T> = { ok: true; value: T } | { ok: false; reason: string }

function parseJson(body: string): Parsed<Record<string, unknown>> {
  try {
    const value: unknown = JSON.parse(body)
    if (value === null || typeof value !== 'object') return { ok: false, reason: 'invalid-json' }
    return { ok: true, value: value as Record<string, unknown> }
  } catch {
    return { ok: false, reason: 'invalid-json' }
  }
}

/** The search-response parser per tracker → the attach items. */
export function parseIssueSearch(input: {
  tracker: IssueTrackerId
  body: string
  limit?: number
  /** Jira only: the site origin (for the /browse/{key} URLs). */
  baseUrl?: string
}): { ok: true; items: TrackerIssueItem[] } | { ok: false; reason: string } {
  const parsed = parseJson(input.body)
  if (!parsed.ok) return parsed
  const limit = Math.max(1, Math.min(SEARCH_LIMIT_MAX, input.limit ?? SEARCH_LIMIT_DEFAULT))
  if (input.tracker === 'linear') {
    const nodes = (
      (parsed.value['data'] as Record<string, unknown> | undefined)?.['searchIssues'] as
        | Record<string, unknown>
        | undefined
    )?.['nodes']
    if (!Array.isArray(nodes)) return { ok: false, reason: 'unexpected-shape' }
    const items: TrackerIssueItem[] = []
    for (const node of nodes.slice(0, limit)) {
      const n = node as Record<string, unknown>
      if (typeof n['id'] !== 'string' || typeof n['title'] !== 'string') continue
      items.push({
        id: n['id'],
        ...(typeof n['identifier'] === 'string' ? { key: n['identifier'] } : {}),
        title: n['title'],
        ...(typeof n['url'] === 'string' ? { url: n['url'] } : {}),
        ...(typeof (n['state'] as Record<string, unknown> | undefined)?.['name'] === 'string'
          ? { state: (n['state'] as Record<string, unknown>)['name'] as string }
          : {}),
      })
    }
    return { ok: true, items }
  }
  if (input.tracker === 'jira') {
    const issues = parsed.value['issues']
    if (!Array.isArray(issues)) return { ok: false, reason: 'unexpected-shape' }
    const site = input.baseUrl !== undefined ? parseJiraSite(input.baseUrl) : null
    const items: TrackerIssueItem[] = []
    for (const issue of issues.slice(0, limit)) {
      const i = issue as Record<string, unknown>
      const fields = i['fields'] as Record<string, unknown> | undefined
      if (typeof i['id'] !== 'string' || typeof fields?.['summary'] !== 'string') continue
      const key = typeof i['key'] === 'string' ? i['key'] : undefined
      items.push({
        id: i['id'],
        ...(key !== undefined ? { key } : {}),
        title: fields['summary'] as string,
        ...(key !== undefined && site !== null && site.ok
          ? { url: site.origin + '/browse/' + key }
          : {}),
        ...(typeof (fields['status'] as Record<string, unknown> | undefined)?.['name'] === 'string'
          ? { state: (fields['status'] as Record<string, unknown>)['name'] as string }
          : {}),
      })
    }
    return { ok: true, items }
  }
  const results = parsed.value['results']
  if (!Array.isArray(results)) return { ok: false, reason: 'unexpected-shape' }
  const items: TrackerIssueItem[] = []
  for (const result of results.slice(0, limit)) {
    const r = result as Record<string, unknown>
    if (typeof r['id'] !== 'string') continue
    const properties = (r['properties'] ?? {}) as Record<string, Record<string, unknown>>
    let title = ''
    for (const property of Object.values(properties)) {
      if (property['type'] === 'title' && Array.isArray(property['title'])) {
        title = property['title']
          .map((part) => String((part as Record<string, unknown>)['plain_text'] ?? ''))
          .join('')
        break
      }
    }
    items.push({
      id: r['id'],
      title,
      ...(typeof r['url'] === 'string' ? { url: r['url'] } : {}),
    })
  }
  return { ok: true, items }
}

/** The create-response parser per tracker → the created issue. */
export function parseIssueCreateResponse(input: {
  tracker: IssueTrackerId
  body: string
}): { ok: true; item: TrackerIssueItem } | { ok: false; reason: string } {
  const parsed = parseJson(input.body)
  if (!parsed.ok) return parsed
  if (input.tracker === 'linear') {
    const outcome =
      ((parsed.value['data'] as Record<string, unknown> | undefined)?.['issueCreate'] as
        | Record<string, unknown>
        | undefined) ?? {}
    const issue = outcome['issue'] as Record<string, unknown> | undefined
    if (outcome['success'] !== true || issue === undefined || typeof issue['id'] !== 'string') {
      return { ok: false, reason: 'unexpected-shape' }
    }
    return {
      ok: true,
      item: {
        id: issue['id'],
        ...(typeof issue['identifier'] === 'string' ? { key: issue['identifier'] } : {}),
        title: typeof issue['title'] === 'string' ? issue['title'] : '',
        ...(typeof issue['url'] === 'string' ? { url: issue['url'] } : {}),
      },
    }
  }
  if (input.tracker === 'jira') {
    if (typeof parsed.value['id'] !== 'string' || typeof parsed.value['key'] !== 'string') {
      return { ok: false, reason: 'unexpected-shape' }
    }
    return {
      ok: true,
      item: { id: parsed.value['id'] as string, key: parsed.value['key'] as string, title: '' },
    }
  }
  if (typeof parsed.value['id'] !== 'string') return { ok: false, reason: 'unexpected-shape' }
  return {
    ok: true,
    item: {
      id: parsed.value['id'],
      title: '',
      ...(typeof parsed.value['url'] === 'string' ? { url: parsed.value['url'] } : {}),
    },
  }
}

// ---------------------------------------------------------------------------
// The failure taxonomy (scope: "Rate-limit and error handling.")
// ---------------------------------------------------------------------------

export type TrackerFailure =
  | { kind: 'ok' }
  | { kind: 'rate-limited'; retryAfterMs: number }
  | { kind: 'auth-invalid' }
  | { kind: 'transient' }
  | { kind: 'permanent' }

/** The retry delay when the tracker sends no Retry-After header. */
export const TRACKER_RETRY_DEFAULT_MS = 30_000

/**
 * The honest failure taxonomy: 429 → rate-limited (Retry-After wins,
 * the documented default fills in), 401/403 → auth-invalid (the plugin
 * surfaces "sign in first", never a retry), 5xx and network errors →
 * transient (the offline queue is the graceful path), other 4xx →
 * permanent (never retried, never queued), 2xx → ok.
 */
export function classifyTrackerFailure(input: {
  status?: number
  networkError?: boolean
  retryAfterSeconds?: number
  now: number
}): TrackerFailure {
  if (input.networkError === true) return { kind: 'transient' }
  const status = input.status
  if (status === undefined) return { kind: 'transient' }
  if (status >= 200 && status < 300) return { kind: 'ok' }
  if (status === 429) {
    const seconds =
      input.retryAfterSeconds !== undefined && input.retryAfterSeconds > 0
        ? input.retryAfterSeconds
        : TRACKER_RETRY_DEFAULT_MS / 1000
    return { kind: 'rate-limited', retryAfterMs: seconds * 1000 }
  }
  if (status === 401 || status === 403) return { kind: 'auth-invalid' }
  if (status >= 500) return { kind: 'transient' }
  return { kind: 'permanent' }
}

// ---------------------------------------------------------------------------
// The bounded offline queue (acceptance: "Works offline gracefully.")
// ---------------------------------------------------------------------------

/** The offline queue cap (bounded, never unbounded growth — the M85 rule). */
export const TRACKER_QUEUE_CAP = 20

export interface TrackerQueueEntry {
  readonly tracker: IssueTrackerId
  /** The dedupe key — `tracker:slug(title)` — the queue is a set on this. */
  readonly key: string
  readonly title: string
  readonly description?: string
  readonly projectId?: string
  readonly queuedAt: number
}

/** The deterministic queue key (whitespace-collapsed, slug-cased). */
function queueKey(tracker: IssueTrackerId, title: string): string {
  return tracker + ':' + title.trim().toLowerCase().replace(/\s+/g, '-').slice(0, 80)
}

/**
 * One offline-queue decision: the entry when the queue has room, an
 * honest refusal when it is full or the title is empty. Nothing throws,
 * nothing grows unbounded (the M85 ISSUE_QUEUE_CAP discipline).
 */
export function planTrackerQueueEntry(input: {
  tracker: IssueTrackerId
  title: string
  description?: string
  projectId?: string
  /** Entries already waiting in the queue. */
  queuedBefore: number
  now: number
}): { ok: true; entry: TrackerQueueEntry } | { ok: false; reason: 'queue-full' | 'empty-title' } {
  const title = input.title.trim()
  if (title === '') return { ok: false, reason: 'empty-title' }
  if (input.queuedBefore >= TRACKER_QUEUE_CAP) return { ok: false, reason: 'queue-full' }
  return {
    ok: true,
    entry: {
      tracker: input.tracker,
      key: queueKey(input.tracker, title),
      title,
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
      queuedAt: input.now,
    },
  }
}
