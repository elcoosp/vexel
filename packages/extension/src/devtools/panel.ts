/**
 * devtools/panel — the M170 panel UI + the production collectors.
 *
 *   M170 (milestones/M170.md): "DevTools page and panel UI." /
 *   "Collectors for console/network/performance traces with trimming." /
 *   "Redaction of cookies/tokens/headers by default." / "Attach as
 *   structured text with provenance." / "Selection UI."
 *
 * The panel page (devtools-panel.html, shown inside the DevTools window)
 * collects from the inspected tab and composes the report through the
 * PURE `features/devtools-capture.ts` seam — the redaction, the trimming,
 * the selection and the attach gate all live there; this module is the
 * transport + UI only:
 *   - console/performance: a SELF-CONTAINED collector installed via
 *     `chrome.devtools.inspectedWindow.eval` (the harvestClipOutline
 *     discipline — serialized source, no closures) that patches
 *     console.error/warn/info/log, listens for window errors and
 *     long-task entries into bounded rings, drained on every collect;
 *   - network: `chrome.devtools.network.onRequestFinished` (the HAR
 *     entries), with the `getHAR` snapshot fallback and an honest
 *     unavailable state where neither exists (the Chrome/Edge/Firefox
 *     acceptance is feature detection, never an invented API);
 *   - DOM: a bounded `document.documentElement.outerHTML` snapshot behind
 *     an explicit opt-in checkbox (it can carry user content — the user
 *     decides, the cap bounds it).
 *
 * The attach path re-uses the M129 card's composer-insert wire: the panel
 * gates through `planDevtoolsAttach` (gesture + caps + the M18 outbound
 * scan) and hands the report to the background relay
 * (`background/devtools-net.ts`), where the M6 kill switch is enforced on
 * the wire. Nothing is stored — the capture lives in this page's memory
 * until the user attaches, copies or dismisses it.
 */
import { t } from '@lingui/core/macro'
import { rpc } from '@vexel/protocol'
import '../i18n'
import {
  buildDevtoolsReport,
  planDevtoolsAttach,
  planDevtoolsSelection,
  type DevtoolsConsoleEntry,
  type DevtoolsPerfEntry,
  type DevtoolsRequestEntry,
  type DevtoolsSectionMode,
} from '../features/devtools-capture.ts'
import { toAttachMessage, type DevtoolsAttachMessage } from '../background/devtools-net'
import { getSettingsSnapshot } from '../settings/store.ts'
import type { SecretScanMode } from '../settings/schema'

// ---------------------------------------------------------------------------
// The in-page collector bodies (SELF-CONTAINED — serialized into the page)
// ---------------------------------------------------------------------------

interface PageCollectorState {
  console: Array<{ level: string; text: string; at: number }>
  perf: Array<{ name: string; entryType: string; startMs: number; durationMs: number }>
  patched?: boolean
}

/** Hard page-side ring caps — the page never buffers more than the panel keeps. */
const PAGE_MAX_CONSOLE = 200
const PAGE_MAX_TEXT = 2_000
const PAGE_MAX_PERF = 100

/**
 * Install the console + long-task collector rings. Serialized over the
 * extension wire, so it imports nothing and closes over nothing. Idempotent
 * (the `patched` flag) — the panel can install on every open safely.
 */
function vexelInstallPageCollectors(): { installed: boolean } {
  const w = window as unknown as { __vexelDevtools?: PageCollectorState }
  const state: PageCollectorState = (w.__vexelDevtools ??= { console: [], perf: [] })
  const pushConsole = (level: string, text: string): void => {
    try {
      state.console.push({ level, text: String(text).slice(0, PAGE_MAX_TEXT), at: Date.now() })
      if (state.console.length > PAGE_MAX_CONSOLE) {
        state.console.splice(0, state.console.length - PAGE_MAX_CONSOLE)
      }
    } catch {
      // The ring must never break the inspected page.
    }
  }
  const stringify = (args: unknown[]): string => {
    try {
      return args
        .map((a) => {
          try {
            return typeof a === 'string' ? a : JSON.stringify(a)
          } catch {
            return String(a)
          }
        })
        .join(' ')
    } catch {
      return ''
    }
  }
  if (!state.patched) {
    state.patched = true
    const levels = ['error', 'warn', 'info', 'log'] as const
    for (const level of levels) {
      const original = console[level]?.bind(console)
      console[level] = (...args: unknown[]) => {
        pushConsole(level === 'warn' ? 'warning' : level, stringify(args))
        if (original) original(...args)
      }
    }
    window.addEventListener('error', (ev) => {
      pushConsole('error', 'Uncaught ' + String(ev.message ?? 'error'))
    })
    window.addEventListener('unhandledrejection', (ev) => {
      pushConsole(
        'error',
        'Unhandled rejection ' + stringify([(ev as PromiseRejectionEvent).reason])
      )
    })
    try {
      const observer = new PerformanceObserver((list) => {
        try {
          for (const entry of list.getEntries()) {
            state.perf.push({
              name: entry.name || 'long-task',
              entryType: 'longtask',
              startMs: entry.startTime,
              durationMs: entry.duration,
            })
          }
          if (state.perf.length > PAGE_MAX_PERF) {
            state.perf.splice(0, state.perf.length - PAGE_MAX_PERF)
          }
        } catch {
          // A broken observer callback must not break the page.
        }
      })
      observer.observe({ type: 'longtask', buffered: true })
    } catch {
      // longtask entries are unsupported in this engine — the panel still
      // collects the resource-timing snapshot on every drain.
    }
  }
  return { installed: true }
}

/**
 * Drain the rings (read + clear) and snapshot the resource timings.
 * Serialized the same way; the rings stay bounded.
 */
function vexelDrainPageCollectors(): {
  console: Array<{ level: string; text: string; at: number }>
  perf: Array<{ name: string; entryType: string; startMs: number; durationMs: number }>
} {
  const w = window as unknown as { __vexelDevtools?: PageCollectorState }
  const state = w.__vexelDevtools
  const console = state ? state.console.splice(0) : []
  const perf = state ? state.perf.splice(0) : []
  try {
    const resources = performance.getEntriesByType('resource') as unknown as Array<{
      name: string
      startTime: number
      duration: number
    }>
    for (const entry of resources.slice(-PAGE_MAX_PERF)) {
      perf.push({
        name: entry.name,
        entryType: 'resource',
        startMs: entry.startTime,
        durationMs: entry.duration,
      })
    }
  } catch {
    // The performance API is unavailable in this realm — the rings carry
    // whatever was observed.
  }
  return { console, perf }
}

function serializedCall(fn: () => unknown): string {
  return '(' + fn.toString() + ')()'
}

// ---------------------------------------------------------------------------
// The typed HAR shapes (no `any` — the lint discipline)
// ---------------------------------------------------------------------------

interface HarHeaderShape {
  name: string
  value?: string
}
interface HarRequestShape {
  url: string
  method: string
  headers: HarHeaderShape[]
  bodySize?: number
}
interface HarResponseShape {
  status: number
  headers: HarHeaderShape[]
  content?: { size?: number }
}
interface HarEntryShape {
  request: HarRequestShape
  response: HarResponseShape
  time?: number
  /** Chrome carries the resource type here. */
  _resourceType?: string
  /** Some engines carry it under the plain name. */
  resourceType?: string
}

function headersToObject(headers: HarHeaderShape[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const header of headers) {
    if (typeof header?.name !== 'string') continue
    out[header.name] =
      header.value === undefined
        ? ''
        : typeof header.value === 'string'
          ? header.value
          : String(header.value)
  }
  return out
}

function harToRequestEntry(entry: HarEntryShape): DevtoolsRequestEntry {
  return {
    url: String(entry.request?.url ?? ''),
    method: String(entry.request?.method ?? 'GET'),
    status: typeof entry.response?.status === 'number' ? entry.response.status : 0,
    resourceType: String(entry._resourceType ?? entry.resourceType ?? 'other'),
    durationMs: typeof entry.time === 'number' ? Math.round(entry.time) : 0,
    responseSizeBytes:
      typeof entry.response?.content?.size === 'number' ? entry.response.content.size : 0,
    requestBodyBytes:
      typeof entry.request?.bodySize === 'number' ? Math.max(0, entry.request.bodySize) : 0,
    requestHeaders: headersToObject(entry.request?.headers ?? []),
    responseHeaders: headersToObject(entry.response?.headers ?? []),
  }
}

// ---------------------------------------------------------------------------
// The collectors (the injected ports; production factories below)
// ---------------------------------------------------------------------------

export interface DevtoolsEvalPort {
  /** chrome.devtools.inspectedWindow.eval over the page world. */
  evaluate(expression: string): Promise<{ result?: unknown; error?: string }>
}

export interface DevtoolsNetworkPort {
  onRequestFinished?: (cb: (entry: HarEntryShape) => void) => void
  getHAR?: () => Promise<{ entries?: HarEntryShape[] } | undefined>
}

export interface DevtoolsCollectors {
  console: () => Promise<DevtoolsConsoleEntry[]>
  requests: () => Promise<DevtoolsRequestEntry[]>
  perf: () => Promise<DevtoolsPerfEntry[]>
  dom: () => Promise<string | null>
}

/** The honest per-collector availability (the report notes what is absent). */
export interface DevtoolsAvailability {
  console: boolean
  network: boolean
  perf: boolean
  dom: boolean
}

export function createConsoleCollector(
  evaluate: DevtoolsEvalPort['evaluate']
): DevtoolsCollectors['console'] {
  return async () => {
    const install = await evaluate(serializedCall(vexelInstallPageCollectors))
    if (install.error) return []
    const drain = await evaluate(serializedCall(vexelDrainPageCollectors))
    if (drain.error || !drain.result) return []
    const raw = drain.result as { console?: Array<{ level: string; text: string; at: number }> }
    return (raw.console ?? []).map((entry) => ({
      level:
        entry.level === 'error' || entry.level === 'warning' || entry.level === 'info'
          ? entry.level
          : 'log',
      text: entry.text,
      at: entry.at,
    }))
  }
}

export function createPerfCollector(
  evaluate: DevtoolsEvalPort['evaluate']
): DevtoolsCollectors['perf'] {
  return async () => {
    const install = await evaluate(serializedCall(vexelInstallPageCollectors))
    if (install.error) return []
    const drain = await evaluate(serializedCall(vexelDrainPageCollectors))
    if (drain.error || !drain.result) return []
    const raw = drain.result as {
      perf?: Array<{ name: string; entryType: string; startMs: number; durationMs: number }>
    }
    return (raw.perf ?? []).map((entry) => ({
      name: entry.name,
      entryType: entry.entryType,
      startMs: entry.startMs,
      durationMs: entry.durationMs,
    }))
  }
}

export function createNetworkCollector(network: DevtoolsNetworkPort): {
  collect: DevtoolsCollectors['requests']
  available: boolean
} {
  if (typeof network.onRequestFinished === 'function') {
    const buffer: DevtoolsRequestEntry[] = []
    network.onRequestFinished((entry) => {
      buffer.push(harToRequestEntry(entry))
      if (buffer.length > 400) buffer.splice(0, buffer.length - 400)
    })
    return { collect: async () => [...buffer], available: true }
  }
  if (typeof network.getHAR === 'function') {
    return {
      collect: async () => {
        try {
          const har = await network.getHAR?.()
          return (har?.entries ?? []).map(harToRequestEntry)
        } catch {
          // A refused HAR snapshot is an honest empty capture, not an error.
          return []
        }
      },
      available: true,
    }
  }
  return { collect: async () => [], available: false }
}

export function createDomCollector(
  evaluate: DevtoolsEvalPort['evaluate']
): DevtoolsCollectors['dom'] {
  return async () => {
    const res = await evaluate('document.documentElement.outerHTML')
    if (res.error) return null
    return typeof res.result === 'string' ? res.result : null
  }
}

// ---------------------------------------------------------------------------
// The panel UI (the extension surface; plain DOM like options.ts)
// ---------------------------------------------------------------------------

export interface DevtoolsPanelDeps {
  /** The inspected tab URL (provenance header; tests pass a fixture). */
  tabUrl: string
  /** The collectors; null → the honest unavailable note. */
  collectors: DevtoolsCollectors | null
  availability?: DevtoolsAvailability
  /** The relay hop (production: the rpc wire to the background relay). */
  relay?: (message: DevtoolsAttachMessage) => Promise<unknown>
  /** The M18 outbound scan mode (`secrets.scanMode`). */
  secretMode?: SecretScanMode
  /** The M6 kill switch (`features.devtools`) — fail closed. */
  enabled?: boolean
  /** The clipboard seam (tests stub it; production uses navigator). */
  clipboard?: { writeText(text: string): void | Promise<void> }
  /** The document to mount into (tests pass the happy-dom document). */
  doc?: Document
  /** Epoch ms override (tests). */
  now?: () => number
}

export interface DevtoolsPanelHandle {
  close: () => void
  /** The last attach verdict (tests). */
  lastPlan: () => ReturnType<typeof planDevtoolsAttach> | null
  /** Collect + compose with the current selection (tests drive it). */
  collect: () => Promise<void>
}

const FALLBACK_CLIPBOARD = {
  writeText: (text: string) => navigator.clipboard?.writeText(text),
}

function makeEl<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

/**
 * The panel body: per-section selects (the Selection UI), Collect, the
 * editable preview, Attach/Copy. Kill-switch off disables the attach path
 * (fail closed); no collectors → the honest unavailable note.
 */
export function mountDevtoolsPanel(deps: DevtoolsPanelDeps): DevtoolsPanelHandle {
  const doc = deps.doc ?? document
  const enabled = deps.enabled ?? true
  const secretMode = deps.secretMode ?? 'warn'
  const now = deps.now ?? (() => Date.now())
  const clipboard = deps.clipboard ?? FALLBACK_CLIPBOARD

  const root = doc.createElement('div')
  root.className = 'vexel-devtools'
  root.setAttribute('data-vexel-ui', 'true')

  const head = makeEl(doc, 'div', 'head')
  const title = makeEl(doc, 'span', 'title', t`Vexel DevTools capture`)
  const tab = makeEl(doc, 'span', 'tab-url', deps.tabUrl || t`Current tab`)
  head.append(title, tab)

  const note = makeEl(doc, 'div', 'note')
  note.setAttribute('role', 'status')

  if (!enabled) {
    note.textContent = t`The DevTools capture is disabled in Vexel settings — re-enable it to attach reports.`
  } else if (!deps.collectors) {
    note.textContent = t`This DevTools does not expose the inspected-window APIs Vexel collects through.`
  } else {
    note.textContent = t`Collect console, network and performance entries from this tab, review, then attach.`
  }

  // The selection rows (the Selection UI).
  const rows = makeEl(doc, 'div', 'rows')
  const makeModeRow = (label: string, options: Array<[string, string]>): HTMLSelectElement => {
    const row = makeEl(doc, 'div', 'row')
    const name = makeEl(doc, 'span', 'row-label', label)
    const select = doc.createElement('select')
    select.setAttribute('aria-label', label)
    for (const [value, text] of options) {
      const option = doc.createElement('option')
      option.value = value
      option.textContent = text
      select.append(option)
    }
    row.append(name, select)
    rows.append(row)
    return select
  }
  const consoleSelect = makeModeRow(t`Console`, [
    ['errors-only', t`Errors and warnings`],
    ['all', t`Everything`],
  ])
  const networkSelect = makeModeRow(t`Network`, [
    ['failed', t`Failed requests`],
    ['all', t`Everything`],
  ])
  const perfSelect = makeModeRow(t`Performance`, [
    ['long', t`Long tasks`],
    ['all', t`Everything`],
  ])
  const domRow = makeEl(doc, 'div', 'row')
  const domLabel = makeEl(doc, 'label', 'row-label')
  const domCheck = doc.createElement('input')
  domCheck.type = 'checkbox'
  domCheck.setAttribute('aria-label', t`Include a bounded DOM snapshot`)
  domLabel.append(domCheck, makeEl(doc, 'span', undefined, t`Include a bounded DOM snapshot`))
  domRow.append(domLabel)
  rows.append(domRow)

  const editor = doc.createElement('textarea')
  editor.className = 'editor'
  editor.setAttribute('aria-label', t`DevTools report — edit before attaching`)
  editor.spellcheck = false
  editor.placeholder = t`Collect to preview the report here.`

  const actions = makeEl(doc, 'div', 'actions')
  const collectBtn = makeEl(doc, 'button', 'primary', t`Collect`)
  collectBtn.type = 'button'
  const attachBtn = makeEl(doc, 'button', 'primary', t`Attach to composer`)
  attachBtn.type = 'button'
  const copyBtn = makeEl(doc, 'button', undefined, t`Copy`)
  copyBtn.type = 'button'
  actions.append(collectBtn, attachBtn, copyBtn)

  root.append(head, note, rows, editor, actions)
  ;(deps.doc ?? document).body.append(root)

  const disabled = !enabled || !deps.collectors
  for (const control of [
    collectBtn,
    attachBtn,
    copyBtn,
    consoleSelect,
    networkSelect,
    perfSelect,
    domCheck,
  ]) {
    ;(control as HTMLButtonElement | HTMLSelectElement | HTMLInputElement).disabled = disabled
  }

  let closed = false
  let lastPlan: ReturnType<typeof planDevtoolsAttach> | null = null
  /** Entries the last collect selected (the attach emptiness verdict). */
  let collectedEntries = 0

  const setStatus = (text: string): void => {
    note.textContent = text
  }

  const collect = async (): Promise<void> => {
    if (!deps.collectors) return
    collectBtn.disabled = true
    try {
      const [consoleEntries, requestEntries, perfEntries, domSnapshot] = await Promise.all([
        deps.collectors.console(),
        deps.collectors.requests(),
        deps.collectors.perf(),
        domCheck.checked ? deps.collectors.dom() : Promise.resolve(null),
      ])
      const selection = planDevtoolsSelection({
        console: consoleEntries,
        requests: requestEntries,
        perf: perfEntries,
        mode: {
          console: consoleSelect.value as DevtoolsSectionMode['console'],
          network: networkSelect.value as DevtoolsSectionMode['network'],
          perf: perfSelect.value as DevtoolsSectionMode['perf'],
        },
      })
      const report = buildDevtoolsReport(
        { ...selection, dom: domSnapshot },
        { tabUrl: deps.tabUrl, capturedAt: now() }
      )
      collectedEntries =
        selection.console.length +
        selection.requests.length +
        selection.perf.length +
        (domSnapshot !== null ? 1 : 0)
      editor.value = report
      setStatus(t`Collected ${String(collectedEntries)} entries — review, then attach.`)
    } catch {
      setStatus(t`Collecting failed — the inspected page refused the collector.`)
    } finally {
      collectBtn.disabled = disabled
    }
  }

  const close = (): void => {
    if (closed) return
    closed = true
    root.remove()
  }

  collectBtn.addEventListener('click', () => {
    void collect()
  })

  attachBtn.addEventListener('click', () => {
    // The kill switch (or the unavailable state) is enforced here too —
    // some engines dispatch click on a disabled control programmatically.
    if (disabled) return
    const plan = planDevtoolsAttach({
      gesture: true,
      hasEntries: collectedEntries > 0,
      markdown: editor.value,
      secretMode,
    })
    lastPlan = plan
    if (!plan.ok) {
      setStatus(
        plan.reason === 'empty-selection' || plan.reason === 'empty'
          ? t`Nothing to attach — collect first.`
          : plan.reason === 'over-cap'
            ? t`The report is over the attach cap — trim the selection.`
            : plan.reason === 'gesture-required'
              ? t`Attach refused — no user gesture.`
              : t`Attach blocked — secrets found and the scan mode blocks them.`
      )
      return
    }
    const message = toAttachMessage(plan.markdown, plan)
    void Promise.resolve(deps.relay?.(message))
      .then(() => {
        setStatus(
          plan.redacted ? t`Report attached with redactions.` : t`Report attached to the composer.`
        )
      })
      .catch(() => {
        setStatus(t`The relay refused the attach — is Vexel enabled on the tab?`)
      })
  })

  copyBtn.addEventListener('click', () => {
    void Promise.resolve(clipboard.writeText(editor.value))
      .then(() => setStatus(t`Report copied.`))
      .catch(() => setStatus(t`Clipboard unavailable — copy from the editor.`))
  })

  return { close, lastPlan: () => lastPlan, collect }
}

// ---------------------------------------------------------------------------
// The production bootstrap (the panel page's entry)
// ---------------------------------------------------------------------------

function devtoolsApi():
  | {
      inspectedWindow?: {
        eval?: (expr: string, cb: (result: unknown, info?: unknown) => void) => void
      }
      network?: DevtoolsNetworkPort
      tabUrl?: unknown
    }
  | undefined {
  return (
    globalThis as unknown as {
      chrome?: { devtools?: { inspectedWindow?: unknown; network?: unknown } }
    }
  ).chrome?.devtools as
    | {
        inspectedWindow?: {
          eval?: (expr: string, cb: (result: unknown, info?: unknown) => void) => void
        }
        network?: DevtoolsNetworkPort
        tabUrl?: unknown
      }
    | undefined
}

/** The inspected-window eval as a promise port (fail closed on errors). */
function wrapEval(
  evalFn: NonNullable<NonNullable<ReturnType<typeof devtoolsApi>>['inspectedWindow']>['eval']
): DevtoolsEvalPort['evaluate'] | null {
  if (typeof evalFn !== 'function') return null
  return (expression: string) =>
    new Promise((resolve) => {
      try {
        evalFn(expression, (result: unknown, info?: unknown) => {
          if (info) {
            resolve({ error: 'eval refused' })
            return
          }
          resolve({ result })
        })
      } catch {
        resolve({ error: 'eval refused' })
      }
    })
}

/**
 * The panel page bootstrap: detect the devtools APIs, wire the collectors
 * and mount. Reads the settings snapshot directly (the panel is an
 * extension page — the options-page discipline).
 */
export function initDevtoolsPanel(): DevtoolsPanelHandle | null {
  const api = devtoolsApi()
  const evaluate = wrapEval(api?.inspectedWindow?.eval)
  const network = api?.network
  const tabUrl = typeof api?.tabUrl === 'string' ? (api.tabUrl as string) : ''

  let collectors: DevtoolsCollectors | null = null
  if (evaluate !== null) {
    const net = createNetworkCollector(network ?? {})
    collectors = {
      console: createConsoleCollector(evaluate),
      requests: net.collect,
      perf: createPerfCollector(evaluate),
      dom: createDomCollector(evaluate),
    }
  }

  return mountDevtoolsPanel({
    tabUrl,
    collectors,
    relay: (message) =>
      rpc('devtools.attach', { markdown: message.markdown, redacted: message.redacted }).then(
        (res) => {
          if (!res.ok) throw new Error(res.error.message)
          return res.value
        }
      ),
    secretMode: getSettingsSnapshot().secrets.scanMode,
    enabled: getSettingsSnapshot().features.devtools === true,
  })
}
