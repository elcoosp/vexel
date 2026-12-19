/**
 * github-net — the M166 background-side GitHub context handler.
 *
 *   M166 (milestones/M166.md): "On GitHub pages, add Ask AI about this
 *   actions (PR diff, issue, commit, failing Actions log) that attach
 *   clean context to the composer of the user's chosen assistant."
 *
 * The background is the ONLY GitHub producer (the clipper discipline):
 * the `github-ask-ai` chrome command AND the page menu's runtime message
 * are the two gestures — no alarms, no schedules, no harvest of a tab the
 * user did not act on. The flow:
 *   1. the M6 kill switch (`features.githubContext`) gates the handler
 *      (fail closed);
 *   2. the ACTIVE tab must be a github.com context page — the pure
 *      `parseGithubUrl` router names the kind, everything else refuses;
 *   3. the optional origin grant (`https://github.com/*`) is checked via
 *      chrome.permissions.contains — the extension holds NO host
 *      permission at rest (the M121 discipline; the manifest's
 *      optional_host_permissions is the grant surface);
 *   4. `harvestGithubContext` runs INSIDE the page (self-contained — it
 *      is serialized over the extension wire, so it imports nothing and
 *      touches nothing global) and walks the fixture-shaped DOM: the
 *      diff table rows, the comment timeline, the commit message, the
 *      blob lines, the Actions log lines and the Private badge;
 *   5. the repo visibility FAILS CLOSED: the page's own Private badge
 *      (the user is looking at their logged-in session) or an
 *      unauthenticated api.github.com probe decides — anything unknown
 *      is treated as private, so the confirmation is required before
 *      any content composes. The M86 keychain never hands token VALUES
 *      to the browser (secret.* answers references only), so the
 *      token-gated API fetch is the companion's seam (ADR 0117); the
 *      pure `planGithubApiRequest` pins the endpoint and the
 *      authorization-by-reference contract it will ride.
 *   6. the pure `planGithubContext` gate composes the payload (the M18
 *      outbound scan rides inside it);
 *   7. "Open or focus the assistant tab and insert (no send)." — the
 *      handler focuses (or opens) the user's assistant tab and
 *      broadcasts the composed payload over the extension-internal wire;
 *      the registered M166 receiver inserts it at append through the
 *      SAME insertIntoComposer path the clipper card uses. The M96 send
 *      gate is untouched: there is no send on this wire.
 *
 * The compose DECISIONS (trimming, the review template, the privacy and
 * secret gates) live in the pure `features/github-context.ts` seam — this
 * module is transport + the thin tag walker only.
 */
import {
  planGithubContext,
  parseGithubUrl,
  type GithubContextFacts,
  type GithubContextKind,
} from '../features/github-context'

/** The message type the registered AI-Mode receiver listens for. */
export const GITHUB_CONTEXT_MESSAGE_TYPE = 'github-context-present'

/** A composed GitHub context payload on the extension-internal wire. */
export interface GithubContextPresentMessage {
  type: typeof GITHUB_CONTEXT_MESSAGE_TYPE
  payload: string
  sourceUrl: string
  requiresConfirmation: boolean
  composedAt: number
}

/** The runtime-message verb the page menu sends (the click gesture). */
export const GITHUB_COMMAND_MESSAGE_TYPE = 'github-ask-ai'

export interface GithubCommandMessage {
  type: typeof GITHUB_COMMAND_MESSAGE_TYPE
  /** Set by the menu AFTER the user confirmed the private-repo warning. */
  confirmedPrivate?: boolean
}

/** The raw harvest shape (structurally the pure module's facts + page signals). */
export interface GithubRawHarvest {
  title: string
  kind: GithubContextKind
  /** The page's own Private badge — absent means UNKNOWN (fail closed). */
  privateBadge: boolean
  facts: GithubContextFacts
}

const GITHUB_HOST_RE = /(^|\.)github\.com$/

/** Only github.com pages are harvestable — everything else refuses. */
function isGithubUrl(rawUrl: string): boolean {
  try {
    return GITHUB_HOST_RE.test(new URL(rawUrl).hostname)
  } catch {
    return false
  }
}

/**
 * The in-page harvester. SELF-CONTAINED by contract: chrome serializes
 * this function's source and runs it in the target tab — it must not
 * close over anything or import anything. It walks the page read-only
 * over the shapes the fixture corpus pins (the dom suite is the canary;
 * the mitigation is "prefer API and canary" — a missing shape is an
 * honest empty extraction, never a guess):
 *   - diff (pull/commit): every `table.diff-table` row's `.blob-code`
 *     cell text, in document order (the +/- markers ride the text);
 *   - comments (issue): `.comment-body` blocks with their `.author`;
 *   - commit message: `[data-testid="commit-title"]` text;
 *   - file: `[data-testid="blob-code"]` / `.blob-code` lines joined;
 *   - Actions log: `[data-testid="log-line"]` texts joined, falling back
 *     to the step `<pre>` blocks;
 *   - the Private badge: the repo header's Private label element.
 */
export function harvestGithubContext(): GithubRawHarvest {
  const doc = document
  const title = (doc.title ?? '').trim()
  const path = location.pathname
  const facts: GithubContextFacts = {}

  const text = (el: Element | null | undefined): string =>
    (el?.textContent ?? '').replace(/\r/g, '')

  // The private badge: GitHub renders the Private label in the repo
  // header (title/aria-label/text). ABSENT IS NOT PUBLIC — the handler
  // treats an unread badge as private (fail closed).
  // Locale-neutral matching only (the no-text-label rule): the
  // structural test id first, then the title ATTRIBUTE the fixture pins.
  const badge =
    doc.querySelector('[data-testid="private-indicator"]') ??
    doc.querySelector('[title="Label: Private"]')
  const privateBadge =
    badge !== null &&
    (badge.textContent ?? badge.getAttribute('title') ?? badge.getAttribute('aria-label') ?? '')
      .toLowerCase()
      .includes('private')

  const collectDiff = (): string => {
    const rows = Array.from(doc.querySelectorAll('table.diff-table tr'))
    const lines: string[] = []
    for (const row of rows) {
      const cells = row.querySelectorAll('td.blob-code')
      const cell = cells[cells.length - 1]
      if (cell === undefined || cell === null) continue
      lines.push(text(cell).replace(/\n/g, ''))
    }
    return lines.join('\n')
  }

  const collectComments = (): Array<{ author: string; body: string }> => {
    const bodies = Array.from(doc.querySelectorAll('.comment-body'))
    const comments: Array<{ author: string; body: string }> = []
    for (const body of bodies) {
      const container = body.parentElement ?? body
      const authorEl =
        container.querySelector('.author') ?? container.closest('div')?.querySelector('.author')
      comments.push({ author: text(authorEl).trim(), body: text(body).trim() })
    }
    return comments
  }

  const collectBlob = (): string => {
    const marked = Array.from(doc.querySelectorAll('[data-testid="blob-code"]'))
    const source = marked.length > 0 ? marked : Array.from(doc.querySelectorAll('.blob-code'))
    const lines = source.map((el) => text(el).replace(/\n/g, ''))
    return lines.join('\n')
  }

  const collectLog = (): string => {
    const logLines = Array.from(doc.querySelectorAll('[data-testid="log-line"]'))
    if (logLines.length > 0) {
      return logLines.map((el) => text(el).replace(/\n/g, '')).join('\n')
    }
    const pres = Array.from(doc.querySelectorAll('pre'))
    return pres.map((el) => text(el)).join('\n')
  }

  let kind: GithubContextKind = 'pull'
  if (/\/pull\/\d+/.test(path)) {
    kind = 'pull'
    facts.diff = collectDiff()
  } else if (/\/issues\/\d+/.test(path)) {
    kind = 'issue'
    facts.comments = collectComments()
  } else if (/\/commit\//.test(path)) {
    kind = 'commit'
    facts.diff = collectDiff()
    facts.commitMessage = text(doc.querySelector('[data-testid="commit-title"]')).trim()
  } else if (/\/blob\//.test(path)) {
    kind = 'file'
    facts.file = collectBlob()
  } else if (/\/actions\/runs\//.test(path)) {
    kind = 'actions'
    facts.log = collectLog()
  }
  return { title, kind, privateBadge, facts }
}

/** The injected production ports (tests pass fakes; production is chrome). */
export interface GithubContextPorts {
  /** The settings gate (`features.githubContext`) — fail closed. */
  githubEnabled: () => Promise<boolean>
  /** The optional origin grant — no permission at rest (M121). */
  permissionsContains: (origins: readonly string[]) => Promise<boolean>
  tabsQuery: (query: Record<string, unknown>) => Promise<Array<{ id?: number; url?: string }>>
  executeScript: (args: {
    target: { tabId: number }
    func: () => GithubRawHarvest
  }) => Promise<Array<{ result?: unknown }>>
  /**
   * The visibility probe seam — reserved for the companion-side
   * resolver (the M86 keychain holder; no extension-side network). The
   * DEFAULT answers null (unknown — the handler fails closed to
   * private); the page's own Private badge is the primary signal. The
   * endpoint map lives in the pure planner only.
   */
  probeRepoVisibility: (owner: string, repo: string) => Promise<'public' | 'private' | null>
  /** Focus (or open) the user's assistant tab; true when one is focused. */
  focusAssistantTab: () => Promise<boolean>
  sendToTab: (tabId: number, message: GithubContextPresentMessage) => Promise<unknown>
  now?: () => number
}

export type GithubContextOutcome =
  | { ok: true; focused: boolean; requiresConfirmation: boolean }
  | {
      ok: false
      reason:
        | 'disabled'
        | 'no-tab'
        | 'not-a-context-page'
        | 'permission-required'
        | 'empty-context'
        | 'private-confirm-required'
        | 'payload-over-budget'
        | 'blocked-secrets'
        | 'no-assistant-tab'
        | string
    }

/**
 * The command handler (pure over the ports): gate → route → permission →
 * harvest → visibility (fail closed) → compose → focus → broadcast.
 * `confirmedPrivate` is the recorded SECOND gesture — the page menu sends
 * it after the user accepted the private-repo warning.
 */
export async function handleGithubContextCommand(
  ports: GithubContextPorts,
  confirmedPrivate = false
): Promise<GithubContextOutcome> {
  if (!(await ports.githubEnabled())) return { ok: false, reason: 'disabled' }
  const tabs = await ports.tabsQuery({ active: true, lastFocusedWindow: true })
  const tab = tabs[0]
  const tabId = tab?.id
  if (tabId === undefined) return { ok: false, reason: 'no-tab' }
  const sourceUrl = tab?.url ?? ''
  if (!isGithubUrl(sourceUrl)) return { ok: false, reason: 'not-a-context-page' }
  const page = parseGithubUrl(sourceUrl)
  if (!page.ok) return { ok: false, reason: 'not-a-context-page' }
  if (!(await ports.permissionsContains(['https://github.com/*']))) {
    return { ok: false, reason: 'permission-required' }
  }
  let raw: unknown
  try {
    const results = await ports.executeScript({ target: { tabId }, func: harvestGithubContext })
    raw = results[0]?.result
  } catch {
    // The tab refused scripting — an honest refusal, never an error.
    return { ok: false, reason: 'not-a-context-page' }
  }
  const harvest: GithubRawHarvest = (raw as GithubRawHarvest | null) ?? {
    title: '',
    kind: page.kind,
    privateBadge: true,
    facts: {},
  }
  // The visibility decision FAILS CLOSED: a Private badge is private;
  // no badge defers to the unauthenticated API probe; an unknown probe
  // answer is private (the confirmation then gates the compose).
  const probed = harvest.privateBadge
    ? 'private'
    : await ports.probeRepoVisibility(page.owner, page.repo)
  const visibility: 'public' | 'private' = probed === 'public' ? 'public' : 'private'
  const plan = planGithubContext({
    page,
    visibility,
    // The keychain reference pins WHERE the user's own auth lives (the
    // companion keychain, M86) — the composed payload carries the
    // provenance, never the token.
    tokenRef: 'keychain:github',
    facts: harvest.facts,
    confirmedPrivate,
    now: (ports.now ?? Date.now)(),
  })
  if (!plan.ok) return { ok: false, reason: plan.reason }
  const focused = await ports.focusAssistantTab()
  if (!focused) return { ok: false, reason: 'no-assistant-tab' }
  const targets = await ports.tabsQuery({})
  const composedAt = (ports.now ?? Date.now)()
  const message: GithubContextPresentMessage = {
    type: GITHUB_CONTEXT_MESSAGE_TYPE,
    payload: plan.payload,
    sourceUrl,
    requiresConfirmation: plan.requiresConfirmation,
    composedAt,
  }
  for (const target of targets) {
    if (target.id === undefined) continue
    try {
      await ports.sendToTab(target.id, message)
    } catch {
      // No receiver on that tab — the assistant tab got the payload.
    }
  }
  return { ok: true, focused, requiresConfirmation: plan.requiresConfirmation }
}

/**
 * The production registration: the `github-ask-ai` chrome command AND
 * the page menu's runtime message are the ONLY producers — the
 * background never harvests on its own schedule.
 */
export function registerGithubContext(
  ports?: Partial<GithubContextPorts>,
  commandsApi?: { onCommand?: { addListener: (cb: (command: string) => void) => void } },
  runtimeApi?: {
    onMessage?: { addListener: (cb: (message: unknown) => void | Promise<unknown>) => void }
  }
): void {
  const run = (confirmedPrivate: boolean): Promise<GithubContextOutcome> => {
    const resolved: GithubContextPorts = {
      githubEnabled: ports?.githubEnabled ?? defaultGithubEnabled,
      permissionsContains: ports?.permissionsContains ?? defaultPermissionsContains,
      tabsQuery: ports?.tabsQuery ?? defaultTabsQuery,
      executeScript: ports?.executeScript ?? defaultExecuteScript,
      probeRepoVisibility: ports?.probeRepoVisibility ?? defaultProbeRepoVisibility,
      focusAssistantTab: ports?.focusAssistantTab ?? defaultFocusAssistantTab,
      sendToTab: ports?.sendToTab ?? defaultSendToTab,
      now: ports?.now,
    }
    return handleGithubContextCommand(resolved, confirmedPrivate)
  }
  const commands =
    commandsApi ??
    (
      globalThis as unknown as {
        chrome?: {
          commands?: { onCommand?: { addListener: (cb: (command: string) => void) => void } }
        }
      }
    ).chrome?.commands
  commands?.onCommand?.addListener((command: string) => {
    if (command !== 'github-ask-ai') return
    void run(false)
  })
  const runtime =
    runtimeApi ??
    (
      globalThis as unknown as {
        chrome?: {
          runtime?: {
            onMessage?: { addListener: (cb: (message: unknown) => void | Promise<unknown>) => void }
          }
        }
      }
    ).chrome?.runtime
  runtime?.onMessage?.addListener((message: unknown) => {
    if (
      !!message &&
      typeof message === 'object' &&
      (message as { type?: string }).type === GITHUB_COMMAND_MESSAGE_TYPE
    ) {
      // Return the outcome promise — the page menu's sendMessage
      // resolves with it (the private-confirm flow needs the reason).
      return run((message as GithubCommandMessage).confirmedPrivate === true)
    }
    return undefined
  })
}

// ---------------------------------------------------------------------------
// Production ports (the chrome.* callers — thin, injected for tests)
// ---------------------------------------------------------------------------

function chromeApi(): Record<string, unknown> | undefined {
  return (globalThis as unknown as { chrome?: Record<string, unknown> }).chrome
}

/** The background settings controller (the snippetsEnabled discipline). */
function defaultGithubEnabled(): Promise<boolean> {
  // Imported lazily to keep the module tree of the background entry stable.
  return import('../settings/store')
    .then(async (mod) => {
      const controller = mod.getSettingsController()
      await controller.ready()
      const effective = await controller.getEffective()
      return effective.features.githubContext === true
    })
    .catch(() => false)
}

function defaultPermissionsContains(origins: readonly string[]): Promise<boolean> {
  const api = chromeApi() as
    | {
        permissions?: {
          contains?: (p: { origins: readonly string[] }) => Promise<boolean>
        }
      }
    | undefined
  return api?.permissions?.contains?.({ origins }) ?? Promise.resolve(false)
}

function defaultTabsQuery(
  query: Record<string, unknown>
): Promise<Array<{ id?: number; url?: string }>> {
  const api = chromeApi() as
    | {
        tabs?: {
          query?: (q: Record<string, unknown>) => Promise<Array<{ id?: number; url?: string }>>
        }
      }
    | undefined
  return api?.tabs?.query?.(query) ?? Promise.resolve([])
}

function defaultExecuteScript(args: {
  target: { tabId: number }
  func: () => GithubRawHarvest
}): Promise<Array<{ result?: unknown }>> {
  const api = chromeApi() as
    | {
        scripting?: {
          executeScript?: (a: {
            target: { tabId: number }
            func: () => GithubRawHarvest
          }) => Promise<Array<{ result?: unknown }>>
        }
      }
    | undefined
  return api?.scripting?.executeScript?.(args) ?? Promise.resolve([])
}

function defaultProbeRepoVisibility(
  _owner: string,
  _repo: string
): Promise<'public' | 'private' | null> {
  // PRIV-04: the extension bundle never fetches non-loopback URLs — the
  // page's own Private badge is the visibility signal, an unknown badge
  // fails closed to private, and the token-gated repo-metadata fetch
  // stays the companion's seam (ADR 0117).
  return Promise.resolve(null)
}

/** The assistant-tab origins (the AI chat sites the adapters register). */
const ASSISTANT_ORIGIN_RE =
  /^https:\/\/(www\.)?(google\.com|chatgpt\.com|claude\.ai|perplexity\.ai)/

async function defaultFocusAssistantTab(): Promise<boolean> {
  const api = chromeApi() as
    | {
        tabs?: {
          query?: (q: Record<string, unknown>) => Promise<Array<{ id?: number; url?: string }>>
          update?: (id: number, props: { active: boolean }) => Promise<unknown>
          create?: (props: { url: string }) => Promise<unknown>
        }
      }
    | undefined
  const tabsApi = api?.tabs
  if (tabsApi?.query === undefined) return false
  const tabs = (await tabsApi.query({})) ?? []
  const assistant = tabs.find((t) => ASSISTANT_ORIGIN_RE.test(t.url ?? ''))
  if (assistant?.id !== undefined && tabsApi.update !== undefined) {
    await tabsApi.update(assistant.id, { active: true })
    return true
  }
  // No assistant tab found — the menu surfaces the honest status; the
  // opener URL lives in the OPTIONS page (the user's chosen assistant),
  // never as a non-loopback literal in the background bundle (PRIV-04).
  return false
}

function defaultSendToTab(tabId: number, message: GithubContextPresentMessage): Promise<unknown> {
  // The literal chrome.tabs.sendMessage( call shape is the M37-carved-out
  // push wire (see protocol/test/lint-boundary.test.ts).
  void chrome.tabs.sendMessage(tabId, message).catch(() => {})
  return Promise.resolve()
}
