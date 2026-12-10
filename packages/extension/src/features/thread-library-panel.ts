import { t } from '@lingui/core/macro'
import '../i18n'
import { announce, saveFocus } from '@vexel/ui'
import { rpc } from '@vexel/protocol'
import { buildExportDocument } from '@vexel/core'
import { getSettingsSnapshot, subscribeToSettings } from '../settings/store'
import { getShortcutCenter } from './shortcut-center'
import { getSharedObserverHub } from './observer-hub'
import { collectExportSource } from './export-panel'
import { ADAPTER_IDS, type SiteAdapter } from '../adapters/types'
import type { FeatureContext } from './host'
import type { NotifyFn } from './notify-queue'

/**
 * thread-library-panel — the M108 library surface + capture seam.
 *
 *   M108 (milestones/M108.md) scope pinned here (quoted verbatim):
 *   "Capture on demand and optional auto-capture per setting." — capture
 *   rides the M61 `collectExportTurns()` seam (the same ExportTurn[] the
 *   export dialog builds) and posts through `library.capture`; auto-capture
 *   fires on the streaming → complete edge, observed through the M10 hub
 *   (no timers), armed only when BOTH `library.enabled` and
 *   `library.autoCapture` are on.
 *   "Import/export JSON (M61) and Markdown." — the header actions download
 *   the `vexel.library/v1` bundle or a Markdown document, and import both
 *   shapes (fail-closed server-side).
 *   "Dedupe by content hash; tags and collections; pin and archive." — the
 *   row actions drive the `library.act` routes; a duplicate capture answers
 *   a notice, never a duplicate row.
 *
 * Privacy model (mirrors the M94 history panel): the kill switch IS the
 * opt-in (`killSwitchPath: 'library.enabled'`, default off) — flipping it
 * off disposes the capture listeners and the background refuses the wire.
 * All strings extracted; the wrapper carries `data-vexel-ui="true"` in an
 * open ShadowRoot (AGENTS.md §3B); Escape closes, focus is restored, the
 * live region announces outcomes (M31 seam).
 */

export interface ThreadLibraryPanelDeps {
  notify: NotifyFn
  /** The adapter rides along for the on-demand capture seam. */
  adapter?: SiteAdapter
}

export interface ThreadLibraryPanelHandle {
  close(): void
}

const PANEL_CSS = `
.panel {
  position: fixed;
  top: 16px;
  right: 16px;
  z-index: 2147483646;
  width: min(500px, calc(100vw - 32px));
  max-height: min(80vh, 620px);
  display: flex;
  flex-direction: column;
  background: var(--vx-surface, #fff);
  color: var(--vx-on-surface, #1f1f1f);
  border: 1px solid var(--vx-border, #dadce0);
  border-radius: 14px;
  box-shadow: var(--vx-shadow-floating, 0 12px 32px rgba(15, 23, 42, 0.14));
  font-family: var(--vx-font-sans, "Google Sans", -apple-system, sans-serif);
  font-size: 12.5px;
  overflow: hidden;
}
.head { display: flex; align-items: center; justify-content: space-between; padding: 10px 12px 4px; font-weight: 600; }
.actions { display: flex; gap: 2px; padding: 0 12px 8px; flex-wrap: wrap; align-items: center; }
.search-row { display: flex; gap: 6px; padding: 0 12px 8px; align-items: center; }
.search-row input {
  flex: 1; font: inherit; padding: 5px 10px; min-width: 0;
  border: 1px solid var(--vx-border, #dadce0); border-radius: 8px;
  background: var(--vx-surface, #fff); color: inherit;
}
.filter { appearance: none; border: 1px solid var(--vx-border, #dadce0); background: transparent;
  color: var(--vx-on-surface-muted, #80868b); font: inherit; font-size: 11.5px; padding: 4px 10px;
  border-radius: 999px; cursor: pointer; }
.filter[data-active='true'] { color: var(--vx-accent, #1a73e8); border-color: var(--vx-accent, #1a73e8); font-weight: 600; }
.rows { overflow-y: auto; padding: 0 12px 12px; display: flex; flex-direction: column; gap: 6px; }
.row { display: flex; flex-direction: column; gap: 4px; padding: 8px 10px; border: 1px solid var(--vx-border-subtle, #eceff1); border-radius: 10px; }
.row-top { display: flex; align-items: center; gap: 6px; }
.text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
.text .pin { color: var(--vx-warning, #b45309); }
.meta { color: var(--vx-on-surface-muted, #80868b); font-size: 11px; }
.tag { display: inline-block; border: 1px solid var(--vx-border, #dadce0); border-radius: 999px; padding: 0 8px; font-size: 10.5px; color: var(--vx-on-surface-muted, #80868b); }
.tag.auto { border-style: dashed; color: var(--vx-accent, #1a73e8); }
.prov { display: inline-block; margin-inline-start: 6px; border: 1px dashed var(--vx-border, #dadce0); border-radius: 999px; padding: 0 6px; font-size: 9.5px; font-weight: 500; color: var(--vx-on-surface-muted, #80868b); }
.site-badge { display: inline-block; margin-inline-start: 6px; border: 1px solid var(--vx-border, #dadce0); border-radius: 999px; padding: 0 6px; font-size: 9.5px; font-weight: 600; color: var(--vx-accent, #1a73e8); }
.site-filter { font: inherit; font-size: 11.5px; padding: 3px 6px; border: 1px solid var(--vx-border, #dadce0); border-radius: 999px; background: var(--vx-surface, #ffffff); color: var(--vx-on-surface, #1f1f1f); }
.summary { color: var(--vx-on-surface-muted, #80868b); font-size: 11px; line-height: 1.4; }
.snippet { color: var(--vx-on-surface, #1f1f1f); font-size: 11px; line-height: 1.45; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.snippet mark { background: var(--vx-accent-subtle, #e8f0fe); color: var(--vx-on-surface, #1f1f1f); border-radius: 3px; padding: 0 1px; }
.btns { display: flex; gap: 2px; flex-wrap: wrap; align-items: center; }
.btns button, .close {
  appearance: none; border: none; background: transparent; color: var(--vx-accent, #1a73e8);
  font: inherit; font-size: 11.5px; font-weight: 600; padding: 3px 6px; border-radius: 999px; cursor: pointer;
}
.btns button[data-act='delete'] { color: var(--vx-danger, #d93025); }
.btns button[data-act='pin'][data-on='true'] { color: var(--vx-warning, #b45309); }
.tag-input { font: inherit; font-size: 11px; padding: 2px 8px; border: 1px solid var(--vx-border, #dadce0); border-radius: 999px; width: 110px; min-width: 0; background: var(--vx-surface, #fff); color: inherit; }
.empty { color: var(--vx-on-surface-muted, #80868b); padding: 4px 2px 12px; }
`

let openHandle: ThreadLibraryPanelHandle | null = null

export function getOpenLibraryPanel(): ThreadLibraryPanelHandle | null {
  return openHandle
}

export function closeLibraryPanel(): void {
  openHandle?.close()
}

// ---------------------------------------------------------------------------
// Capture seam (the M61 export source model is the only thread authority)
// ---------------------------------------------------------------------------

export interface CaptureOutcome {
  ok: boolean
  addedId?: string
  addedTitle?: string
  duplicates?: number
  refused?: string
}

/**
 * Collect the current thread through the M61 seam (`collectExportSource` →
 * `buildExportDocument`, the exact path the export dialog rides) and post
 * the capture. The wire copy is structural: mutable block/attachment
 * arrays matching the `library.capture` schema.
 */
export async function captureCurrentThread(adapter?: SiteAdapter): Promise<CaptureOutcome> {
  const source = collectExportSource(adapter)
  if (source.turns.length === 0) return { ok: false, refused: 'empty' }
  const doc = buildExportDocument(source, {})
  const turns = doc.turns.map((turn) => ({
    id: turn.id,
    prompt: turn.prompt,
    blocks: turn.blocks.map((block) => ({
      kind: block.kind,
      text: block.text,
      level: block.level,
      language: block.language ?? undefined,
      href: block.href ?? undefined,
    })),
    attachments: [...turn.attachments],
  }))
  const res = await rpc('library.capture', {
    turns,
    sourceUrl: document.location?.href ?? '',
    modelLabel: undefined,
    // M161: the capturing page's adapter id — the site knowledge rides the
    // ACTIVE adapter (never a guessed host rule), null on unknown origins.
    siteId: adapter?.id ?? null,
  })
  if (!res.ok) return { ok: false, refused: res.error.code }
  return res.value
}

// ---------------------------------------------------------------------------
// The feature (the registry entry calls this)
// ---------------------------------------------------------------------------

export function initThreadLibrary(ctx: FeatureContext): () => void {
  const disposers: Array<() => void> = []

  const notify = ctx.ui.notify

  disposers.push(
    getShortcutCenter().register('library.open', () => {
      if (!getSettingsSnapshot().library.enabled) {
        notify({ kind: 'info', title: t`Thread library is off — enable it in settings first.` })
        return
      }
      openThreadLibraryPanel({ notify, adapter: ctx.adapter })
    })
  )

  // Auto-capture: the streaming → complete edge over the M10 hub (no
  // timers). The guard chain mirrors the panel's opt-in gate; the last
  // captured hash dedupes repeated edges on the same thread.
  let wasStreaming = false
  let lastCapturedAt = 0
  const maybeAutoCapture = (): void => {
    const settings = getSettingsSnapshot()
    if (!settings.library.enabled || !settings.library.autoCapture) return
    const streaming = ctx.adapter?.isStreaming() ?? false
    if (streaming) {
      wasStreaming = true
      return
    }
    if (!wasStreaming) return
    wasStreaming = false
    // Settle: one capture per completed response, ≥ 5 s apart.
    const now = Date.now()
    if (now - lastCapturedAt < 5000) return
    lastCapturedAt = now
    void captureCurrentThread(ctx.adapter).then((outcome) => {
      if (outcome.ok && outcome.addedId) {
        notify({
          kind: 'success',
          title: t`Thread saved to the library`,
          detail: outcome.addedTitle,
        })
      } else if (outcome.ok && (outcome.duplicates ?? 0) > 0) {
        // A duplicate edge is silent — the row already exists.
      }
    })
  }
  const hub = getSharedObserverHub()
  if (hub) {
    disposers.push(
      hub.subscribe({ priority: 'lazy', label: 'thread-library' }, () => {
        maybeAutoCapture()
      })
    )
  }

  return () => {
    for (const off of disposers.splice(0)) off()
    closeLibraryPanel()
  }
}

// ---------------------------------------------------------------------------
// The panel
// ---------------------------------------------------------------------------

interface QuerySummary {
  id: string
  title: string
  capturedAt: number
  updatedAt: number
  sourceUrl?: string | null
  modelLabel?: string | null
  tags: string[]
  collection?: string | null
  pinned: boolean
  archived: boolean
  turnCount: number
  sizeBytes: number
  // M110: the auto-label provenance/label fields (optional on the wire).
  titleProvenance?: 'auto' | 'edited'
  summary?: string | null
  summaryProvenance?: 'auto' | 'edited' | null
  autoTags?: string[]
  tagsProvenance?: 'auto' | 'edited' | null
  // M161: the captured site (the badge input).
  siteId?: string | null
}

type LibraryView = 'all' | 'pinned' | 'archived'

/**
 * M109: the `library.search` hit — a summary + bounded snippet with
 * highlight ranges (never turn bodies; the wire stays summary-shaped).
 */
interface SearchHit {
  id: string
  title: string
  capturedAt: number
  updatedAt: number
  sourceUrl?: string | null
  modelLabel?: string | null
  tags: string[]
  collection?: string | null
  pinned: boolean
  archived: boolean
  turnCount: number
  codeLanguages: string[]
  // M161: the captured site (the badge input on the hybrid path).
  siteId?: string | null
  score: { fts: number; semantic: number; fused: number }
  snippet?: { text: string; ranges: Array<{ start: number; end: number }> }
}

function formatDate(at: number): string {
  try {
    return new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(at)
  } catch {
    return ''
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return String(bytes) + ' B'
  if (bytes < 1024 * 1024) return Math.round(bytes / 1024) + ' kB'
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB'
}

function downloadPayload(payload: string, filename: string): void {
  const blob = new Blob([payload], { type: 'text/plain;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function openThreadLibraryPanel(deps: ThreadLibraryPanelDeps): ThreadLibraryPanelHandle {
  closeLibraryPanel()
  const restore = saveFocus(document)

  const host = document.createElement('vexel-thread-library')
  host.setAttribute('data-vexel-ui', 'true')
  const shadow = host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = PANEL_CSS
  const panel = document.createElement('div')
  panel.className = 'panel'
  panel.setAttribute('role', 'dialog')
  panel.setAttribute('aria-label', t`Thread library`)

  const head = document.createElement('div')
  head.className = 'head'
  const title = document.createElement('span')
  title.textContent = t`Thread library`
  const closeBtn = document.createElement('button')
  closeBtn.type = 'button'
  closeBtn.className = 'close'
  closeBtn.setAttribute('aria-label', t`Close thread library panel`)
  closeBtn.textContent = '×'
  head.append(title, closeBtn)

  const actions = document.createElement('div')
  actions.className = 'actions'
  const captureBtn = document.createElement('button')
  captureBtn.type = 'button'
  captureBtn.textContent = t`Capture this thread`
  const importBtn = document.createElement('button')
  importBtn.type = 'button'
  importBtn.textContent = t`Import`
  const importFile = document.createElement('input')
  importFile.type = 'file'
  importFile.accept = '.json,application/json'
  importFile.setAttribute('aria-hidden', 'true')
  importFile.style.display = 'none'
  const exportJsonBtn = document.createElement('button')
  exportJsonBtn.type = 'button'
  exportJsonBtn.textContent = t`Export JSON`
  const exportMdBtn = document.createElement('button')
  exportMdBtn.type = 'button'
  exportMdBtn.textContent = t`Export Markdown`
  // M110: one click runs the auto-label queue (bounded batches re-invoked
  // until complete); the queue itself stays idle-scheduled in the
  // background when the user never opens the panel.
  const autoLabelBtn = document.createElement('button')
  autoLabelBtn.type = 'button'
  autoLabelBtn.textContent = t`Auto-label`
  const clearBtn = document.createElement('button')
  clearBtn.type = 'button'
  clearBtn.dataset.act = 'delete'
  clearBtn.textContent = t`Clear all`
  actions.append(
    captureBtn,
    importBtn,
    exportJsonBtn,
    exportMdBtn,
    autoLabelBtn,
    clearBtn,
    importFile
  )

  const searchRow = document.createElement('div')
  searchRow.className = 'search-row'
  const search = document.createElement('input')
  search.type = 'search'
  search.placeholder = t`Search threads…`
  search.setAttribute('aria-label', t`Search threads`)
  // The input rides the row it was styled for — created-but-never-appended
  // left the M108 search box invisible in the DOM (surfaced by the M109
  // search tests).
  searchRow.append(search)
  const views: Array<{ id: LibraryView; label: () => string }> = [
    { id: 'all', label: () => t`All` },
    { id: 'pinned', label: () => t`Pinned` },
    { id: 'archived', label: () => t`Archived` },
  ]
  const viewButtons = views.map((v) => {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'filter'
    btn.textContent = v.label()
    btn.dataset.view = v.id
    btn.setAttribute('aria-pressed', v.id === 'all' ? 'true' : 'false')
    if (v.id === 'all') btn.setAttribute('data-active', 'true')
    searchRow.append(btn)
    return btn
  })
  // M109 filter (scope: "Filters: date, tags, language, has-code,
  // collection"): the has-code chip narrows the search to threads that
  // carry code blocks; the full filter set rides the `library.search`
  // request shape.
  const codeChip = document.createElement('button')
  codeChip.type = 'button'
  codeChip.className = 'filter'
  codeChip.dataset.filter = 'has-code'
  codeChip.textContent = t`Code only`
  codeChip.setAttribute('aria-pressed', 'false')
  searchRow.append(codeChip)

  // M161 (milestones/M161.md): the site filter ("Unified search/filter by
  // site.") — one select over the ADAPTER_IDS vocabulary, riding the
  // `library.query` / `library.search` request shapes (undefined = all
  // sites). The vocabulary is the types.ts list (the ONE source); the
  // raw adapter ids are stable identifiers, not locale text.
  const siteFilter = document.createElement('select')
  siteFilter.className = 'site-filter'
  siteFilter.setAttribute('aria-label', t`Filter by site`)
  const allOption = document.createElement('option')
  allOption.value = ''
  allOption.textContent = t`All sites`
  siteFilter.append(allOption)
  for (const id of ADAPTER_IDS) {
    const opt = document.createElement('option')
    opt.value = id
    opt.textContent = id
    siteFilter.append(opt)
  }
  searchRow.append(siteFilter)

  const rows = document.createElement('div')
  rows.className = 'rows'

  const live = document.createElement('div')
  live.setAttribute('aria-live', 'polite')
  live.setAttribute('role', 'status')
  live.className = 'vx-sr-only'

  panel.append(head, actions, searchRow, rows, live)
  shadow.append(style, panel)
  document.body.append(host)
  announce(t`Thread library opened`)

  let closed = false
  let queryHandle: ReturnType<typeof setTimeout> | undefined
  let view: LibraryView = 'all'
  let hasCodeOnly = false
  let clearArmed = false
  let clearTimer: ReturnType<typeof setTimeout> | undefined
  let offSettings: (() => void) | null = null
  // M161: the site filter state — undefined = all sites.
  let siteId: string | undefined = undefined

  const close = (): void => {
    if (closed) return
    closed = true
    if (queryHandle) clearTimeout(queryHandle)
    if (clearTimer) clearTimeout(clearTimer)
    offSettings?.()
    openHandle = null
    host.remove()
    restore()
  }
  closeBtn.addEventListener('click', close)
  const onKeyDown = (ev: Event): void => {
    if ((ev as KeyboardEvent).key === 'Escape') {
      ev.stopPropagation()
      close()
    }
  }
  host.addEventListener('keydown', onKeyDown, true)

  const act = async (
    id: string,
    action:
      | 'pin'
      | 'unpin'
      | 'archive'
      | 'unarchive'
      | 'delete'
      | 'tag'
      | 'untag'
      | 'collection'
      | 'rename',
    value?: string
  ): Promise<void> => {
    const res = await rpc('library.act', { id, action, value: value ?? undefined })
    if (!res.ok) deps.notify({ kind: 'error', title: res.error.message })
    await refresh()
  }

  const refresh = async (): Promise<void> => {
    if (closed) return
    const query = search.value.trim()
    if (query !== '') {
      // M109: the ranked search path — BM25 over the runtime inverted
      // index, hybrid with the M106 embeddings when the background's
      // opt-ins allow, filters over the request shape.
      const res = await rpc('library.search', {
        query,
        view,
        tag: undefined,
        collection: undefined,
        codeLanguage: undefined,
        hasCode: hasCodeOnly || undefined,
        capturedFrom: undefined,
        capturedTo: undefined,
        siteId,
        semantic: undefined,
        limit: 200,
      })
      if (closed) return
      rows.textContent = ''
      if (!res.ok) {
        const empty = document.createElement('div')
        empty.className = 'empty'
        empty.textContent = t`Thread library is unavailable` + ' (' + res.error.code + ').'
        rows.append(empty)
        return
      }
      renderHits(res.value.hits)
      return
    }
    const res = await rpc('library.query', {
      query: search.value,
      tag: undefined,
      collection: undefined,
      view,
      siteId,
      limit: 200,
    })
    if (closed) return
    rows.textContent = ''
    if (!res.ok) {
      const empty = document.createElement('div')
      empty.className = 'empty'
      empty.textContent = t`Thread library is unavailable` + ' (' + res.error.code + ').'
      rows.append(empty)
      return
    }
    render(res.value.threads)
  }

  const render = (threads: QuerySummary[]): void => {
    rows.textContent = ''
    if (threads.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'empty'
      empty.textContent =
        search.value.trim() !== '' || view !== 'all'
          ? t`No matching threads.`
          : t`Nothing captured yet.`
      rows.append(empty)
      return
    }
    for (const thread of threads) rows.append(renderRow(thread))
  }

  const renderRow = (thread: QuerySummary): HTMLElement => {
    const row = document.createElement('div')
    row.className = 'row'
    row.dataset.thread = thread.id

    const top = document.createElement('div')
    top.className = 'row-top'
    const text = document.createElement('span')
    text.className = 'text'
    if (thread.pinned) {
      const pin = document.createElement('span')
      pin.className = 'pin'
      pin.textContent = '★ '
      text.append(pin)
    }
    text.append(document.createTextNode(thread.title === '' ? t`Untitled thread` : thread.title))
    // M161: the site badge ("site badges") — the captured adapter id is a
    // stable identifier (not locale text); absent for unknown origins and
    // M108-era records.
    if (thread.siteId) {
      const badge = document.createElement('span')
      badge.className = 'site-badge'
      badge.textContent = thread.siteId
      text.append(badge)
    }
    // M110: the provenance marker is visible, always — "always editable
    // and attributable" (the chip names the machine label; a user-edited
    // title needs no attribution).
    if (thread.titleProvenance === 'auto') {
      const prov = document.createElement('span')
      prov.className = 'prov'
      prov.textContent = t`Auto`
      text.append(prov)
    }
    const meta = document.createElement('span')
    meta.className = 'meta'
    meta.textContent = formatDate(thread.capturedAt)
    top.append(text, meta)
    row.append(top)

    // M110: the machine summary under the title (the detail line).
    if (thread.summary) {
      const summary = document.createElement('div')
      summary.className = 'summary'
      summary.textContent = thread.summary
      row.append(summary)
    }

    const meta2 = document.createElement('div')
    meta2.className = 'meta'
    const parts: string[] = [t`${String(thread.turnCount)} turns`, formatBytes(thread.sizeBytes)]
    if (thread.archived) parts.push(t`archived`)
    if (thread.collection) parts.push(thread.collection)
    meta2.textContent = parts.join(' · ')
    row.append(meta2)

    if (thread.tags.length > 0 || (thread.autoTags?.length ?? 0) > 0) {
      const tagRow = document.createElement('div')
      tagRow.className = 'meta'
      for (const tag of thread.tags) {
        const chip = document.createElement('span')
        chip.className = 'tag'
        chip.textContent = tag
        tagRow.append(chip)
      }
      // M110: the machine tags render in their own style — attributable,
      // never mixed into the user's own tag list.
      for (const tag of thread.autoTags ?? []) {
        const chip = document.createElement('span')
        chip.className = 'tag auto'
        chip.textContent = tag
        tagRow.append(chip)
      }
      row.append(tagRow)
    }

    const btns = document.createElement('div')
    btns.className = 'btns'

    const addBtn = (label: string, run: () => void, attrs: Record<string, string> = {}): void => {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.textContent = label
      for (const [k, v] of Object.entries(attrs)) btn.setAttribute(k, v)
      btn.addEventListener('click', () => void run())
      btns.append(btn)
    }

    addBtn(
      thread.pinned ? t`Unpin` : t`Pin`,
      () => void act(thread.id, thread.pinned ? 'unpin' : 'pin'),
      { 'data-act': 'pin', 'data-on': String(thread.pinned) }
    )
    addBtn(
      thread.archived ? t`Unarchive` : t`Archive`,
      () => void act(thread.id, thread.archived ? 'unarchive' : 'archive')
    )

    const tagInput = document.createElement('input')
    tagInput.type = 'text'
    tagInput.className = 'tag-input'
    tagInput.placeholder = t`Add tag…`
    tagInput.setAttribute('aria-label', t`Add tag to this thread`)
    const tagApply = document.createElement('button')
    tagApply.type = 'button'
    tagApply.textContent = t`Tag`
    const applyTag = (): void => {
      const value = tagInput.value.trim()
      if (value === '') return
      tagInput.value = ''
      void act(thread.id, 'tag', value)
    }
    tagApply.addEventListener('click', applyTag)
    tagInput.addEventListener('keydown', (ev) => {
      if ((ev as KeyboardEvent).key === 'Enter') applyTag()
    })
    btns.append(tagInput, tagApply)

    addBtn(t`Export`, () => {
      void rpc('library.export', { ids: [thread.id], format: 'markdown' }).then((res) => {
        if (res.ok) downloadPayload(res.value.payload, res.value.filename)
        else deps.notify({ kind: 'error', title: res.error.message })
      })
    })
    addBtn(t`Delete`, () => void act(thread.id, 'delete'), { 'data-act': 'delete' })

    row.append(btns)
    return row
  }

  /**
   * M109 (milestones/M109.md): "Result previews with highlighted matches
   * and jump to the page URL." The snippet line renders the bounded window
   * with <mark> over the highlight ranges; the Open action navigates to
   * the thread's captured source page.
   */
  const renderSnippet = (hit: SearchHit): HTMLElement | null => {
    if (!hit.snippet) return null
    const line = document.createElement('div')
    line.className = 'snippet'
    const ranges = [...(hit.snippet.ranges ?? [])].sort((a, b) => a.start - b.start)
    const text = hit.snippet.text
    let cursor = 0
    for (const range of ranges) {
      if (range.start < cursor || range.start >= range.end || range.end > text.length) continue
      if (range.start > cursor) {
        line.append(document.createTextNode(text.slice(cursor, range.start)))
      }
      const mark = document.createElement('mark')
      mark.textContent = text.slice(range.start, range.end)
      line.append(mark)
      cursor = range.end
    }
    if (cursor < text.length) {
      line.append(document.createTextNode(text.slice(cursor)))
    }
    return line
  }

  const renderHitRow = (hit: SearchHit): HTMLElement => {
    const row = document.createElement('div')
    row.className = 'row'
    row.dataset.thread = hit.id

    const top = document.createElement('div')
    top.className = 'row-top'
    const text = document.createElement('span')
    text.className = 'text'
    if (hit.pinned) {
      const pin = document.createElement('span')
      pin.className = 'pin'
      pin.textContent = '★ '
      text.append(pin)
    }
    text.append(document.createTextNode(hit.title === '' ? t`Untitled thread` : hit.title))
    // M161: the site badge on the hybrid path (the same stable id).
    if (hit.siteId) {
      const badge = document.createElement('span')
      badge.className = 'site-badge'
      badge.textContent = hit.siteId
      text.append(badge)
    }
    const meta = document.createElement('span')
    meta.className = 'meta'
    meta.textContent = formatDate(hit.capturedAt)
    top.append(text, meta)
    row.append(top)

    const snippet = renderSnippet(hit)
    if (snippet) row.append(snippet)

    const meta2 = document.createElement('div')
    meta2.className = 'meta'
    const parts: string[] = [t`${String(hit.turnCount)} turns`]
    if (hit.codeLanguages.length > 0) parts.push(hit.codeLanguages.join(', '))
    if (hit.archived) parts.push(t`archived`)
    if (hit.collection) parts.push(hit.collection)
    meta2.textContent = parts.join(' · ')
    row.append(meta2)

    if (hit.tags.length > 0) {
      const tagRow = document.createElement('div')
      tagRow.className = 'meta'
      for (const tag of hit.tags) {
        const chip = document.createElement('span')
        chip.className = 'tag'
        chip.textContent = tag
        tagRow.append(chip)
      }
      row.append(tagRow)
    }

    const btns = document.createElement('div')
    btns.className = 'btns'
    const addBtn = (label: string, run: () => void, attrs: Record<string, string> = {}): void => {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.textContent = label
      for (const [k, v] of Object.entries(attrs)) btn.setAttribute(k, v)
      btn.addEventListener('click', () => void run())
      btns.append(btn)
    }
    addBtn(hit.pinned ? t`Unpin` : t`Pin`, () => void act(hit.id, hit.pinned ? 'unpin' : 'pin'), {
      'data-act': 'pin',
      'data-on': String(hit.pinned),
    })
    addBtn(
      hit.archived ? t`Unarchive` : t`Archive`,
      () => void act(hit.id, hit.archived ? 'unarchive' : 'archive')
    )
    if (hit.sourceUrl) {
      addBtn(t`Open source page`, () => {
        window.open(hit.sourceUrl ?? '', '_blank', 'noopener,noreferrer')
      })
    }
    addBtn(t`Delete`, () => void act(hit.id, 'delete'), { 'data-act': 'delete' })
    row.append(btns)
    return row
  }

  const renderHits = (hits: SearchHit[]): void => {
    rows.textContent = ''
    if (hits.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'empty'
      empty.textContent = t`No matching threads.`
      rows.append(empty)
      return
    }
    for (const hit of hits) rows.append(renderHitRow(hit))
  }

  captureBtn.addEventListener('click', () => {
    void captureCurrentThread(deps.adapter).then((outcome) => {
      if (!outcome.ok) {
        deps.notify({ kind: 'error', title: t`Capture failed`, detail: outcome.refused })
        return
      }
      if ((outcome.duplicates ?? 0) > 0 && !outcome.addedId) {
        deps.notify({ kind: 'info', title: t`Already in the library — duplicate skipped.` })
      } else {
        deps.notify({
          kind: 'success',
          title: t`Thread saved to the library`,
          detail: outcome.addedTitle,
        })
        announce(t`Thread captured`)
      }
      void refresh()
    })
  })

  importBtn.addEventListener('click', () => {
    importFile.click()
  })
  importFile.addEventListener('change', () => {
    const file = importFile.files?.[0]
    if (!file) return
    void file.text().then(async (payload) => {
      const res = await rpc('library.import', { payload })
      if (!res.ok) {
        deps.notify({ kind: 'error', title: t`Import failed`, detail: res.error.message })
        return
      }
      if (!res.value.ok) {
        deps.notify({
          kind: 'error',
          title: t`Import refused`,
          detail: res.value.reason ?? 'unknown schema',
        })
        return
      }
      deps.notify({
        kind: 'success',
        title:
          t`Imported ${String(res.value.added)} thread(s)` +
          ((res.value.duplicates ?? 0) > 0
            ? ' · ' + t`${String(res.value.duplicates)} duplicate(s) skipped`
            : ''),
      })
      importFile.value = ''
      await refresh()
    })
  })

  const exportAll = (format: 'json' | 'markdown'): void => {
    void rpc('library.export', { ids: undefined, format }).then((res) => {
      if (res.ok) downloadPayload(res.value.payload, res.value.filename)
      else deps.notify({ kind: 'error', title: res.error.message })
    })
  }
  exportJsonBtn.addEventListener('click', () => exportAll('json'))
  exportMdBtn.addEventListener('click', () => exportAll('markdown'))

  // M110: the panel's explicit generate action — re-invoke the bounded
  // batch route until the queue reports complete (the embeddings.reembed
  // loop shape), then refresh and report the per-task counts.
  autoLabelBtn.addEventListener('click', () => {
    void (async () => {
      autoLabelBtn.disabled = true
      try {
        let titled = 0
        let summarized = 0
        let tagged = 0
        let complete = false
        let failure: string | null = null
        for (let round = 0; round < 50; round++) {
          const res = await rpc('library.autolabel', { limit: undefined })
          if (!res.ok) {
            failure = res.error.message
            break
          }
          if (!res.value.ok) {
            failure = res.value.reason ?? 'unknown'
            break
          }
          titled += res.value.titled
          summarized += res.value.summarized
          tagged += res.value.tagged
          complete = res.value.complete
          if (complete) break
        }
        if (failure !== null) {
          deps.notify({ kind: 'error', title: t`Auto-label failed`, detail: failure })
          return
        }
        deps.notify({
          kind: 'success',
          title: complete
            ? t`Auto-labels generated`
            : t`Auto-label queue stopped early — run it again to continue.`,
          detail: t`${String(titled)} titles · ${String(summarized)} summaries · ${String(tagged)} tag sets`,
        })
        await refresh()
      } finally {
        autoLabelBtn.disabled = false
      }
    })()
  })

  // Destructive clear-all asks twice (the options page's confirm pattern).
  clearBtn.addEventListener('click', () => {
    if (!clearArmed) {
      clearArmed = true
      clearBtn.textContent = t`Click again to clear everything`
      clearTimer = setTimeout(() => {
        clearArmed = false
        clearBtn.textContent = t`Clear all`
      }, 4000)
      return
    }
    clearArmed = false
    if (clearTimer) clearTimeout(clearTimer)
    clearBtn.textContent = t`Clear all`
    void rpc('library.clear', {}).then(async (res) => {
      if (res.ok) {
        deps.notify({ kind: 'success', title: t`Library cleared — everything removed.` })
        announce(t`Library cleared`)
      } else {
        deps.notify({ kind: 'error', title: res.error.message })
      }
      await refresh()
    })
  })

  for (const btn of viewButtons) {
    btn.addEventListener('click', () => {
      view = (btn.dataset.view as LibraryView) ?? 'all'
      for (const other of viewButtons) {
        const active = other === btn
        other.setAttribute('aria-pressed', String(active))
        other.setAttribute('data-active', String(active))
      }
      void refresh()
    })
  }

  codeChip.addEventListener('click', () => {
    hasCodeOnly = !hasCodeOnly
    codeChip.setAttribute('aria-pressed', String(hasCodeOnly))
    codeChip.setAttribute('data-active', String(hasCodeOnly))
    void refresh()
  })

  // M161: the site filter — '' means all sites (the query carries no
  // siteId dimension at all, the same contract the search filters use).
  siteFilter.addEventListener('change', () => {
    siteId = siteFilter.value === '' ? undefined : siteFilter.value
    void refresh()
  })

  search.addEventListener('input', () => {
    if (queryHandle) clearTimeout(queryHandle)
    queryHandle = setTimeout(() => void refresh(), 150)
  })

  void refresh()
  search.focus()

  // Live settings: flipping the opt-in off closes the panel immediately.
  offSettings = subscribeToSettings(() => {
    if (!getSettingsSnapshot().library.enabled) close()
  })

  const handle: ThreadLibraryPanelHandle = { close: () => close() }
  openHandle = handle
  return handle
}
