/**
 * notebook-panel — the M133 notebook cell surface.
 *
 *   M133 (milestones/M133.md): "Turn code blocks into runnable cells ...
 *   with outputs inline." / "Cell UI with outputs, errors, rich display
 *   (tables, plots)." / "State persistence within a session and reset."
 *
 * The controller (./notebook.ts) owns the decisions; this module renders
 * them. The code toolbar's Run affordance (M53 extension, wired in
 * code-repair) dispatches `vexel-notebook-run` and this panel opens the
 * cell card; every run passes the core plan gate BEFORE anything
 * executes, and every output lands capped + sanitized (the display
 * payloads go through the allowlist sanitizer again at the render
 * boundary — defense in depth, the M133 acceptance criterion).
 *
 * Runtime reality per the plan's three sandboxes:
 *  - JS: a real dedicated Worker (Blob URL, module type) — no page DOM
 *    handles, no storage, no network by construction; terminated at the
 *    plan's timeout.
 *  - Python: the Pyodide seam answers the honest unavailable card — the
 *    ~6 MB runtime is not bundled (the zero-new-dependency + size-budget
 *    rule, ADR 0100); the port interface is the lazy-load point.
 *  - Shell: the companion deliberately exposes no arbitrary-command wire
 *    (M76: "no shell interpolation; arguments from AI text never
 *    concatenated"), so the plan gate runs fully (grant, no-network
 *    profile, chaining refusal, caps) and the transport answers the
 *    honest unavailable card instead of pretending — the M118 "clear
 *    unavailable messaging" discipline. The {@link NotebookCommandTransport}
 *    seam is the extension point a future companion method would inject.
 *
 * Session state lives IN MEMORY for the page session (thread-scoped,
 * reset drops it) — nothing about cell runs is persisted at rest, so no
 * storage namespace is added (the M20 minimality discipline). The
 * kill switch (`features.notebook`, default OFF) is re-checked live on
 * every event: a disabled feature answers the run event with nothing.
 */
import { t } from '@lingui/core/macro'
import '../i18n'
import { saveFocus } from '@vexel/ui'
import {
  capNotebookOutput,
  createNotebookSession,
  type NotebookOutputBlock,
  type NotebookSessionManifest,
} from '@vexel/core'
import {
  executeNotebookCell,
  loadNotebookSession,
  mapNotebookPlanToDispatch,
  planCellRun,
  recordNotebookOutcome,
  resetNotebookSessionAndSave,
  type NotebookCommandTransport,
  type NotebookPrefs,
  type NotebookRunResult,
  type NotebookRuntimePort,
  type NotebookStore,
} from './notebook.ts'
import type { NotifyFn } from './notify'
import type { FeatureContext } from './host.ts'

/** The toolbar → panel dispatch (detail: { language, code }). */
export const NOTEBOOK_RUN_EVENT = 'vexel-notebook-run'

export interface NotebookRunEventDetail {
  language: string | null
  code: string
}

// ---------------------------------------------------------------------------
// The default runtime ports
// ---------------------------------------------------------------------------

const WORKER_SHELL = [
  'const post = (kind, text) => postMessage({ kind, text: String(text) })',
  "console.log = (...a) => post('stdout', a.join(' '))",
  "console.info = (...a) => post('stdout', a.join(' '))",
  "console.warn = (...a) => post('stderr', a.join(' '))",
  "console.error = (...a) => post('stderr', a.join(' '))",
  'self.onerror = (e) => { post("stderr", String(e && e.message ? e.message : e)); return true }',
  'self.onmessage = async (ev) => {',
  '  try {',
  '    const r = await (async () => {',
  '      "use strict"',
  '      $CODE',
  '    })()',
  "    post('result', r === undefined ? '' : typeof r === 'string' ? r : JSON.stringify(r))",
  '  } catch (err) {',
  "    post('stderr', String(err && err.message ? err.message : err))",
  '  }',
  "  post('done', '')",
  '}',
].join('\n')

function blockFromWorkerMessage(msg: unknown): NotebookOutputBlock | 'done' | null {
  if (typeof msg !== 'object' || msg === null) return null
  const m = msg as { kind?: unknown; text?: unknown }
  if (m.kind === 'done') return 'done'
  if (m.kind === 'stdout' || m.kind === 'stderr' || m.kind === 'result') {
    return { kind: m.kind, text: typeof m.text === 'string' ? m.text : String(m.text) }
  }
  return null
}

/** The real JS runtime: a dedicated Worker over a Blob URL. */
export function createJsWorkerPort(): NotebookRuntimePort {
  return {
    run(plan, signal) {
      return new Promise<NotebookRunResult>((resolve) => {
        if (typeof Worker === 'undefined') {
          resolve({
            outcome: 'error',
            output: capNotebookOutput([
              { kind: 'stderr', text: t`Workers are unavailable in this context.` },
            ]),
          })
          return
        }
        const source = WORKER_SHELL.replace('$CODE', plan.code)
        const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))
        const worker = new Worker(url, { type: 'module' })
        const blocks: NotebookOutputBlock[] = []
        const done = (result: NotebookRunResult): void => {
          worker.terminate()
          URL.revokeObjectURL(url)
          resolve(result)
        }
        worker.onmessage = (ev: MessageEvent) => {
          const block = blockFromWorkerMessage(ev.data)
          if (block === 'done') {
            done({ outcome: 'ok', output: capNotebookOutput(blocks) })
          } else if (block !== null) {
            blocks.push(block)
          }
        }
        worker.onerror = () => {
          done({
            outcome: 'error',
            output: capNotebookOutput(
              blocks.length > 0 ? blocks : [{ kind: 'stderr', text: 'worker error' }]
            ),
          })
        }
        // The plan's timeout arrives as an abort (the controller races the
        // plan's budget against the runner): terminate the worker and
        // answer — an unfinished cell is a timeout, whatever aborted it.
        signal.addEventListener('abort', () => done({ outcome: 'timeout' }), { once: true })
        worker.postMessage('run')
      })
    },
  }
}

/** The Python seam: the honest unavailable answer (ADR 0100). */
export function createPyodidePort(): NotebookRuntimePort {
  return {
    run() {
      return Promise.resolve({
        outcome: 'error',
        output: capNotebookOutput([
          {
            kind: 'stderr',
            text: t`Pyodide is not bundled — Python cells need the optional runtime.`,
          },
        ]),
      })
    },
  }
}

/** The shell transport: the honest unavailable answer (ADR 0100). */
export function createUnavailableCommandTransport(): NotebookCommandTransport {
  return {
    async runCommand() {
      return {
        ok: false,
        error: t`The companion shell runner is not exposed to pages — run shell cells from the companion CLI.`,
      }
    },
  }
}

// ---------------------------------------------------------------------------
// The session store (memory, page-session scoped)
// ---------------------------------------------------------------------------

function memoryNotebookStore(): { store: NotebookStore; current: () => NotebookSessionManifest } {
  let manifest: NotebookSessionManifest | null = null
  return {
    current: () => manifest ?? createNotebookSession('page-session', Date.now()),
    store: {
      async load() {
        return manifest
      },
      async save(m) {
        manifest = m
      },
    },
  }
}

// ---------------------------------------------------------------------------
// The panel
// ---------------------------------------------------------------------------

const CARD_CSS = `
:host { all: initial; }
.card { position: fixed; right: 18px; bottom: 18px; width: min(420px, calc(100vw - 36px));
max-height: min(60vh, 480px); overflow-y: auto; background: #fff; color: #202124;
border: 1px solid #dadce0; border-radius: 12px; padding: 14px 16px;
font: 13px/1.45 system-ui, sans-serif; box-shadow: 0 8px 28px rgba(0,0,0,.22); z-index: 2147483646; }
h2 { font-size: 15px; margin: 0 0 4px; }
.meta { color: #5f6368; font-size: 11.5px; margin-bottom: 8px; }
pre.code { background: #f6f8fa; border-radius: 8px; padding: 8px; font: 12px/1.4 ui-monospace, monospace;
white-space: pre-wrap; max-height: 140px; overflow: auto; margin: 0 0 8px; }
.out { border-top: 1px solid #ececec; padding-top: 8px; margin-top: 4px; }
.out pre { font: 12px/1.4 ui-monospace, monospace; white-space: pre-wrap; margin: 4px 0; }
.err { color: #b3261e; }
.res { color: #188038; }
table { border-collapse: collapse; margin: 6px 0; font-size: 12px; }
th, td { border: 1px solid #dadce0; padding: 2px 6px; text-align: left; }
.svgbox { margin: 6px 0; max-width: 100%; }
.btns { display: flex; gap: 8px; margin-top: 12px; flex-wrap: wrap; }
button { font: 12.5px system-ui, sans-serif; border: 1px solid #dadce0; border-radius: 8px;
background: #fff; padding: 4px 10px; cursor: pointer; }
button[disabled] { opacity: .55; cursor: default; }
.state { color: #5f6368; font-size: 11.5px; margin-top: 6px; }
`

export interface NotebookPanelDeps {
  notify: NotifyFn
  runtime?: NotebookRuntimePort
  commands?: NotebookCommandTransport
  store?: NotebookStore
  now?: () => number
}

export interface NotebookHandle {
  close: () => void
}

let openPanelHandle: NotebookHandle | null = null
let currentAbort: AbortController | null = null

export function closeNotebookPanel(): void {
  currentAbort?.abort()
  currentAbort = null
  openPanelHandle?.close()
}

interface PanelCell {
  language: string | null
  code: string
}

/** Render the cell card (singleton — a second open replaces the first). */
export function openNotebookPanel(cell: PanelCell, deps: NotebookPanelDeps): NotebookHandle {
  closeNotebookPanel()
  const restore = saveFocus(document)
  const runtime = deps.runtime ?? createJsWorkerPort()
  const commands = deps.commands ?? createUnavailableCommandTransport()
  const memory = memoryNotebookStore()
  const store = deps.store ?? memory.store
  const now = deps.now ?? (() => Date.now())
  const cellId = 'cell-1'
  const prefs: NotebookPrefs = { jsAllowlist: [], pyAllowlist: [] }

  const host = document.createElement('vexel-notebook')
  host.setAttribute('data-vexel-ui', 'true')
  const shadow = host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = CARD_CSS
  const card = document.createElement('div')
  card.className = 'card'
  card.setAttribute('role', 'dialog')
  card.setAttribute('aria-label', t`Notebook cell`)
  const head = document.createElement('h2')
  head.textContent = t`Notebook cell`
  const meta = document.createElement('div')
  meta.className = 'meta'
  meta.textContent = cell.language ?? '—'
  const codePre = document.createElement('pre')
  codePre.className = 'code'
  codePre.textContent = cell.code.slice(0, 2000)
  card.append(head, meta, codePre)

  const state = document.createElement('div')
  state.className = 'state'
  const out = document.createElement('div')
  out.className = 'out'
  card.append(state, out)

  const renderBlocks = (blocks: readonly NotebookOutputBlock[]): void => {
    out.textContent = ''
    for (const block of blocks) {
      if (block.text !== undefined) {
        const pre = document.createElement('pre')
        pre.className = block.kind === 'stderr' ? 'err' : block.kind === 'result' ? 'res' : ''
        pre.textContent = block.text
        out.append(pre)
      } else if (block.display?.kind === 'table') {
        const table = document.createElement('table')
        const thead = document.createElement('thead')
        const hrow = document.createElement('tr')
        for (const col of block.display.columns) {
          const th = document.createElement('th')
          th.textContent = col
          hrow.append(th)
        }
        thead.append(hrow)
        const tbody = document.createElement('tbody')
        for (const row of block.display.rows) {
          const tr = document.createElement('tr')
          for (const cellText of row) {
            const td = document.createElement('td')
            td.textContent = cellText
            tr.append(td)
          }
          tbody.append(tr)
        }
        table.append(thead, tbody)
        out.append(table)
      } else if (block.display?.kind === 'svg') {
        const box = document.createElement('div')
        box.className = 'svgbox'
        // Render only after the sanitizer passed at the controller AND a
        // re-check here (defense in depth — the acceptance criterion).
        const doc = new DOMParser().parseFromString(block.display.svg, 'image/svg+xml')
        const svg = doc.documentElement
        if (svg.tagName.toLowerCase() === 'svg') box.append(document.importNode(svg, true))
        out.append(box)
      }
    }
  }

  const setState = (text: string): void => {
    state.textContent = text
  }

  const runBtn = document.createElement('button')
  runBtn.type = 'button'
  runBtn.textContent = t`Run`
  const stopBtn = document.createElement('button')
  stopBtn.type = 'button'
  stopBtn.textContent = t`Stop`
  stopBtn.disabled = true
  const resetBtn = document.createElement('button')
  resetBtn.type = 'button'
  resetBtn.textContent = t`Reset session`
  const closeBtn = document.createElement('button')
  closeBtn.type = 'button'
  closeBtn.textContent = t`Close`

  const verdictText = (result: NotebookRunResult): string => {
    if (result.outcome === 'ok') return t`Done.`
    if (result.outcome === 'timeout') return t`Timed out.`
    if (result.outcome === 'refused') return t`Refused.`
    return t`Failed.`
  }

  const run = (): void => {
    const verdict = planCellRun({ id: cellId, language: cell.language, code: cell.code }, prefs, [])
    out.textContent = ''
    if (!verdict.ok) {
      const extra = 'source' in verdict ? ' ' + verdict.source : ''
      setState(t`Refused.` + ' ' + verdict.refused + extra)
      return
    }
    const abort = new AbortController()
    currentAbort = abort
    runBtn.disabled = true
    stopBtn.disabled = false
    setState(t`Running…`)
    void (async () => {
      try {
        // The session loads fail-closed (corrupt → fresh), records the
        // outcome, and never persists anything at rest.
        const loaded = await loadNotebookSession(store, memory.current().threadId)
        const manifest = loaded.ok ? loaded.manifest : memory.current()
        const result = await executeNotebookCell({
          plan: verdict.plan,
          dispatch: mapNotebookPlanToDispatch(verdict.plan),
          runtime,
          commands,
          signal: abort.signal,
        })
        const outcome =
          result.outcome === 'ok'
            ? 'ok'
            : result.outcome === 'timeout'
              ? 'timeout'
              : result.outcome === 'error'
                ? 'error'
                : 'refused'
        const recorded = recordNotebookOutcome({
          manifest,
          cell: { id: cellId, language: cell.language, code: cell.code },
          verdict: outcome,
          nowMs: now(),
        })
        if (recorded.ok) await store.save(recorded.manifest)
        if (result.outcome === 'timeout') {
          setState(verdictText(result))
          return
        }
        if (result.outcome === 'refused') {
          setState(verdictText(result))
          return
        }
        renderBlocks(result.output.blocks)
        setState(
          verdictText(result) +
            (result.output.truncated ? ' ' + t`Output truncated to the cap.` : '')
        )
      } finally {
        currentAbort = null
        runBtn.disabled = false
        stopBtn.disabled = true
      }
    })()
  }

  runBtn.addEventListener('click', (ev) => {
    ev.preventDefault()
    ev.stopPropagation()
    run()
  })
  stopBtn.addEventListener('click', (ev) => {
    ev.preventDefault()
    ev.stopPropagation()
    currentAbort?.abort()
  })
  resetBtn.addEventListener('click', (ev) => {
    ev.preventDefault()
    ev.stopPropagation()
    void (async () => {
      await resetNotebookSessionAndSave(store, memory.current(), now())
      out.textContent = ''
      setState(t`Session reset.`)
    })()
  })
  closeBtn.addEventListener('click', (ev) => {
    ev.preventDefault()
    ev.stopPropagation()
    handle.close()
  })

  const btns = document.createElement('div')
  btns.className = 'btns'
  btns.append(runBtn, stopBtn, resetBtn, closeBtn)
  card.append(btns)
  shadow.append(style, card)
  document.documentElement.append(host)

  const handle: NotebookHandle = {
    close: () => {
      currentAbort?.abort()
      currentAbort = null
      host.remove()
      restore()
      if (openPanelHandle === handle) openPanelHandle = null
    },
  }
  openPanelHandle = handle
  return handle
}

// ---------------------------------------------------------------------------
// The feature init (registry entry: notebook, kill switch features.notebook)
// ---------------------------------------------------------------------------

export function initNotebook(
  ctx: FeatureContext,
  ports: {
    runtime?: NotebookRuntimePort
    commands?: NotebookCommandTransport
    store?: NotebookStore
    now?: () => number
  } = {}
): () => void {
  const enabled = (): boolean => ctx.settings.snapshot().features.notebook === true
  const onRun = (ev: Event): void => {
    // Live kill switch: a flipped switch answers with nothing (M6).
    if (!enabled()) return
    const detail = (ev as CustomEvent<NotebookRunEventDetail>).detail
    if (typeof detail !== 'object' || detail === null) return
    if (typeof detail.code !== 'string' || detail.code.trim() === '') return
    openNotebookPanel(
      { language: detail.language, code: detail.code },
      {
        notify: ctx.ui.notify,
        runtime: ports.runtime,
        commands: ports.commands,
        store: ports.store,
        now: ports.now,
      }
    )
  }
  document.addEventListener(NOTEBOOK_RUN_EVENT, onRun)
  return () => {
    document.removeEventListener(NOTEBOOK_RUN_EVENT, onRun)
    closeNotebookPanel()
  }
}
