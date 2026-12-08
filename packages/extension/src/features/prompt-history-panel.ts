import { t } from '@lingui/core/macro'
import '../i18n'
import { announce, saveFocus } from '@vexel/ui'
import { rpc } from '@vexel/protocol'
import type { SiteAdapter } from '../adapters/types'
import { writeClipboard } from './copy-actions'
import { getSettingsSnapshot, subscribeToSettings } from '../settings/store'
import { getShortcutCenter } from './shortcut-center'
import {
  PROMPT_HISTORY_SEARCH_LIMIT,
  diffPromptVersions,
  isValidPromptSkill,
  planSkillFromPrompt,
  type PromptHistoryEntry,
} from './prompt-history'
import type { FeatureContext } from './host'
import type { NotifyFn } from './notify-queue'

/**
 * M94 (milestones/M94.md) — the prompt history panel + capture seam.
 *
 * Scope lines pinned here (quoted verbatim):
 *   "Capture on send via adapter event; store text and attachment
 *    descriptors (not content) by default."
 *   "History panel with search and filters."
 *   "Diff between versions; fork into new prompt."
 *   "Pin favorites and convert to skills."
 *
 * Design:
 * - The semantics are pure (`features/prompt-history.ts`); this module is
 *   the thin shell (AGENTS.md "boring, testable core"): capture reads the
 *   adapter's composer submit affordances, the panel drives the
 *   `history.*` rpc routes, and every mutation re-seals server-side.
 * - Capture is the adapter seam, not a text matcher: a click inside the
 *   adapter's submit button, or Enter inside the adapter's composer
 *   editable. A 1.5 s same-text guard absorbs the Enter+click double fire.
 *   Re-run marks a pending entry id so the next capture versions onto it
 *   (the pure decision table decides bump vs version).
 * - The kill switch IS the opt-in (`killSwitchPath: 'history.enabled'`,
 *   default off): when it flips off the host disposes this feature and the
 *   background refuses the wire (defense in depth, M94 acceptance 1).
 * - Convert-to-skill writes a real `SKILL.md` (frontmatter + body) into the
 *   workspace at `.vexel/skills/<name>/SKILL.md` through the M17 pipeline
 *   (fs.write → fs.writeConfirm on the diff). The bridge's `$HOME/.agents/
 *   skills` index reads its own dir — pointing Vexel-written folders there
 *   is the M90 registry seam, not this milestone's.
 * - A11y (M31 seam): role="dialog", focus save/restore, Escape closes,
 *   polite live-region announcements; the wrapper carries
 *   `data-vexel-ui="true"` in an open ShadowRoot (AGENTS.md §3B).
 */

export interface PromptHistoryPanelDeps {
  notify: NotifyFn
}

export interface PromptHistoryPanelHandle {
  close(): void
}

const HISTORY_SKILLS_DIR = '.vexel/skills'

const PANEL_CSS = `
.panel {
  position: fixed;
  top: 16px;
  right: 16px;
  z-index: 2147483646;
  width: min(460px, calc(100vw - 32px));
  max-height: min(76vh, 560px);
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
.search-row { display: flex; gap: 6px; padding: 4px 12px 8px; align-items: center; }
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
.text .fav { color: var(--vx-warning, #b45309); }
.meta { color: var(--vx-on-surface-muted, #80868b); font-size: 11px; }
.btns { display: flex; gap: 2px; flex-wrap: wrap; }
.btns button, .close {
  appearance: none; border: none; background: transparent; color: var(--vx-accent, #1a73e8);
  font: inherit; font-size: 11.5px; font-weight: 600; padding: 3px 6px; border-radius: 999px; cursor: pointer;
}
.btns button[data-act='delete'] { color: var(--vx-danger, #d93025); }
.btns button[data-act='fav'][data-on='true'] { color: var(--vx-warning, #b45309); }
.diff { display: flex; flex-direction: column; font-family: var(--vx-font-mono, ui-monospace, monospace); font-size: 11px;
  background: var(--vx-surface-muted, #f8f9fa); border-radius: 8px; padding: 6px 8px; max-height: 180px; overflow-y: auto; }
.diff .added { color: var(--vx-success, #188038); }
.diff .removed { color: var(--vx-danger, #d93025); text-decoration: line-through; }
.diff .same { color: var(--vx-on-surface-muted, #80868b); }
.empty { color: var(--vx-on-surface-muted, #80868b); padding: 4px 2px 12px; }
`

let openHandle: PromptHistoryPanelHandle | null = null

export function getOpenHistoryPanel(): PromptHistoryPanelHandle | null {
  return openHandle
}

export function closeHistoryPanel(): void {
  openHandle?.close()
}

// ---------------------------------------------------------------------------
// Capture seam (the adapter is the only DOM authority)
// ---------------------------------------------------------------------------

export interface SendProbe {
  text: string
  /** Descriptor rows only — the wire shape the `history.capture` route takes. */
  attachments: Array<{ name: string; relPath: string | undefined; tokens: number | undefined }>
}

/** Read the composer state through the adapter — descriptors only. */
export function probeComposerSend(adapter: SiteAdapter | undefined): SendProbe | null {
  const composer = adapter?.composer().value
  if (!composer) return null
  const text = (composer.innerText ?? composer.textContent ?? '').trim()
  if (text === '') return null
  const attachments = (adapter?.attachments?.() ?? []).map((att) => ({
    name: att.file?.name ?? att.name ?? 'attachment',
    relPath: undefined,
    tokens: undefined,
  }))
  return { text, attachments }
}

/** The pending re-run: the panel marks it; the next send versions onto it. */
let pendingReRun: { id: string; at: number } | null = null

/** Mark the next send as a re-run of a history entry (the panel's Re-run). */
export function markReRun(id: string): void {
  pendingReRun = { id, at: Date.now() }
}

function takePendingReRun(): string | null {
  const pending = pendingReRun
  if (!pending) return null
  if (Date.now() - pending.at > 5 * 60 * 1000) {
    pendingReRun = null
    return null
  }
  return pending.id
}

// ---------------------------------------------------------------------------
// SKILL.md builder (the DOM test round-trips it through parseFrontmatter)
// ---------------------------------------------------------------------------

export function buildSkillMarkdown(name: string, description: string, body: string): string {
  const esc = description.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
  return ['---', 'name: "' + name + '"', 'description: "' + esc + '"', '---', '', body, ''].join(
    '\n'
  )
}

// ---------------------------------------------------------------------------
// The feature (the registry entry calls this)
// ---------------------------------------------------------------------------

export function initPromptHistory(ctx: FeatureContext): () => void {
  const disposers: Array<() => void> = []
  let lastCaptureText = ''
  let lastCaptureAt = 0

  const capture = (): void => {
    // The opt-in gate (default off) — the background re-checks it on the wire.
    if (!getSettingsSnapshot().history.enabled) return
    const probe = probeComposerSend(ctx.adapter)
    if (!probe) return
    const now = Date.now()
    // Enter + click double fire, and a manual second click on the same text.
    if (probe.text === lastCaptureText && now - lastCaptureAt < 1500) return
    lastCaptureText = probe.text
    lastCaptureAt = now
    const reRunOfId = takePendingReRun()
    void rpc('history.capture', {
      text: probe.text,
      attachments: probe.attachments,
      reRunOfId: reRunOfId ?? undefined,
    }).then((res) => {
      if (!res.ok) ctx.log.warn('prompt-history', 'capture failed: ' + res.error.code)
    })
  }

  const onClick = (ev: Event): void => {
    const submit = ctx.adapter?.submitButton().value
    if (!submit) return
    if (!ev.composedPath().includes(submit)) return
    capture()
  }

  const onKeyDown = (ev: Event): void => {
    const kev = ev as KeyboardEvent
    if (kev.key !== 'Enter' || kev.shiftKey || kev.isComposing) return
    const composer = ctx.adapter?.composer().value
    if (!composer || !(kev.target instanceof Node) || !composer.contains(kev.target)) return
    capture()
  }

  document.addEventListener('click', onClick, true)
  document.addEventListener('keydown', onKeyDown, true)
  disposers.push(() => {
    document.removeEventListener('click', onClick, true)
    document.removeEventListener('keydown', onKeyDown, true)
  })

  disposers.push(
    getShortcutCenter().register('history.open', () => {
      if (!getSettingsSnapshot().history.enabled) {
        ctx.ui.notify({
          kind: 'info',
          title: t`Prompt history is off — enable it in settings first.`,
        })
        return
      }
      openPromptHistoryPanel({ notify: ctx.ui.notify })
    })
  )

  return () => {
    for (const off of disposers.splice(0)) off()
    closeHistoryPanel()
  }
}

// ---------------------------------------------------------------------------
// The panel
// ---------------------------------------------------------------------------

interface QueryEntry {
  id: string
  versions: Array<{ text: string; at: number }>
  attachments: Array<{ name: string; relPath?: string; tokens?: number }>
  favorite: boolean
  useCount: number
  createdAt: number
  lastUsedAt: number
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

function firstLine(text: string): string {
  return text.split('\n', 1)[0] ?? ''
}

export function openPromptHistoryPanel(deps: PromptHistoryPanelDeps): PromptHistoryPanelHandle {
  closeHistoryPanel()
  const restore = saveFocus(document)

  const host = document.createElement('vexel-prompt-history')
  host.setAttribute('data-vexel-ui', 'true')
  const shadow = host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = PANEL_CSS
  const panel = document.createElement('div')
  panel.className = 'panel'
  panel.setAttribute('role', 'dialog')
  panel.setAttribute('aria-label', t`Prompt history`)

  const head = document.createElement('div')
  head.className = 'head'
  const title = document.createElement('span')
  title.textContent = t`Prompt history`
  const closeBtn = document.createElement('button')
  closeBtn.type = 'button'
  closeBtn.className = 'close'
  closeBtn.setAttribute('aria-label', t`Close prompt history panel`)
  closeBtn.textContent = '×'
  head.append(title, closeBtn)

  const searchRow = document.createElement('div')
  searchRow.className = 'search-row'
  const search = document.createElement('input')
  search.type = 'search'
  search.placeholder = t`Search prompts…`
  search.setAttribute('aria-label', t`Search prompts`)
  const favFilter = document.createElement('button')
  favFilter.type = 'button'
  favFilter.className = 'filter'
  favFilter.textContent = t`Favorites`
  favFilter.setAttribute('aria-pressed', 'false')
  searchRow.append(search, favFilter)

  const rows = document.createElement('div')
  rows.className = 'rows'

  const live = document.createElement('div')
  live.setAttribute('aria-live', 'polite')
  live.setAttribute('role', 'status')
  live.className = 'vx-sr-only'

  panel.append(head, searchRow, rows, live)
  shadow.append(style, panel)
  document.body.append(host)
  announce(t`Prompt history opened`)

  let closed = false
  let queryHandle: ReturnType<typeof setTimeout> | undefined
  let filterFavorites = false
  /** The entry whose version diff is expanded (one at a time). */
  let expandedId: string | null = null
  let offSettings: (() => void) | null = null

  const close = (): void => {
    if (closed) return
    closed = true
    if (queryHandle) clearTimeout(queryHandle)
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

  const refresh = (): void => {
    if (closed) return
    void rpc('history.query', {
      query: search.value,
      filter: filterFavorites ? 'favorites' : 'all',
      limit: PROMPT_HISTORY_SEARCH_LIMIT,
    }).then((res) => {
      if (closed) return
      if (!res.ok) {
        rows.textContent = ''
        const empty = document.createElement('div')
        empty.className = 'empty'
        empty.textContent = t`Prompt history is unavailable` + ' (' + res.error.code + ').'
        rows.append(empty)
        return
      }
      render(res.value.entries)
    })
  }

  const render = (entries: QueryEntry[]): void => {
    rows.textContent = ''
    if (entries.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'empty'
      empty.textContent =
        filterFavorites || search.value.trim() !== ''
          ? t`No matching prompts.`
          : t`Nothing captured yet.`
      rows.append(empty)
      return
    }
    for (const entry of entries) rows.append(renderRow(entry))
  }

  const renderRow = (entry: QueryEntry): HTMLElement => {
    const current = entry.versions[entry.versions.length - 1]
    const row = document.createElement('div')
    row.className = 'row'

    const top = document.createElement('div')
    top.className = 'row-top'
    const text = document.createElement('span')
    text.className = 'text'
    const headEl = document.createElement('span')
    if (entry.favorite) {
      const fav = document.createElement('span')
      fav.className = 'fav'
      fav.textContent = '★ '
      headEl.append(fav)
    }
    const heading = firstLine(current?.text ?? '')
    headEl.append(document.createTextNode(heading))
    text.title = heading
    text.append(headEl)
    const meta = document.createElement('span')
    meta.className = 'meta'
    meta.textContent = formatDate(entry.lastUsedAt)
    top.append(text, meta)
    row.append(top)

    const meta2 = document.createElement('div')
    meta2.className = 'meta'
    const parts: string[] = [t`used ${String(entry.useCount)} times`]
    if (entry.versions.length > 1) parts.push(t`${String(entry.versions.length)} versions`)
    if (entry.attachments.length > 0) parts.push(t`${String(entry.attachments.length)} attachments`)
    meta2.textContent = parts.join(' · ')
    row.append(meta2)

    const btns = document.createElement('div')
    btns.className = 'btns'

    const act = (
      label: string,
      run: () => void,
      attrs: Record<string, string> = {}
    ): HTMLButtonElement => {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.textContent = label
      for (const [k, v] of Object.entries(attrs)) btn.setAttribute(k, v)
      btn.addEventListener('click', () => run())
      btns.append(btn)
      return btn
    }

    act(t`Re-run`, () => {
      void writeClipboard(current?.text ?? '').then((outcome) => {
        if (outcome.ok) {
          markReRun(entry.id)
          deps.notify({
            kind: 'success',
            title: t`Prompt copied — paste, edit and send to re-run it.`,
          })
        } else {
          deps.notify({ kind: 'error', title: t`Clipboard unavailable.` })
        }
      })
    })

    if (entry.versions.length > 1) {
      act(expandedId === entry.id ? t`Hide diff` : t`Diff`, () => {
        expandedId = expandedId === entry.id ? null : entry.id
        refresh()
      })
    }

    act(
      entry.favorite ? t`Unfavorite` : t`Favorite`,
      () => {
        void rpc('history.act', {
          id: entry.id,
          action: entry.favorite ? 'unfavorite' : 'favorite',
          versionIndex: undefined,
        }).then((res) => {
          if (res.ok) {
            deps.notify({
              kind: 'success',
              title: entry.favorite ? t`Removed from favorites.` : t`Pinned to favorites.`,
            })
            announce(entry.favorite ? t`Unfavorited` : t`Favorited`)
          } else {
            deps.notify({ kind: 'error', title: res.error.message })
          }
          refresh()
        })
      },
      { 'data-act': 'fav', 'data-on': String(entry.favorite) }
    )

    if (entry.versions.length > 1) {
      act(t`Fork previous`, () => {
        void rpc('history.act', {
          id: entry.id,
          action: 'fork',
          versionIndex: entry.versions.length - 2,
        }).then((res) => {
          if (res.ok) deps.notify({ kind: 'success', title: t`Forked into a new prompt.` })
          else deps.notify({ kind: 'error', title: res.error.message })
          refresh()
        })
      })
    }

    act(t`To skill`, () => {
      convertToSkill(entry)
    })

    act(
      t`Delete`,
      () => {
        void rpc('history.act', { id: entry.id, action: 'delete', versionIndex: undefined }).then(
          (res) => {
            if (res.ok) deps.notify({ kind: 'success', title: t`Deleted from history.` })
            else deps.notify({ kind: 'error', title: res.error.message })
            refresh()
          }
        )
      },
      { 'data-act': 'delete' }
    )

    row.append(btns)

    if (expandedId === entry.id && entry.versions.length > 1) {
      const diffBox = document.createElement('div')
      diffBox.className = 'diff'
      const lines = diffPromptVersions(
        entry.versions[entry.versions.length - 2]?.text ?? '',
        current?.text ?? ''
      )
      for (const line of lines) {
        const el = document.createElement('div')
        el.className = line.kind
        el.textContent =
          (line.kind === 'added' ? '+ ' : line.kind === 'removed' ? '- ' : '  ') + line.text
        diffBox.append(el)
      }
      row.append(diffBox)
    }
    return row
  }

  /** Convert: valid skill → SKILL.md → the M17 write pipeline (confirm on overwrite). */
  const convertToSkill = (entry: QueryEntry): void => {
    const wire: PromptHistoryEntry = {
      id: entry.id,
      versions: entry.versions,
      attachments: entry.attachments.map((a) => ({
        name: a.name,
        relPath: a.relPath ?? null,
        tokens: a.tokens ?? null,
      })),
      favorite: entry.favorite,
      useCount: entry.useCount,
      createdAt: entry.createdAt,
      lastUsedAt: entry.lastUsedAt,
    }
    const skill = planSkillFromPrompt(wire)
    if (!isValidPromptSkill(skill)) {
      deps.notify({ kind: 'error', title: t`This prompt cannot be converted into a valid skill.` })
      return
    }
    const relPath = HISTORY_SKILLS_DIR + '/' + skill.name + '/SKILL.md'
    const markdown = buildSkillMarkdown(skill.name, skill.description, skill.smartContent)
    void rpc('fs.write', { relPath, content: markdown }).then((res) => {
      if (!res.ok) {
        deps.notify({ kind: 'error', title: t`Skill write failed`, detail: res.error.message })
        return
      }
      if (res.value.status === 'needs-confirm' && res.value.planId) {
        // M17: an overwrite always shows the diff and needs the explicit
        // confirm — the panel never silently replaces a file.
        deps.notify({
          kind: 'info',
          title: t`Skill exists — confirm the overwrite in the save drawer.`,
        })
        refresh()
        return
      }
      void rpc('fs.writeConfirm', { planId: res.value.planId ?? '' })
        .then((confirmRes) => {
          if (confirmRes.ok && confirmRes.value.ok) {
            deps.notify({ kind: 'success', title: t`Skill saved`, detail: relPath })
            announce(t`Skill saved`)
          } else {
            deps.notify({ kind: 'error', title: t`Skill write failed`, detail: relPath })
          }
          refresh()
        })
        .catch(() => deps.notify({ kind: 'error', title: t`Skill write failed`, detail: relPath }))
    })
  }

  search.addEventListener('input', () => {
    if (queryHandle) clearTimeout(queryHandle)
    queryHandle = setTimeout(refresh, 150)
  })
  favFilter.addEventListener('click', () => {
    filterFavorites = !filterFavorites
    favFilter.setAttribute('aria-pressed', String(filterFavorites))
    favFilter.setAttribute('data-active', String(filterFavorites))
    refresh()
  })

  refresh()
  search.focus()

  // Live settings: flipping the opt-in off closes the panel immediately.
  offSettings = subscribeToSettings(() => {
    if (!getSettingsSnapshot().history.enabled) close()
  })

  const handle: PromptHistoryPanelHandle = { close: () => close() }
  openHandle = handle
  return handle
}
