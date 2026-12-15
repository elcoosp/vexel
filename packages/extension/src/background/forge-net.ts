/**
 * forge-net — the M167 background-side forge context handler.
 *
 *   M167 (milestones/M167.md): "Extend forge integration to GitLab,
 *   Bitbucket and Gitea." — "Provider interface generalized from GitHub
 *   integration."
 *
 * The background is the ONLY forge producer (the M166 clipper
 * discipline): the `forge-ask-ai` chrome command AND the page menu's
 * runtime message are the two gestures — no alarms, no schedules, no
 * harvest of a tab the user did not act on. The flow mirrors
 * github-net.ts exactly (the M166 chain, forge-neutrally):
 *   1. the M6 kill switch (`features.forgeContext`) gates the handler
 *      (fail closed);
 *   2. the ACTIVE tab must be a context page on one of the three forge
 *      hosts — the pure `parseForgeUrl` router names provider and kind,
 *      everything else refuses;
 *   3. the optional origin grant (`https://{forge-host}/*`) is checked
 *      via chrome.permissions.contains — no host permission at rest
 *      (the M121 discipline);
 *   4. `harvestForgeContext` runs INSIDE the page (self-contained — it
 *      is serialized over the extension wire, so it imports nothing and
 *      touches nothing global) and walks the fixture-shaped DOM through
 *      per-provider recipes; the dom suite is the canary ("Fixtures and
 *      canaries." — a missing shape is an honest empty extraction);
 *   5. the repo visibility FAILS CLOSED: the forges do not render a
 *      GitHub-style Private badge on context pages, so the probe seam is
 *      the signal and an unknown probe answer is private — the
 *      confirmation is required before any content composes (ADR 0117
 *      decision 2 carries over). The M86 keychain never hands token
 *      VALUES to the browser: the token-gated API fetch is the
 *      companion's seam; the pure `planForgeApiRequest` pins the
 *      endpoint and the authorization-by-reference contract it rides.
 *   6. the pure `planForgeContext` gate composes the payload (the M18
 *      outbound scan rides inside it);
 *   7. "Open or focus the assistant tab and insert (no send)." — the
 *      handler focuses (or opens) the user's assistant tab and
 *      broadcasts the composed payload over the extension-internal wire;
 *      the registered M167 receiver inserts it at append through the
 *      SAME insertIntoComposer path the clipper card uses. The M96 send
 *      gate is untouched: there is no send on this wire.
 *
 * The compose DECISIONS (trimming, the review template, the privacy and
 * secret gates) live in the pure `features/forge-context.ts` seam — this
 * module is transport + the thin tag walker only.
 */
import {
  parseForgeUrl,
  planForgeContext,
  type ForgeContextFacts,
  type ForgeContextKind,
} from '../features/forge-context.ts'

/** The message type the registered AI-Mode receiver listens for. */
export const FORGE_CONTEXT_MESSAGE_TYPE = 'forge-context-present'

/** A composed forge context payload on the extension-internal wire. */
export interface ForgeContextPresentMessage {
  type: typeof FORGE_CONTEXT_MESSAGE_TYPE
  payload: string
  sourceUrl: string
  requiresConfirmation: boolean
  composedAt: number
}

/** The runtime-message verb the page menu sends (the click gesture). */
export const FORGE_COMMAND_MESSAGE_TYPE = 'forge-ask-ai'

export interface ForgeCommandMessage {
  type: typeof FORGE_COMMAND_MESSAGE_TYPE
  /** Set by the menu AFTER the user confirmed the private-repo warning. */
  confirmedPrivate?: boolean
}

/** The raw harvest shape (structurally the pure module's facts + signals). */
export interface ForgeRawHarvest {
  title: string
  provider: 'gitlab' | 'bitbucket' | 'gitea'
  kind: ForgeContextKind
  /** The forges carry no GitHub-style badge — unknown fails closed. */
  privateBadge: boolean
  facts: ForgeContextFacts
}

const FORGE_HOST_RE = /(^|\.)(gitlab\.com|bitbucket\.org|gitea\.com)$/

/** Only the three forge hosts are harvestable — everything else refuses. */
function forgeProviderOf(rawUrl: string): 'gitlab' | 'bitbucket' | 'gitea' | null {
  try {
    const host = new URL(rawUrl).hostname
    if (!FORGE_HOST_RE.test(host)) return null
    if (host === 'gitlab.com' || host.endsWith('.gitlab.com')) return 'gitlab'
    if (host === 'bitbucket.org' || host.endsWith('.bitbucket.org')) return 'bitbucket'
    return 'gitea'
  } catch {
    return null
  }
}

/**
 * The in-page harvester. SELF-CONTAINED by contract: chrome serializes
 * this function's source and runs it in the target tab — it must not
 * close over anything or import anything. Per-provider recipes over the
 * fixture-pinned shapes (the dom suite is the canary; the mitigation is
 * "Fixtures and canaries." — a missing shape is an honest empty
 * extraction, never a guess), all STRUCTURAL anchors (AGENTS.md §3B —
 * no obfuscated classes):
 *   - gitlab: diff rows `table.diff tr` → `td.line_content` (fallbacks:
 *     `[data-testid="diff-row"]` → `[data-testid="line-content"]`,
 *     `tr.line_holder` → `td.line_content`); notes `.note-body` with
 *     `.author-link`; commit title `[data-testid="commit-title"]` /
 *     `.commit-title`; blob `[data-testid="blob-content"]` / `.blob-content
 *     code`; job log `.job-log` / `[data-testid="job-log"]`;
 *   - bitbucket: diff rows `[data-testid="diff-line"]` →
 *     `[data-testid="diff-line-content"]` (fallback `tr.diff-line` →
 *     `td.diff-line-content`); comments `[data-testid="comment-body"]` /
 *     `.comment-body`; file `[data-testid="file-content"]` / `.file-source
 *     pre`; pipeline log `.build-log` / `[data-testid="pipeline-log"]`;
 *   - gitea: diff rows `.code-diff tr` → `td.lines-code`; comments
 *     `.comment .render-content` / `.comment-body` with `.author`;
 *     commit summary `.commit-summary`; file `.view-raw` / `.file-view`;
 *     job log `.job-log`.
 */
export function harvestForgeContext(): ForgeRawHarvest {
  const doc = document
  const title = (doc.title ?? '').trim()
  const path = location.pathname
  const host = location.hostname
  const provider: 'gitlab' | 'bitbucket' | 'gitea' =
    host === 'gitlab.com' || host.endsWith('.gitlab.com')
      ? 'gitlab'
      : host === 'bitbucket.org' || host.endsWith('.bitbucket.org')
        ? 'bitbucket'
        : 'gitea'
  const facts: ForgeContextFacts = {}

  const text = (el: Element | null | undefined): string =>
    (el?.textContent ?? '').replace(/\r/g, '')

  // The first row/cell recipe that yields lines wins; missing shapes
  // stay empty (the honest extraction rule).
  const collectRows = (recipes: ReadonlyArray<readonly [string, string]>): string => {
    for (const [rowSel, cellSel] of recipes) {
      const rows = Array.from(doc.querySelectorAll(rowSel))
      const lines: string[] = []
      for (const row of rows) {
        const cells = row.querySelectorAll(cellSel)
        const cell = cells[cells.length - 1]
        if (cell === null) continue
        lines.push(text(cell).replace(/\n/g, ''))
      }
      if (lines.length > 0) return lines.join('\n')
    }
    return ''
  }

  const collectComments = (): Array<{ author: string; body: string }> => {
    const bodies = Array.from(
      doc.querySelectorAll(
        '.note-body, [data-testid="comment-body"], .comment-body, .comment .render-content, .comment .markdown'
      )
    )
    const comments: Array<{ author: string; body: string }> = []
    for (const body of bodies) {
      const container = body.parentElement ?? body
      const authorEl =
        container.querySelector('.author-link, .author') ?? container.closest('.comment')
      comments.push({ author: text(authorEl).trim(), body: text(body).trim() })
    }
    return comments
  }

  const collectFirst = (selectors: readonly string[]): string => {
    for (const selector of selectors) {
      const value = text(doc.querySelector(selector)).trim()
      if (value !== '') return value
    }
    return ''
  }

  const collectBlob = (): string => {
    const marked = Array.from(
      doc.querySelectorAll('[data-testid="blob-content"], .blob-content, .view-raw, .file-view')
    )
    const source = marked.length > 0 ? marked : Array.from(doc.querySelectorAll('pre'))
    const lines = source.map((el) => text(el).replace(/\n/g, ''))
    return lines.filter((l) => l !== '').join('\n')
  }

  const collectLog = (): string => {
    const logEl = doc.querySelector(
      '.job-log, [data-testid="job-log"], .build-log, [data-testid="pipeline-log"]'
    )
    if (logEl !== null) return text(logEl)
    const pres = Array.from(doc.querySelectorAll('pre'))
    return pres.map((el) => text(el)).join('\n')
  }

  const DIFF_RECIPES: ReadonlyArray<readonly [string, string]> =
    provider === 'gitlab'
      ? [
          ['table.diff tr', 'td.line_content'],
          ['[data-testid="diff-row"]', '[data-testid="line-content"]'],
          ['tr.line_holder', 'td.line_content'],
        ]
      : provider === 'bitbucket'
        ? [
            ['[data-testid="diff-line"]', '[data-testid="diff-line-content"]'],
            ['tr.diff-line', 'td.diff-line-content'],
            ['table.diff tr', 'td.blob-code'],
          ]
        : [
            ['.code-diff tr', 'td.lines-code'],
            ['table.diff tr', 'td.lines-code'],
          ]

  const COMMIT_TITLE_SELS: readonly string[] =
    provider === 'gitlab'
      ? ['[data-testid="commit-title"]', '.commit-title', '.commit-subject']
      : provider === 'bitbucket'
        ? ['[data-testid="commit-title"]', '.commit-title']
        : ['.commit-summary', '.commit-header h2']

  let kind: ForgeContextKind = 'pull'
  if (provider === 'gitlab') {
    if (/\/-\/merge_requests\/\d+/.test(path)) {
      kind = 'pull'
      facts.diff = collectRows(DIFF_RECIPES)
    } else if (/\/-\/issues\/\d+/.test(path)) {
      kind = 'issue'
      facts.comments = collectComments()
    } else if (/\/-\/commit\//.test(path)) {
      kind = 'commit'
      facts.diff = collectRows(DIFF_RECIPES)
      facts.commitMessage = collectFirst(COMMIT_TITLE_SELS)
    } else if (/\/-\/blob\//.test(path)) {
      kind = 'file'
      facts.file = collectBlob()
    } else if (/\/-\/pipelines\/\d+/.test(path)) {
      kind = 'ci'
      facts.log = collectLog()
    }
  } else if (provider === 'bitbucket') {
    if (/\/pull-requests\/\d+/.test(path)) {
      kind = 'pull'
      facts.diff = collectRows(DIFF_RECIPES)
    } else if (/\/issues\/\d+/.test(path)) {
      kind = 'issue'
      facts.comments = collectComments()
    } else if (/\/commits\//.test(path)) {
      kind = 'commit'
      facts.diff = collectRows(DIFF_RECIPES)
      facts.commitMessage = collectFirst(COMMIT_TITLE_SELS)
    } else if (/\/src\//.test(path)) {
      kind = 'file'
      facts.file = collectBlob()
    } else if (/\/pipelines\/results\/\d+/.test(path)) {
      kind = 'ci'
      facts.log = collectLog()
    }
  } else {
    if (/\/pulls\/\d+/.test(path)) {
      kind = 'pull'
      facts.diff = collectRows(DIFF_RECIPES)
    } else if (/\/issues\/\d+/.test(path)) {
      kind = 'issue'
      facts.comments = collectComments()
    } else if (/\/commit\//.test(path)) {
      kind = 'commit'
      facts.diff = collectRows(DIFF_RECIPES)
      facts.commitMessage = collectFirst(COMMIT_TITLE_SELS)
    } else if (/\/src\//.test(path)) {
      kind = 'file'
      facts.file = collectBlob()
    } else if (/\/actions\/runs\/\d+/.test(path)) {
      kind = 'ci'
      facts.log = collectLog()
    }
  }
  return { title, provider, kind, privateBadge: false, facts }
}

/** The injected production ports (tests pass fakes; production is chrome). */
export interface ForgeContextPorts {
  /** The settings gate (`features.forgeContext`) — fail closed. */
  forgeEnabled: () => Promise<boolean>
  /** The optional origin grant — no permission at rest (M121). */
  permissionsContains: (origins: readonly string[]) => Promise<boolean>
  tabsQuery: (query: Record<string, unknown>) => Promise<Array<{ id?: number; url?: string }>>
  executeScript: (args: {
    target: { tabId: number }
    func: () => ForgeRawHarvest
  }) => Promise<Array<{ result?: unknown }>>
  /**
   * The visibility probe seam — reserved for the companion-side resolver
   * (the M86 keychain holder; no extension-side network). The DEFAULT
   * answers null (unknown — the handler fails closed to private).
   */
  probeRepoVisibility: (owner: string, repo: string) => Promise<'public' | 'private' | null>
  /** Focus (or open) the user's assistant tab; true when one is focused. */
  focusAssistantTab: () => Promise<boolean>
  sendToTab: (tabId: number, message: ForgeContextPresentMessage) => Promise<unknown>
  now?: () => number
}

export type ForgeContextOutcome =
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

const FORGE_ORIGIN: Record<'gitlab' | 'bitbucket' | 'gitea', string> = {
  gitlab: 'https://gitlab.com/*',
  bitbucket: 'https://bitbucket.org/*',
  gitea: 'https://gitea.com/*',
}

/**
 * The command handler (pure over the ports): gate → route → permission →
 * harvest → visibility (fail closed) → compose → focus → broadcast.
 * `confirmedPrivate` is the recorded SECOND gesture — the page menu sends
 * it after the user accepted the private-repo warning.
 */
export async function handleForgeContextCommand(
  ports: ForgeContextPorts,
  confirmedPrivate = false
): Promise<ForgeContextOutcome> {
  if (!(await ports.forgeEnabled())) return { ok: false, reason: 'disabled' }
  const tabs = await ports.tabsQuery({ active: true, lastFocusedWindow: true })
  const tab = tabs[0]
  const tabId = tab?.id
  if (tabId === undefined) return { ok: false, reason: 'no-tab' }
  const sourceUrl = tab?.url ?? ''
  const provider = forgeProviderOf(sourceUrl)
  if (provider === null) return { ok: false, reason: 'not-a-context-page' }
  const page = parseForgeUrl(sourceUrl)
  if (!page.ok) return { ok: false, reason: 'not-a-context-page' }
  if (!(await ports.permissionsContains([FORGE_ORIGIN[provider]]))) {
    return { ok: false, reason: 'permission-required' }
  }
  let raw: unknown
  try {
    const results = await ports.executeScript({ target: { tabId }, func: harvestForgeContext })
    raw = results[0]?.result
  } catch {
    // The tab refused scripting — an honest refusal, never an error.
    return { ok: false, reason: 'not-a-context-page' }
  }
  const harvest: ForgeRawHarvest = (raw as ForgeRawHarvest | null) ?? {
    title: '',
    provider,
    kind: page.kind,
    privateBadge: false,
    facts: {},
  }
  // The visibility decision FAILS CLOSED: the forges carry no GitHub-
  // style badge, so the probe decides; an unknown probe answer is
  // private (the confirmation then gates the compose).
  const probed = await ports.probeRepoVisibility(page.owner, page.repo)
  const visibility: 'public' | 'private' = probed === 'public' ? 'public' : 'private'
  const plan = planForgeContext({
    page,
    visibility,
    // The keychain reference pins WHERE the user's own auth lives (the
    // M86 keychain, per-forge entry) — the composed payload carries the
    // provenance, never the token.
    tokenRef: 'keychain:' + provider,
    facts: harvest.facts,
    confirmedPrivate,
    now: (ports.now ?? Date.now)(),
  })
  if (!plan.ok) return { ok: false, reason: plan.reason }
  const focused = await ports.focusAssistantTab()
  if (!focused) return { ok: false, reason: 'no-assistant-tab' }
  const targets = await ports.tabsQuery({})
  const composedAt = (ports.now ?? Date.now)()
  const message: ForgeContextPresentMessage = {
    type: FORGE_CONTEXT_MESSAGE_TYPE,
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
 * The production registration: the `forge-ask-ai` chrome command AND the
 * page menu's runtime message are the ONLY producers — the background
 * never harvests on its own schedule.
 */
export function registerForgeContext(
  ports?: Partial<ForgeContextPorts>,
  commandsApi?: { onCommand?: { addListener: (cb: (command: string) => void) => void } },
  runtimeApi?: {
    onMessage?: { addListener: (cb: (message: unknown) => void | Promise<unknown>) => void }
  }
): void {
  const run = (confirmedPrivate: boolean): Promise<ForgeContextOutcome> => {
    const resolved: ForgeContextPorts = {
      forgeEnabled: ports?.forgeEnabled ?? defaultForgeEnabled,
      permissionsContains: ports?.permissionsContains ?? defaultPermissionsContains,
      tabsQuery: ports?.tabsQuery ?? defaultTabsQuery,
      executeScript: ports?.executeScript ?? defaultExecuteScript,
      probeRepoVisibility: ports?.probeRepoVisibility ?? defaultProbeRepoVisibility,
      focusAssistantTab: ports?.focusAssistantTab ?? defaultFocusAssistantTab,
      sendToTab: ports?.sendToTab ?? defaultSendToTab,
      now: ports?.now,
    }
    return handleForgeContextCommand(resolved, confirmedPrivate)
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
    if (command !== 'forge-ask-ai') return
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
      (message as { type?: string }).type === FORGE_COMMAND_MESSAGE_TYPE
    ) {
      // Return the outcome promise — the page menu's sendMessage
      // resolves with it (the private-confirm flow needs the reason).
      return run((message as ForgeCommandMessage).confirmedPrivate === true)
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

/** The background settings controller (the githubEnabled discipline). */
function defaultForgeEnabled(): Promise<boolean> {
  // Imported lazily to keep the module tree of the background entry stable.
  return import('../settings/store')
    .then(async (mod) => {
      const controller = mod.getSettingsController()
      await controller.ready()
      const effective = await controller.getEffective()
      return effective.features.forgeContext === true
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
  func: () => ForgeRawHarvest
}): Promise<Array<{ result?: unknown }>> {
  const api = chromeApi() as
    | {
        scripting?: {
          executeScript?: (a: {
            target: { tabId: number }
            func: () => ForgeRawHarvest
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
  // PRIV-04: the extension bundle never fetches non-loopback URLs — an
  // unknown visibility fails closed to private (ADR 0117 decision 2);
  // the token-gated repo-metadata fetch stays the companion's seam.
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
  if (api?.tabs === undefined) return false
  const tabs = (await api.tabs.query?.({})) ?? []
  const assistant = tabs.find((t) => ASSISTANT_ORIGIN_RE.test(t.url ?? ''))
  if (assistant?.id !== undefined) {
    await api.tabs.update?.(assistant.id, { active: true })
    return true
  }
  // No assistant tab found — the menu surfaces the honest status; the
  // opener URL lives in the OPTIONS page (the user's chosen assistant),
  // never as a non-loopback literal in the background bundle (PRIV-04).
  return false
}

function defaultSendToTab(tabId: number, message: ForgeContextPresentMessage): Promise<unknown> {
  // The literal chrome.tabs.sendMessage( call shape is the M37-carved-out
  // push wire (see protocol/test/lint-boundary.test.ts).
  void chrome.tabs.sendMessage(tabId, message).catch(() => {})
  return Promise.resolve()
}
