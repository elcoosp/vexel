/**
 * M168 example — the issue-tracker provider plugins without a host.
 *
 * Walks the milestone the plan scopes ("Offer plugin-based context
 * providers and task sinks for Linear, Jira and Notion." with the
 * acceptance bar "Built entirely on the public plugin API." / "OAuth
 * tokens never exposed to the browser." / "Works offline
 * gracefully."):
 *
 *   1. the pure request planners over the three trackers' real API
 *      shapes — the authorization value is ALWAYS the M86 keychain
 *      reference, never bytes;
 *   2. the response parsers turning results into attach items;
 *   3. the failure taxonomy (429 Retry-After, auth-invalid, transient,
 *      permanent);
 *   4. the bounded, deduped offline queue ("Works offline
 *      gracefully.");
 *   5. the plugin half — the manifest facts and the contributions the
 *      three plugins declare over the public API (the contract suite
 *      drives them through the real broker in
 *      packages/plugin-trackers/test).
 *
 * Run: node examples/issue-trackers.mts
 */
import {
  classifyTrackerFailure,
  parseIssueSearch,
  planIssueCreate,
  planIssueSearch,
  planTrackerQueueEntry,
  TRACKER_QUEUE_CAP,
} from '../packages/core/src/issue-providers.ts'
import {
  LINEAR_PLUGIN_ID,
  JIRA_PLUGIN_ID,
  NOTION_PLUGIN_ID,
  trackerManifestFacts,
} from '../packages/plugin-trackers/src/index.ts'

// 1. The request planners (authorization BY REFERENCE).
console.log('1. the request planners (authorization BY REFERENCE)')
const linear = planIssueSearch({
  tracker: 'linear',
  tokenRef: 'keychain:linear',
  query: 'crash on save',
})
if (!linear.ok) throw new Error('fixture must plan')
console.log('   linear ' + linear.authorization + ' → ' + linear.url)
const jira = planIssueSearch({
  tracker: 'jira',
  tokenRef: 'keychain:jira',
  query: 'crash on save',
  baseUrl: 'https://acme.atlassian.net',
})
if (!jira.ok) throw new Error('fixture must plan')
console.log('   jira   ' + jira.authorization + ' → ' + jira.url)
const refused = planIssueSearch({ tracker: 'notion', tokenRef: '  ', query: 'x' })
console.log('   empty reference refuses: ' + (!refused.ok ? refused.reason : 'PLANNED?!'))

// 2. The response parsers.
console.log('\n2. the response parsers')
const parsed = parseIssueSearch({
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
if (!parsed.ok) throw new Error('fixture must parse')
console.log('   attach item: ' + JSON.stringify(parsed.items[0]))

// 3. The failure taxonomy.
console.log('\n3. the failure taxonomy')
for (const probe of [
  { status: 429, retryAfterSeconds: 45 },
  { status: 401 },
  { status: 503 },
  { status: 422 },
  { networkError: true },
]) {
  const failure = classifyTrackerFailure({ ...probe, now: 1 })
  console.log('   ' + JSON.stringify(probe).padEnd(38) + '→ ' + JSON.stringify(failure))
}

// 4. The bounded offline queue.
console.log('\n4. the offline queue (cap ' + String(TRACKER_QUEUE_CAP) + ')')
const entry = planTrackerQueueEntry({
  tracker: 'linear',
  title: 'Crash on save',
  queuedBefore: 0,
  now: 1_700_000_000_000,
})
if (!entry.ok) throw new Error('fixture must queue')
console.log('   parked: ' + entry.entry.key)
const full = planTrackerQueueEntry({
  tracker: 'jira',
  title: 'another task',
  queuedBefore: TRACKER_QUEUE_CAP,
  now: 1,
})
console.log('   full queue refuses: ' + (!full.ok ? full.reason : 'QUEUED?!'))
const jiraCreate = planIssueCreate({
  tracker: 'jira',
  tokenRef: 'keychain:jira',
  title: 'Crash on save',
  description: 'Steps…',
  baseUrl: 'https://acme.atlassian.net',
  projectId: 'WID',
})
if (!jiraCreate.ok) throw new Error('fixture must plan')
console.log('   jira create → ' + jiraCreate.url)

// 5. The plugin half (the manifest facts over the public API).
console.log('\n5. the plugin half (manifest facts)')
for (const [pluginId, tracker] of [
  [LINEAR_PLUGIN_ID, 'linear'],
  [JIRA_PLUGIN_ID, 'jira'],
  [NOTION_PLUGIN_ID, 'notion'],
] as const) {
  const facts = trackerManifestFacts(tracker, pluginId)
  console.log(
    '   ' +
      pluginId.padEnd(22) +
      'permissions: ' +
      facts.permissions.length +
      ', settings: ' +
      facts.contributions.settings.length
  )
}
console.log(
  '   the contract suite drives the plugins through the REAL broker (packages/plugin-trackers/test).'
)
