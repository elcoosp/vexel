/**
 * error-viewer-panel — the M171 crash viewer (the options-page dialog),
 * extended by M193 with the repro bundle and the FAQ suggestions.
 *
 *   M171 (milestones/M171.md): "Viewer with sanitized stack traces and
 *   context." / "Share action producing a bundle the user reviews and
 *   submits to GitHub manually."
 *   M193 (milestones/M193.md): "Repro bundle v3 (sanitized DOM, logs,
 *   settings) with preview and corpus integration." / "FAQ with search
 *   and Doctor links."
 *
 * The viewer reads the GROUPED view over the `errorLog.groups` wire (never
 * the raw records — the wire stays bounded) and renders the sanitized
 * groups: signature row (name, counter, last seen, scope) with an
 * expandable sanitized sample. The share flow is EXPLICIT and REVIEWED:
 * Share builds the Markdown bundle locally through the pure
 * `buildErrorBundle` (the canary discipline — no prompt or file content
 * structurally), shows it in an editable preview FIRST, and only the
 * explicit Copy / Download actions export it — the user submits it to
 * GitHub themselves. Nothing is transmitted automatically (the PRIV-04
 * guard scans every `src/features/` module for network primitives).
 *
 * M193 adds two blocks to the same reviewed flow: the suggestion block
 * ranks the local FAQ for the loudest group (each hit carrying its real
 * `doctor.ts` check id as an in-page Doctor link) and the "Build repro
 * bundle" action assembles the `vexel-repro@1` envelope — sanitized DOM
 * outline, grouped errors, settings digest, bridge reachability — into
 * the SAME preview-first, explicit-export pipeline (the fingerprint
 * rides the envelope as the triage corpus key).
 *
 * Kill switch: the capture gate is `features.errorLog` (default on —
 * capture is local-only); a disabled capture still shows what exists
 * until cleared, and Clear is an armed double-press (the M123 pattern).
 */
import { t } from '@lingui/core/macro'
import '../i18n'
import { rpc } from '@vexel/protocol'
import { saveFocus } from '@vexel/ui'
import { buildErrorBundle, type ErrorGroup } from './error-capture.ts'
import { buildReproBundle, planReproShare, serializeReproBundle } from './repro-bundle.ts'
import { faqForGroup } from './support-faq.ts'

// ---------------------------------------------------------------------------
// The ports (tests pass fakes; production wires the rpc + navigator)
// ---------------------------------------------------------------------------

export interface ErrorViewerDeps {
  fetchGroups: () => Promise<ErrorGroup[]>
  clear: () => Promise<void>
  clipboard?: { writeText(text: string): void | Promise<void> }
  download?: (filename: string, text: string) => void
  /** The bundle meta overrides (tests pin the environment block). */
  meta?: Partial<Parameters<typeof buildErrorBundle>[1]>
  doc?: Document
  /**
   * The raw settings object for the repro digest (production: the
   * settings wire); null or absence degrades the digest to empty.
   */
  settings?: () => Promise<Record<string, unknown> | null>
  /** The bridge health for the repro envelope (production: bridge.health). */
  bridgeReachable?: () => Promise<boolean | null>
  /** The raw page outline for the repro DOM section (null when absent). */
  domOutline?: () => string | null
}

export interface ErrorViewerHandle {
  close: () => void
  refresh: () => Promise<void>
}

const PANEL_CSS = `
:host { all: initial; }
.panel {
  position: fixed; top: 50%; left: 50%; transform: translate(-50%, -50%);
  width: min(620px, calc(100vw - 48px)); max-height: min(80vh, 640px);
  display: flex; flex-direction: column; overflow: hidden;
  background: var(--vx-surface, #fff); color: var(--vx-on-surface, #1f1f1f);
  border: 1px solid var(--vx-border, #dadce0); border-radius: 14px;
  box-shadow: var(--vx-shadow-floating, 0 12px 32px rgba(15, 23, 42, 0.14));
  font-family: inherit; font-size: 12.5px; z-index: 2147483646;
}
.head { display: flex; align-items: center; justify-content: space-between; padding: 12px 14px 4px; font-weight: 600; }
.close { appearance: none; border: none; background: transparent; color: var(--vx-on-surface-muted, #5f6368); font-size: 15px; cursor: pointer; padding: 2px 6px; border-radius: 999px; }
.close:hover { background: var(--vx-surface-hover, #f1f3f4); }
.sub { padding: 0 14px 8px; color: var(--vx-on-surface-muted, #5f6368); font-size: 11px; }
.body { flex: 1; overflow: auto; padding: 0 14px 8px; }
.group { border: 1px solid var(--vx-border-subtle, #eceff1); border-radius: 10px; margin-bottom: 8px; }
.group-head { display: flex; align-items: center; gap: 8px; padding: 8px 10px; cursor: pointer; }
.group-head:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--vx-accent-soft, rgba(26, 115, 232, 0.4)); border-radius: 10px; }
.gname { font-weight: 600; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.gcount { color: var(--vx-accent, #1a73e8); font-weight: 700; font-variant-numeric: tabular-nums; }
.glast { color: var(--vx-on-surface-muted, #80868b); font-size: 10.5px; }
.sample { border-top: 1px dashed var(--vx-border-subtle, #eceff1); padding: 8px 10px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 10.5px; white-space: pre-wrap; word-break: break-word; color: var(--vx-on-surface, #1f1f1f); }
.actions { display: flex; gap: 6px; align-items: center; padding: 8px 14px 12px; }
.actions button { appearance: none; border: 1px solid var(--vx-border, #dadce0); background: var(--vx-surface, #fff); color: var(--vx-accent, #1a73e8); font: inherit; font-size: 11.5px; font-weight: 600; padding: 5px 12px; border-radius: 999px; cursor: pointer; }
.actions button:hover { background: var(--vx-surface-hover, #f1f3f4); }
.actions button[data-act='clear'] { color: var(--vx-danger, #d93025); }
.actions button:disabled { opacity: 0.55; cursor: default; }
.actions .spacer { flex: 1; }
.actions .note { color: var(--vx-on-surface-muted, #80868b); font-size: 10px; }
.bundle { flex: 1; min-height: 160px; margin: 0 14px 8px; padding: 8px 10px; border: 1px solid var(--vx-border, #dadce0); border-radius: 10px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 10.5px; line-height: 1.45; resize: vertical; display: none; }
.bundle.visible { display: block; }
.suggestions { margin: 0 14px 8px; padding: 8px 10px; border: 1px dashed var(--vx-border-subtle, #eceff1); border-radius: 10px; display: none; }
.suggestions.visible { display: block; }
.suggestions-title { font-weight: 600; margin-bottom: 4px; }
.suggestion { display: flex; align-items: center; gap: 8px; padding: 3px 0; }
.suggestion-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.doctor-chip { appearance: none; border: 1px solid var(--vx-border, #dadce0); background: var(--vx-surface, #fff); color: var(--vx-accent, #1a73e8); font: inherit; font-size: 10px; font-weight: 600; padding: 2px 8px; border-radius: 999px; cursor: pointer; white-space: nowrap; }
.doctor-chip:hover { background: var(--vx-surface-hover, #f1f3f4); }
.empty { color: var(--vx-on-surface-muted, #80868b); padding: 12px 2px; }
`

let openHandle: ErrorViewerHandle | null = null

export function getOpenErrorViewerPanel(): ErrorViewerHandle | null {
  return openHandle
}

export function closeErrorViewerPanel(): void {
  openHandle?.close()
}

const FALLBACK_CLIPBOARD = {
  writeText: (text: string) => navigator.clipboard?.writeText(text),
}

function productionDownload(filename: string, text: string): void {
  const blob = new Blob([text], { type: 'text/markdown' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

function bundleMeta(): Parameters<typeof buildErrorBundle>[1] {
  const chrome = (
    globalThis as unknown as {
      chrome?: { runtime?: { getManifest?: () => { version: string } } }
    }
  ).chrome
  return {
    extensionVersion: chrome?.runtime?.getManifest?.().version ?? 'unknown',
    userAgent: navigator.userAgent,
    platform: navigator.platform ?? 'unknown',
    locale: navigator.language ?? 'unknown',
    generatedAt: Date.now(),
  }
}

/**
 * The crash viewer dialog: groups from the wire, expandable sanitized
 * samples, the reviewed share bundle and the armed clear.
 */
export function openErrorViewerPanel(deps: ErrorViewerDeps): ErrorViewerHandle {
  closeErrorViewerPanel()
  const restore = saveFocus(document)
  const doc = deps.doc ?? document
  const clipboard = deps.clipboard ?? FALLBACK_CLIPBOARD
  const download = deps.download ?? productionDownload

  const host = doc.createElement('vexel-error-viewer')
  host.setAttribute('data-vexel-ui', 'true')
  const shadow = host.attachShadow({ mode: 'open' })
  const style = doc.createElement('style')
  style.textContent = PANEL_CSS
  const panel = doc.createElement('div')
  panel.className = 'panel'
  panel.setAttribute('role', 'dialog')
  panel.setAttribute('aria-label', t`Error log`)

  const head = doc.createElement('div')
  head.className = 'head'
  const title = doc.createElement('span')
  title.textContent = t`Error log`
  const closeBtn = doc.createElement('button')
  closeBtn.type = 'button'
  closeBtn.className = 'close'
  closeBtn.setAttribute('aria-label', t`Close the error log`)
  closeBtn.textContent = '×'
  head.append(title, closeBtn)

  const sub = doc.createElement('div')
  sub.className = 'sub'
  sub.textContent = t`Errors captured on this device — sanitized (paths scrubbed, content fields dropped), grouped by signature. Nothing leaves this device unless you export and submit a report yourself.`

  const body = doc.createElement('div')
  body.className = 'body'

  const bundle = doc.createElement('textarea')
  bundle.className = 'bundle'
  bundle.setAttribute('aria-label', t`Report preview — review before submitting`)
  bundle.spellcheck = false

  const actions = doc.createElement('div')
  actions.className = 'actions'
  const refreshBtn = doc.createElement('button')
  refreshBtn.type = 'button'
  refreshBtn.textContent = t`Refresh`
  const shareBtn = doc.createElement('button')
  shareBtn.type = 'button'
  shareBtn.textContent = t`Build report`
  const reproBtn = doc.createElement('button')
  reproBtn.type = 'button'
  reproBtn.textContent = t`Build repro bundle`
  const copyBtn = doc.createElement('button')
  copyBtn.type = 'button'
  copyBtn.textContent = t`Copy report`
  const downloadBtn = doc.createElement('button')
  downloadBtn.type = 'button'
  downloadBtn.textContent = t`Download report`
  const clearBtn = doc.createElement('button')
  clearBtn.type = 'button'
  clearBtn.dataset.act = 'clear'
  clearBtn.textContent = t`Clear log`
  const spacer = doc.createElement('span')
  spacer.className = 'spacer'
  const note = doc.createElement('span')
  note.className = 'note'
  actions.append(refreshBtn, shareBtn, reproBtn, copyBtn, downloadBtn, clearBtn, spacer, note)

  const setStatus = (text: string): void => {
    note.textContent = text
  }

  let groups: ErrorGroup[] = []
  let closed = false
  /** What the preview textarea currently holds — the export filename follows it. */
  let exportKind: 'error-report' | 'repro-bundle' = 'error-report'

  const renderGroups = (): void => {
    body.replaceChildren()
    if (groups.length === 0) {
      const empty = doc.createElement('div')
      empty.className = 'empty'
      empty.textContent = t`No errors captured.`
      body.append(empty)
      return
    }
    for (const group of groups) {
      const row = doc.createElement('div')
      row.className = 'group'
      const rowHead = doc.createElement('div')
      rowHead.className = 'group-head'
      rowHead.setAttribute('role', 'button')
      rowHead.setAttribute('tabindex', '0')
      rowHead.setAttribute(
        'aria-label',
        group.sample.name + ' — ' + String(group.count) + ' occurrences'
      )
      const name = doc.createElement('span')
      name.className = 'gname'
      name.textContent = group.sample.name + ' — ' + group.sample.message.slice(0, 80)
      const count = doc.createElement('span')
      count.className = 'gcount'
      count.textContent = '× ' + String(group.count)
      const last = doc.createElement('span')
      last.className = 'glast'
      last.textContent = new Date(group.lastAt).toISOString()
      rowHead.append(name, count, last)
      const sample = doc.createElement('div')
      sample.className = 'sample'
      sample.hidden = true
      sample.textContent =
        'scope: ' +
        group.sample.scope +
        '\n' +
        group.sample.stack +
        (group.sample.context !== undefined && Object.keys(group.sample.context).length > 0
          ? '\ncontext: ' + JSON.stringify(group.sample.context)
          : '')
      const toggle = (): void => {
        sample.hidden = !sample.hidden
      }
      rowHead.addEventListener('click', toggle)
      rowHead.addEventListener('keydown', (ev) => {
        if ((ev as KeyboardEvent).key === 'Enter' || (ev as KeyboardEvent).key === ' ') {
          ev.preventDefault()
          toggle()
        }
      })
      row.append(rowHead, sample)
      body.append(row)
    }
  }

  const refresh = async (): Promise<void> => {
    try {
      groups = await deps.fetchGroups()
      renderGroups()
      renderSuggestions()
      setStatus(
        groups.length === 0
          ? t`The log is empty.`
          : t`${String(groups.length)} groups — expand a row for the sanitized sample.`
      )
    } catch {
      setStatus(t`The error log refused the read — is the extension context valid?`)
    }
  }

  const buildReport = (): string => {
    return buildErrorBundle(groups, { ...bundleMeta(), ...deps.meta })
  }

  const share = (): void => {
    const text = buildReport()
    exportKind = 'error-report'
    bundle.value = text
    bundle.classList.add('visible')
    setStatus(t`Review the report, then copy or download it — you submit it yourself.`)
  }

  // -- M193: the FAQ suggestion block (the loudest group drives it) --------

  const suggestions = doc.createElement('div')
  suggestions.className = 'suggestions'
  suggestions.setAttribute('aria-label', t`Suggested fixes from the local FAQ`)

  const renderSuggestions = (): void => {
    suggestions.replaceChildren()
    const loudest = groups[0]
    if (loudest === undefined) {
      suggestions.classList.remove('visible')
      return
    }
    const hits = faqForGroup(loudest)
    if (hits.length === 0) {
      suggestions.classList.remove('visible')
      return
    }
    const title = doc.createElement('div')
    title.className = 'suggestions-title'
    title.textContent = t`Suggested fixes`
    suggestions.append(title)
    for (const hit of hits) {
      const row = doc.createElement('div')
      row.className = 'suggestion'
      const name = doc.createElement('span')
      name.className = 'suggestion-title'
      name.textContent = hit.entry.title
      row.append(name)
      if (hit.entry.doctorCheck !== undefined) {
        const chip = doc.createElement('button')
        chip.type = 'button'
        chip.className = 'doctor-chip'
        chip.dataset.doctorCheck = hit.entry.doctorCheck
        chip.setAttribute('aria-label', t`Open the Doctor page` + ' — ' + hit.entry.doctorCheck)
        chip.textContent = t`Doctor` + ' · ' + hit.entry.doctorCheck
        chip.addEventListener('click', () => {
          // The viewer lives on the options page — the Doctor section is
          // an in-page anchor. Guarded: a foreign document answers nothing.
          const section = doc.querySelector('#doctor-section')
          const run = doc.querySelector('#doctor-run')
          if (section !== null && typeof section.scrollIntoView === 'function') {
            section.scrollIntoView({ block: 'start' })
          }
          if (run !== null && typeof (run as HTMLElement).focus === 'function') {
            ;(run as HTMLElement).focus()
          }
        })
        row.append(chip)
      }
      suggestions.append(row)
    }
    suggestions.classList.add('visible')
  }

  // -- M193: the repro bundle (the reviewed vexel-repro@1 envelope) ---------

  const buildRepro = async (): Promise<void> => {
    let rawSettings: Record<string, unknown> | null = null
    let reachable: boolean | null = null
    try {
      rawSettings = (await deps.settings?.()) ?? null
    } catch {
      rawSettings = null
    }
    try {
      reachable = (await deps.bridgeReachable?.()) ?? null
    } catch {
      reachable = null
    }
    const repro = buildReproBundle({
      environment: {
        extensionVersion: deps.meta?.extensionVersion ?? bundleMeta().extensionVersion,
        userAgent: deps.meta?.userAgent ?? bundleMeta().userAgent,
        platform: deps.meta?.platform ?? bundleMeta().platform,
        locale: deps.meta?.locale ?? bundleMeta().locale,
      },
      domOutline: deps.domOutline?.() ?? null,
      errors: groups,
      settings: rawSettings ?? {},
      bridgeReachable: reachable,
    })
    const gate = planReproShare({ confirmed: true, byteSize: repro.byteSize })
    if (!gate.ok) {
      setStatus(t`The repro bundle is too large to export.`)
      return
    }
    exportKind = 'repro-bundle'
    bundle.value = serializeReproBundle(repro)
    bundle.classList.add('visible')
    setStatus(t`Repro bundle built — review the preview, then copy or download it.`)
  }

  // Clear is armed: the first click arms (the M123 double-press), the
  // second within the session wipes memory + the sealed key.
  let clearArmed = false
  const clear = async (): Promise<void> => {
    if (!clearArmed) {
      clearArmed = true
      clearBtn.textContent = t`Really clear?`
      return
    }
    clearArmed = false
    clearBtn.textContent = t`Clear log`
    try {
      await deps.clear()
      await refresh()
      setStatus(t`Error log cleared.`)
    } catch {
      setStatus(t`The error log refused the clear.`)
    }
  }

  panel.append(head, sub, body, suggestions, bundle, actions)
  shadow.append(style, panel)
  doc.body.append(host)

  const close = (): void => {
    if (closed) return
    closed = true
    host.remove()
    restore()
    openHandle = null
  }
  openHandle = { close, refresh }
  closeBtn.addEventListener('click', close)
  host.addEventListener('keydown', (ev) => {
    if ((ev as KeyboardEvent).key === 'Escape') {
      ev.stopPropagation()
      close()
    }
  })
  refreshBtn.addEventListener('click', () => void refresh())
  shareBtn.addEventListener('click', share)
  reproBtn.addEventListener('click', () => void buildRepro())
  copyBtn.addEventListener('click', () => {
    void Promise.resolve(clipboard.writeText(bundle.value || buildReport()))
      .then(() => setStatus(t`Report copied — submit it yourself.`))
      .catch(() => setStatus(t`Clipboard unavailable — copy from the preview.`))
  })
  downloadBtn.addEventListener('click', () => {
    download(
      exportKind === 'repro-bundle' ? 'vexel-repro-bundle.json' : 'vexel-error-report.md',
      bundle.value || buildReport()
    )
    setStatus(t`Report downloaded — submit it yourself.`)
  })
  clearBtn.addEventListener('click', () => void clear())

  void refresh()
  return openHandle
}

/** The production open: the real wire ports (the options-page mount). */
export function openCrashViewer(): ErrorViewerHandle {
  return openErrorViewerPanel({
    fetchGroups: async () => {
      const res = await rpc('errorLog.groups', {})
      if (!res.ok) return []
      return res.value.groups as ErrorGroup[]
    },
    clear: async () => {
      await rpc('errorLog.clear', {})
    },
    // M193 repro ports: the settings wire (sanitized by the bundle
    // builder) and the bridge health; the page outline stays null here —
    // the options page never touches the AI-chat page's DOM.
    settings: async () => {
      const res = await rpc('settings.get', { keys: undefined })
      if (!res.ok) return null
      const first = res.value.values[0]
      return first !== undefined && typeof first === 'object'
        ? (first as Record<string, unknown>)
        : null
    },
    bridgeReachable: async () => {
      const res = await rpc('bridge.health', {})
      if (!res.ok) return null
      return Boolean(res.value.ok)
    },
  })
}
