/**
 * plugin-trackers — the M168 issue-tracker provider plugins (Linear,
 * Jira, Notion tasks).
 *
 *   M168 (milestones/M168.md): "Provider plugins using the plugin API
 *   as proof of the SDK." / "Search and attach issues; create issues
 *   from tasks." / "OAuth via companion/keychain."
 *
 * "Built entirely on the public plugin API." — every plugin here uses
 * ONLY the {@link VexelPluginApi} surface (contextProviders, commands,
 * settings, storage, notify, fetch); no chrome.*, no host internals,
 * no direct network — `api.fetch` is the ONLY network path and it is
 * capability-gated (`network.fetch`, never granted by install).
 *
 * "OAuth tokens never exposed to the browser." — the plugins NEVER
 * touch a token: every request plan carries the M86 keychain REFERENCE
 * (`keychain:<tracker>`), built by the pure `@vexel/core` engine
 * (`issue-providers.ts`); the host-side broker resolves the reference
 * at fetch time (the ADR 0117 seam carried over).
 *
 * "Works offline gracefully." — a failed search yields an honest empty
 * page; a failed CREATE classifies through the core taxonomy and parks
 * the task in the bounded, deduped plugin-storage queue (nothing
 * throws, nothing grows unbounded); the next successful create drains
 * the queue first.
 *
 * The per-tracker request shaping, parsing, rate-limit taxonomy and
 * queue math live in `@vexel/core`'s `issue-providers` module — these
 * files are the SDK-shaped shell around it (the plugin bundle entry is
 * `plugin/entry.js`, packaged with its manifest by the M143 kit).
 */
import { definePlugin, type PluginContextItem, type VexelPluginApi } from '@vexel/plugin-api'
import {
  classifyTrackerFailure,
  parseIssueCreateResponse,
  parseIssueSearch,
  planIssueCreate,
  planIssueSearch,
  planTrackerQueueEntry,
  type IssueTrackerId,
} from '@vexel/core'

/** The plugin-storage namespace the bounded offline queue lives under. */
export const TRACKER_QUEUE_PREFIX = 'issue-queue/'

/** The manifest contributions + permissions each plugin declares (M141). */
export function trackerManifestFacts(
  tracker: IssueTrackerId,
  pluginId: string
): {
  id: string
  contributions: {
    commands: { id: string }[]
    contextProviders: { id: string }[]
    settings: { id: string }[]
  }
  permissions: string[]
} {
  const settings =
    tracker === 'jira'
      ? [{ id: 'jira-site' }, { id: 'jira-project' }]
      : tracker === 'notion'
        ? [{ id: 'notion-database' }]
        : []
  return {
    id: pluginId,
    contributions: {
      commands: [{ id: tracker + '-create-issue' }],
      contextProviders: [{ id: tracker + '-issues' }],
      settings,
    },
    permissions: ['composer.read', 'selection.read', 'network.fetch', 'storage.own', 'notify'],
  }
}

/** The settings each tracker declares (jira/notion need their targets). */
function declareSettings(api: VexelPluginApi, tracker: IssueTrackerId): void {
  if (tracker === 'jira') {
    api.settings.declare({
      id: 'jira-site',
      title: 'Jira site origin (https://…)',
      type: 'string',
      default: '',
    })
    api.settings.declare({
      id: 'jira-project',
      title: 'Jira project key',
      type: 'string',
      default: '',
    })
  }
  if (tracker === 'notion') {
    api.settings.declare({
      id: 'notion-database',
      title: 'Notion database id',
      type: 'string',
      default: '',
    })
  }
}

/** The per-tracker create targets from the plugin settings. */
async function createTarget(
  api: VexelPluginApi,
  tracker: IssueTrackerId
): Promise<{ ok: true; baseUrl?: string; projectId?: string } | { ok: false; reason: string }> {
  if (tracker === 'linear') return { ok: true }
  if (tracker === 'jira') {
    const site = await api.settings.get('jira-site')
    const project = await api.settings.get('jira-project')
    if (typeof site !== 'string' || site.trim() === '')
      return { ok: false, reason: 'jira-site-required' }
    if (typeof project !== 'string' || project.trim() === '')
      return { ok: false, reason: 'jira-project-required' }
    return { ok: true, baseUrl: site.trim(), projectId: project.trim() }
  }
  const database = await api.settings.get('notion-database')
  if (typeof database !== 'string' || database.trim() === '') {
    return { ok: false, reason: 'notion-database-required' }
  }
  return { ok: true, projectId: database.trim() }
}

/** The queue drain: replay parked creates newest-last until one fails. */
async function drainQueue(
  api: VexelPluginApi,
  tracker: IssueTrackerId,
  trackerTokenRef: string,
  target: { ok: true; baseUrl?: string; projectId?: string }
): Promise<number> {
  let drained = 0
  const keys = await api.storage.keys()
  const queued = keys
    .filter((key) => key.startsWith(TRACKER_QUEUE_PREFIX))
    .map((key) => key.slice(TRACKER_QUEUE_PREFIX.length))
  for (const key of queued) {
    const raw = await api.storage.get(TRACKER_QUEUE_PREFIX + key)
    if (raw === undefined || raw === null) continue
    const entry = raw as { tracker?: string; title?: string; description?: string }
    if (entry.tracker !== tracker || typeof entry.title !== 'string') continue
    const plan = planIssueCreate({
      tracker,
      tokenRef: trackerTokenRef,
      title: entry.title,
      ...(entry.description !== undefined ? { description: entry.description } : {}),
      ...target,
    })
    if (!plan.ok) continue
    let response: { status: number; body: string }
    try {
      response = await api.fetch(plan.url, {
        method: plan.method,
        headers: plan.headers,
        ...(plan.body !== undefined ? { body: plan.body } : {}),
      })
    } catch {
      continue // still offline — the entry stays parked
    }
    if (response.status >= 200 && response.status < 300) {
      await api.storage.delete(TRACKER_QUEUE_PREFIX + key)
      drained += 1
    } else {
      const failure = classifyTrackerFailure({ status: response.status, now: Date.now() })
      if (failure.kind === 'permanent' || failure.kind === 'auth-invalid') {
        // A refused create never retries — drop it honestly.
        await api.storage.delete(TRACKER_QUEUE_PREFIX + key)
      }
    }
  }
  return drained
}

/** The shared plugin body (the three trackers differ only in ids/config). */
function trackerPlugin(tracker: IssueTrackerId) {
  const tokenRef = 'keychain:' + tracker
  const providerId = tracker + '-issues'
  const commandId = tracker + '-create-issue'
  return definePlugin({
    activate(api) {
      declareSettings(api, tracker)
      // "Search and attach issues." — the composer context provider.
      api.contextProviders.register({
        id: providerId,
        title: ISSUE_TRACKER_TITLE[tracker],
        provide: async function* (query, ctx): AsyncGenerator<PluginContextItem> {
          // Jira's site rides the plugin settings (the per-user origin).
          let baseUrl: string | undefined
          if (tracker === 'jira') {
            const site = await api.settings.get('jira-site')
            if (typeof site === 'string' && site.trim() !== '') baseUrl = site.trim()
          }
          const plan = planIssueSearch({
            tracker,
            tokenRef,
            query: query.query,
            limit: query.limit,
            ...(baseUrl !== undefined ? { baseUrl } : {}),
          })
          if (!plan.ok) return
          let response: { status: number; body: string }
          try {
            response = await api.fetch(plan.url, {
              method: plan.method,
              headers: plan.headers,
              ...(plan.body !== undefined ? { body: plan.body } : {}),
            })
          } catch {
            // "Works offline gracefully." — an honest empty page, never
            // a throw, never a fabricated item.
            return
          }
          if (response.status !== 200) return
          const parsed = parseIssueSearch({ tracker, body: response.body, limit: query.limit })
          if (!parsed.ok) return
          for (const item of parsed.items) {
            if (ctx.signal.aborted) return
            yield {
              id: item.id,
              title: item.key !== undefined ? item.key + ' ' + item.title : item.title,
              detail:
                ISSUE_TRACKER_TITLE[tracker] + (item.state !== undefined ? ' · ' + item.state : ''),
              insertText: item.url !== undefined && item.url !== '' ? item.url : item.title,
              data: item,
            }
          }
        },
      })
      // "Create issues from tasks." — the M85 selection is the task text.
      api.commands.register({
        id: commandId,
        title: CREATE_TITLE[tracker],
        handler: async () => {
          const selection = await api.selection.read()
          const title = selection.trim().split('\n')[0] ?? ''
          if (title === '') return { summary: 'Nothing selected — select the task text first.' }
          const target = await createTarget(api, tracker)
          if (!target.ok) return { summary: 'Set the tracker target in the plugin settings first.' }
          const plan = planIssueCreate({
            tracker,
            tokenRef,
            title,
            ...(selection.trim().includes('\n') ? { description: selection.trim() } : {}),
            ...target,
          })
          if (!plan.ok) return { summary: 'Could not plan the create: ' + plan.reason }
          let response: { status: number; body: string }
          try {
            response = await api.fetch(plan.url, {
              method: plan.method,
              headers: plan.headers,
              ...(plan.body !== undefined ? { body: plan.body } : {}),
            })
          } catch {
            // Offline — park the task in the bounded queue.
            const keys = await api.storage.keys()
            const queued = planTrackerQueueEntry({
              tracker,
              title,
              ...(selection.trim().includes('\n') ? { description: selection.trim() } : {}),
              ...(target.projectId !== undefined ? { projectId: target.projectId } : {}),
              queuedBefore: keys.filter((key) => key.startsWith(TRACKER_QUEUE_PREFIX)).length,
              now: Date.now(),
            })
            if (!queued.ok) return { summary: 'Offline and the queue is full — try again online.' }
            await api.storage.set(TRACKER_QUEUE_PREFIX + queued.entry.key, queued.entry)
            await api.notify(
              'Offline — the task is queued and will be created when you are back online.'
            )
            return { summary: 'Queued offline (' + queued.entry.key + ').' }
          }
          const failure = classifyTrackerFailure({ status: response.status, now: Date.now() })
          if (failure.kind === 'rate-limited') {
            return {
              summary:
                'Rate limited — try again in ' +
                String(Math.round(failure.retryAfterMs / 1000)) +
                's.',
            }
          }
          if (failure.kind === 'auth-invalid') {
            return { summary: 'Sign in to ' + tracker + ' in the Vexel keychain first.' }
          }
          if (failure.kind === 'transient') {
            return { summary: tracker + ' is unreachable right now — try again shortly.' }
          }
          const created = parseIssueCreateResponse({ tracker, body: response.body })
          if (!created.ok) return { summary: 'Unexpected response from ' + tracker + '.' }
          const drained = await drainQueue(api, tracker, tokenRef, target)
          const label = created.item.key !== undefined ? created.item.key : tracker
          await api.notify(
            'Created ' +
              label +
              (created.item.url !== undefined && created.item.url !== ''
                ? ' — ' + created.item.url
                : '') +
              (drained > 0 ? ' (drained ' + String(drained) + ' queued)' : '')
          )
          return { summary: 'Created ' + label + '.' }
        },
      })
    },
  })
}

const ISSUE_TRACKER_TITLE: Record<IssueTrackerId, string> = {
  linear: 'Linear issues',
  jira: 'Jira issues',
  notion: 'Notion tasks',
}

const CREATE_TITLE: Record<IssueTrackerId, string> = {
  linear: 'Create a Linear issue from the selection',
  jira: 'Create a Jira issue from the selection',
  notion: 'Create a Notion task from the selection',
}

export const LINEAR_PLUGIN_ID = 'vexel-tracker-linear'
export const JIRA_PLUGIN_ID = 'vexel-tracker-jira'
export const NOTION_PLUGIN_ID = 'vexel-tracker-notion'

/** The Linear provider plugin (search + create-issue, no config needed). */
export const linearTrackerPlugin = trackerPlugin('linear')

/** The Jira provider plugin (site + project ride the plugin settings). */
export const jiraTrackerPlugin = trackerPlugin('jira')

/** The Notion tasks plugin (database id rides the plugin settings). */
export const notionTrackerPlugin = trackerPlugin('notion')
