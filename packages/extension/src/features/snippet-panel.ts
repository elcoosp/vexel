/**
 * snippet-panel — the M127 snippet-library panel (the DOM layer).
 *
 *   M127 (milestones/M127.md): "Save code blocks and prompt fragments into
 *   a tagged library and insert them via `/snippet` with variables."
 *
 * Scope lines pinned here (quoted verbatim):
 *   - "Save from toolbar/thread" — the panel's save surface lists THIS
 *     thread's code blocks (the M49 response model over the adapter — the
 *     same M122 seam) with one-click saves; the code toolbar carries its
 *     own save action (the toolbar-core dep). Every write is an explicit
 *     save; the background re-checks the kill switch and dedupes
 *     ("Duplicates flagged." — the panel surfaces the duplicate verdict).
 *   - "Search and preview in palette." — the palette rides the pure
 *     snippetSkillItems projection (the M34 skills source merges the
 *     /snippet rows with local content); the panel here is the manage
 *     surface: the scored search, the variable preview and the exactness
 *     tools.
 *   - "Variable placeholders via the template engine." — the panel renders
 *     the extracted {{variable}} names as inputs and expands only when
 *     every variable has a value (the pure all-or-nothing rule — a partial
 *     payload is never emitted; "Insert preserves exact content." for the
 *     unexpanded path).
 *   - "Sync via export/import and optional workspace folder." — the JSON
 *     bundle round-trip (fail-closed parse) rides the snippets.export /
 *     snippets.import routes; the workspace-folder mirror stays an export
 *     of the same bundle (the M16/M21 write paths are the fs-host's, not
 *     this panel's).
 *
 * The panel is a registered feature (`snippets`, the M6 kill switch
 * `features.snippets`, default on): the M60 rail header's Snippets button
 * dispatches `vexel-snippets-open` and the feature listens — a disabled
 * feature has no listener, so the button is an honest no-op. The card is
 * a Shadow-DOM custom element stamped `data-vexel-ui="true"` (AGENTS.md
 * §3B). The store at rest is the ONE sealed envelope (the M108
 * discipline) — the panel only ever holds the plaintext on the wire.
 */
import { t } from '@lingui/core/macro'
import '../i18n'
import { announce, saveFocus } from '@vexel/ui'
import { rpc } from '@vexel/protocol'
import type { SiteAdapter } from '../adapters/types'
import { getSettingsSnapshot } from '../settings/store.ts'
import type { FeatureContext } from './host'
import type { NotifyFn } from './notify-queue'
import { UI_FONT_SANS, UI_RADII } from './ui-tokens'
import {
  expandSnippet,
  searchSnippets,
  snippetVariables,
  type SnippetKind,
  type SnippetV1,
} from './snippet-library.ts'

const CARD_CSS = `
:host { all: initial; }
.card {
  position: fixed; top: 60px; right: 16px; z-index: 2147483645;
  width: min(430px, calc(100vw - 32px)); max-height: min(72vh, 560px);
  display: flex; flex-direction: column; overflow: hidden;
  background: var(--vx-surface, #fff); color: var(--vx-on-surface, #1f1f1f);
  border: 1px solid var(--vx-border, #dadce0); border-radius: ${UI_RADII.card};
  box-shadow: var(--vx-shadow-floating, 0 12px 32px rgba(15, 23, 42, 0.14));
  font-family: ${UI_FONT_SANS}; font-size: 12.5px;
}
.head { display: flex; align-items: center; justify-content: space-between; padding: 10px 12px 6px; font-weight: 600; }
.close { appearance: none; border: none; background: transparent; color: var(--vx-on-surface-muted, #5f6368); font-size: 15px; cursor: pointer; padding: 2px 6px; border-radius: 999px; }
.close:hover, .close:focus-visible { background: var(--vx-surface-hover, #f1f3f4); }
.close:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--vx-accent-soft, rgba(26, 115, 232, 0.4)); }
.toolbar { display: flex; gap: 6px; padding: 0 12px 8px; align-items: center; }
.search { flex: 1; min-width: 0; height: 28px; padding: 0 8px; border-radius: 999px; border: 1px solid var(--vx-border, #dadce0); font: inherit; font-size: 12px; }
.search:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--vx-accent-soft, rgba(26, 115, 232, 0.4)); }
.filter { appearance: none; border: 1px solid var(--vx-border, #dadce0); border-radius: 999px; font: inherit; font-size: 11px; height: 28px; background: var(--vx-surface, #fff); color: var(--vx-on-surface, #1f1f1f); padding: 0 6px; }
.body { overflow-y: auto; padding: 0 12px 12px; display: flex; flex-direction: column; gap: 6px; }
.row { border: 1px solid var(--vx-border-subtle, #eceff1); border-radius: 10px; padding: 8px 10px; display: flex; flex-direction: column; gap: 5px; }
.rtitle { display: flex; align-items: center; gap: 6px; font-weight: 600; }
.badge { flex-shrink: 0; font-size: 9px; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; color: var(--vx-on-surface-muted, #80868b); border: 1px solid var(--vx-border-subtle, #eceff1); border-radius: 999px; padding: 1px 6px; }
.preview { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; white-space: pre-wrap; word-break: break-word; color: var(--vx-on-surface-muted, #5f6368); max-height: 64px; overflow: hidden; }
.vars { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; color: var(--vx-on-surface-muted, #80868b); font-size: 11px; }
.vars input { font: inherit; font-size: 11px; width: 110px; padding: 2px 6px; border: 1px solid var(--vx-border, #dadce0); border-radius: 6px; }
.vars input:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--vx-accent-soft, rgba(26, 115, 232, 0.4)); }
.actions { display: flex; flex-wrap: wrap; gap: 4px; }
.actions button {
  appearance: none; border: 1px solid var(--vx-border, #dadce0); background: var(--vx-surface, #fff);
  color: var(--vx-accent, #1a73e8); font: inherit; font-size: 11px; font-weight: 600;
  padding: 3px 8px; border-radius: 999px; cursor: pointer;
}
.actions button[data-act='delete'] { color: var(--vx-danger, #d93025); }
.actions button:hover, .actions button:focus-visible { background: var(--vx-surface-hover, #f1f3f4); }
.actions button:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--vx-accent-soft, rgba(26, 115, 232, 0.4)); }
.tag-input { font: inherit; font-size: 11px; width: 110px; padding: 2px 6px; border: 1px solid var(--vx-border, #dadce0); border-radius: 6px; }
.tag-input:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--vx-accent-soft, rgba(26, 115, 232, 0.4)); }
.saverow { display: flex; align-items: center; gap: 6px; border-top: 1px dashed var(--vx-border, #dadce0); padding: 8px 0 0; }
.saverow .stitle { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--vx-on-surface-muted, #80868b); font-size: 11px; }
.empty { color: var(--vx-on-surface-muted, #80868b); }
.foot { display: flex; gap: 6px; align-items: center; padding: 8px 12px; border-top: 1px solid var(--vx-border-subtle, #eceff1); color: var(--vx-on-surface-muted, #80868b); font-size: 10.5px; }
.foot button { appearance: none; border: 1px solid var(--vx-border, #dadce0); background: transparent; color: var(--vx-accent, #1a73e8); font: inherit; font-size: 11px; font-weight: 600; padding: 2px 8px; border-radius: 999px; cursor: pointer; }
.foot button:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--vx-accent-soft, rgba(26, 115, 232, 0.4)); }
.foot .spacer { flex: 1; }
`

let openPanelHandle: SnippetPanelHandle | null = null

export interface SnippetPanelDeps {
  adapter?: SiteAdapter
  notify: NotifyFn
  /**
   * The insert seam (the M34 inserter over the current composer; null →
   * the panel degrades to the clipboard fallback). Injected so the DOM
   * suite can stub it.
   */
  insert?: (content: string) => 'inserted' | 'copied'
  /** The clipboard seam (tests stub it; production uses navigator). */
  clipboard?: { writeText(text: string): void | Promise<void> }
  /** Prebuilt code-block save candidates (the DOM suite's seam). */
  threadCodeBlocks?: readonly { label: string; content: string; language: string | null }[]
}

export interface SnippetPanelHandle {
  close: () => void
}

export function getOpenSnippetPanel(): SnippetPanelHandle | null {
  return openPanelHandle
}

export function closeSnippetPanel(): void {
  openPanelHandle?.close()
}

/** The adapter's code blocks (the thread-side save candidates). */
export function threadCodeBlocks(adapter: SiteAdapter | undefined): {
  label: string
  content: string
  language: string | null
}[] {
  const model = adapter?.responseModel?.()
  if (!model) return []
  const out: { label: string; content: string; language: string | null }[] = []
  for (const [ordinal, turn] of model.turns.entries()) {
    for (const block of turn.blocks) {
      if (block.kind === 'code' && block.text.trim() !== '') {
        out.push({
          label:
            t`Answer ${String(ordinal + 1)}` +
            ' · ' +
            (block.language ?? t`code`) +
            ' · ' +
            block.text.split('\n', 1)[0]!.slice(0, 40),
          content: block.text,
          language: block.language ?? null,
        })
      }
    }
  }
  return out
}

const FALLBACK_CLIPBOARD = {
  writeText: (text: string) => navigator.clipboard?.writeText(text),
}

/** The capture-time source URL (a content script always has one; tests may not). */
function safeSourceUrl(): string | null {
  try {
    return typeof location === 'undefined' ? null : location.href
  } catch {
    return null
  }
}

export function openSnippetPanel(deps: SnippetPanelDeps): SnippetPanelHandle {
  closeSnippetPanel()
  const restore = saveFocus(document)
  const clipboard = deps.clipboard ?? FALLBACK_CLIPBOARD

  const host = document.createElement('vexel-snippets')
  host.setAttribute('data-vexel-ui', 'true')
  const shadow = host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = CARD_CSS
  const card = document.createElement('div')
  card.className = 'card'
  card.setAttribute('role', 'dialog')
  card.setAttribute('aria-label', t`Snippet library`)

  const head = document.createElement('div')
  head.className = 'head'
  const title = document.createElement('span')
  title.textContent = t`Snippet library`
  const closeBtn = document.createElement('button')
  closeBtn.type = 'button'
  closeBtn.className = 'close'
  closeBtn.setAttribute('aria-label', t`Close snippet panel`)
  closeBtn.textContent = '×'
  head.append(title, closeBtn)

  const toolbar = document.createElement('div')
  toolbar.className = 'toolbar'
  const search = document.createElement('input')
  search.type = 'search'
  search.className = 'search'
  search.placeholder = t`Search snippets`
  const kindFilter = document.createElement('select')
  kindFilter.className = 'filter'
  kindFilter.setAttribute('aria-label', t`Snippet kind filter`)
  for (const [value, label] of [
    ['all', t`All kinds`],
    ['code', t`Code`],
    ['prompt', t`Prompts`],
  ] as const) {
    const option = document.createElement('option')
    option.value = value
    option.textContent = label
    kindFilter.append(option)
  }
  toolbar.append(search, kindFilter)

  const body = document.createElement('div')
  body.className = 'body'

  const foot = document.createElement('div')
  foot.className = 'foot'
  const exportBtn = document.createElement('button')
  exportBtn.type = 'button'
  exportBtn.textContent = t`Export JSON`
  const importBtn = document.createElement('button')
  importBtn.type = 'button'
  importBtn.textContent = t`Import JSON`
  const importInput = document.createElement('input')
  importInput.type = 'file'
  importInput.accept = 'application/json'
  importInput.hidden = true
  const spacer = document.createElement('span')
  spacer.className = 'spacer'
  const note = document.createElement('span')
  note.textContent = t`Stored sealed on this device only.`
  foot.append(exportBtn, importBtn, importInput, spacer, note)

  card.append(head, toolbar, body, foot)
  shadow.append(style, card)
  document.body.append(host)
  announce(t`Snippet library opened`)

  let closed = false
  let snippets: SnippetV1[] = []
  let query = ''
  let kind: 'all' | SnippetKind = 'all'

  const close = (): void => {
    if (closed) return
    closed = true
    host.remove()
    restore()
    openPanelHandle = null
  }
  const handle: SnippetPanelHandle = { close }
  openPanelHandle = handle
  closeBtn.addEventListener('click', close)
  host.addEventListener('keydown', (ev) => {
    if ((ev as KeyboardEvent).key === 'Escape') {
      ev.stopPropagation()
      close()
    }
  })

  const notifyDuplicate = (existingId: string): void => {
    deps.notify({
      kind: 'warning',
      title: t`Duplicate snippet — already stored (${String(existingId)})`,
    })
  }

  const saveContent = async (
    content: string,
    kindToSave: SnippetKind,
    language: string | null
  ): Promise<void> => {
    const res = await rpc('snippets.save', {
      content,
      kind: kindToSave,
      language,
      title: undefined,
      tags: undefined,
      sourceUrl: safeSourceUrl(),
      force: undefined,
    })
    if (closed) return
    if (!res.ok) {
      deps.notify({ kind: 'error', title: t`Snippet save refused — check the size caps.` })
      return
    }
    if (res.value.duplicateOf !== undefined) {
      notifyDuplicate(res.value.duplicateOf)
      return
    }
    deps.notify({ kind: 'success', title: t`Snippet saved to the library.` })
    void load()
  }

  const load = async (): Promise<void> => {
    const res = await rpc('snippets.query', {})
    if (closed) return
    snippets = res.ok ? (res.value.snippets as SnippetV1[]) : []
    render()
  }

  const insertPayload = async (snippet: SnippetV1, text: string): Promise<void> => {
    const outcome = deps.insert?.(text) ?? 'copied'
    if (outcome === 'copied') {
      try {
        await clipboard.writeText(text)
        deps.notify({ kind: 'info', title: t`Snippet copied — no composer found.` })
      } catch {
        deps.notify({ kind: 'warning', title: t`Clipboard unavailable — select and copy instead.` })
        return
      }
    }
    void rpc('snippets.act', { id: snippet.id, action: 'use', value: undefined })
    void load()
  }

  const render = (): void => {
    body.replaceChildren()
    const kindPool = kind === 'all' ? snippets : snippets.filter((s) => s.kind === kind)
    const pool = searchSnippets(kindPool, query)
    if (pool.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'empty'
      empty.textContent =
        snippets.length === 0
          ? t`No snippets yet — save one from the code toolbar or below.`
          : t`No snippet matches this search.`
      body.append(empty)
    }
    for (const snippet of pool) {
      const row = document.createElement('div')
      row.className = 'row'
      const headEl = document.createElement('div')
      headEl.className = 'rtitle'
      const kindBadge = document.createElement('span')
      kindBadge.className = 'badge'
      kindBadge.textContent = snippet.kind === 'code' ? (snippet.language ?? t`code`) : t`prompt`
      headEl.append(kindBadge, document.createTextNode(snippet.title))
      const preview = document.createElement('div')
      preview.className = 'preview'
      preview.textContent = snippet.content.slice(0, 300)
      row.append(headEl, preview)

      const vars = snippetVariables(snippet.content)
      if (vars.length > 0) {
        const varsEl = document.createElement('div')
        varsEl.className = 'vars'
        const label = document.createElement('span')
        label.textContent = t`Variables:`
        varsEl.append(label)
        const inputs = new Map<string, HTMLInputElement>()
        for (const name of vars) {
          const input = document.createElement('input')
          input.placeholder = name
          input.setAttribute('aria-label', t`Value for ${String(name)}`)
          inputs.set(name, input)
          varsEl.append(input)
        }
        const expandInsert = document.createElement('button')
        expandInsert.type = 'button'
        expandInsert.textContent = t`Insert expanded`
        expandInsert.addEventListener('click', () => {
          const values: Record<string, string> = {}
          for (const [name, input] of inputs) values[name] = input.value
          const res = expandSnippet(snippet.content, values)
          if (!res.ok) {
            deps.notify({
              kind: 'warning',
              title:
                t`Missing variables: ${String(res.missing.join(', '))}` +
                ' — ' +
                t`expansion is all-or-nothing.`,
            })
            return
          }
          void insertPayload(snippet, res.text)
        })
        varsEl.append(expandInsert)
        row.append(varsEl)
      }

      const actions = document.createElement('div')
      actions.className = 'actions'
      const mkAction = (
        action: string,
        label: string,
        onClick: () => void,
        ariaLabel?: string
      ): void => {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.dataset.act = action
        btn.textContent = label
        if (ariaLabel) btn.setAttribute('aria-label', ariaLabel)
        btn.addEventListener('click', onClick)
        actions.append(btn)
      }
      mkAction('insert', t`Insert`, () => void insertPayload(snippet, snippet.content))
      mkAction('copy', t`Copy`, () => {
        void clipboard.writeText(snippet.content)
        void rpc('snippets.act', { id: snippet.id, action: 'use', value: undefined })
        deps.notify({ kind: 'success', title: t`Snippet copied verbatim.` })
      })
      // The tag flow is an INLINE input (content scripts cannot call
      // window.prompt — and the M31 keyboard path needs focusable controls).
      mkAction('tag', t`Tag…`, () => {
        const input = document.createElement('input')
        input.className = 'tag-input'
        input.placeholder = t`tag name`
        input.setAttribute('aria-label', t`New tag for ${String(snippet.title)}`)
        const save = document.createElement('button')
        save.type = 'button'
        save.dataset.act = 'tag-save'
        save.textContent = t`Add`
        save.addEventListener('click', () => {
          const tag = input.value
          if (tag.trim() !== '') {
            void rpc('snippets.act', { id: snippet.id, action: 'tag', value: tag }).then(load)
          }
          input.remove()
          save.remove()
          cancel.remove()
        })
        const cancel = document.createElement('button')
        cancel.type = 'button'
        cancel.dataset.act = 'tag-cancel'
        cancel.textContent = t`Cancel`
        cancel.addEventListener('click', () => {
          input.remove()
          save.remove()
          cancel.remove()
        })
        actions.append(input, save, cancel)
        input.focus()
      })
      mkAction(
        'delete',
        t`Delete`,
        () =>
          void rpc('snippets.act', { id: snippet.id, action: 'delete', value: undefined }).then(
            load
          )
      )
      row.append(actions)
      body.append(row)
    }

    // The thread-side save candidates (scope: "Save from toolbar/thread").
    const candidates = deps.threadCodeBlocks ?? threadCodeBlocks(deps.adapter)
    if (candidates.length > 0) {
      const headEl = document.createElement('div')
      headEl.className = 'rtitle'
      headEl.textContent = t`Save this thread's code blocks`
      body.append(headEl)
      for (const candidate of candidates) {
        const saveRow = document.createElement('div')
        saveRow.className = 'saverow'
        const label = document.createElement('span')
        label.className = 'stitle'
        label.textContent = candidate.label
        const saveBtn = document.createElement('button')
        saveBtn.type = 'button'
        saveBtn.dataset.act = 'save'
        saveBtn.textContent = t`Save snippet`
        saveBtn.addEventListener('click', () => {
          void saveContent(candidate.content, 'code', candidate.language)
        })
        saveRow.append(label, saveBtn)
        body.append(saveRow)
      }
    }
  }

  search.addEventListener('input', () => {
    query = search.value
    render()
  })
  search.addEventListener('keydown', (ev) => {
    if ((ev as KeyboardEvent).key === 'Escape' && search.value !== '') {
      search.value = ''
      query = ''
      render()
    }
  })
  kindFilter.addEventListener('change', () => {
    kind = kindFilter.value as 'all' | SnippetKind
    render()
  })

  exportBtn.addEventListener('click', async () => {
    const res = await rpc('snippets.export', {})
    if (closed || !res.ok) return
    const blob = new Blob([res.value.payload], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = res.value.filename
    a.click()
    URL.revokeObjectURL(url)
  })
  importBtn.addEventListener('click', () => importInput.click())
  importInput.addEventListener('change', async () => {
    const file = importInput.files?.[0]
    if (!file) return
    const payload = await file.text()
    const res = await rpc('snippets.import', { payload })
    if (closed) return
    if (!res.ok) {
      deps.notify({ kind: 'error', title: t`Import refused — unknown or corrupt bundle.` })
      return
    }
    deps.notify({
      kind: 'success',
      title:
        t`Imported ${String(res.value.added)} snippet(s)` +
        ' · ' +
        t`${String(res.value.duplicates)} duplicate(s) flagged`,
    })
    void load()
  })

  // The first paint happens synchronously (the store answers arrive on the
  // wire a tick later — the panel must never open empty-by-race).
  render()
  void load()

  return handle
}

// ---------------------------------------------------------------------------
// The feature init (the M6 registry entry listens for the rail's event)
// ---------------------------------------------------------------------------

/** The rail header dispatches this; the registered feature listens. */
export const SNIPPETS_OPEN_EVENT = 'vexel-snippets-open'

export function initSnippets(ctx: FeatureContext): () => void {
  const onOpen = (): void => {
    // The kill switch is checked live (the M6 dispose contract): a
    // disabled feature answers the event with nothing.
    if (!getSettingsSnapshot().features.snippets) return
    openSnippetPanel({
      adapter: ctx.adapter,
      notify: ctx.ui.notify,
      insert: (content) => {
        // The M34 inserter's exact-content path: the composer exists →
        // inline append; missing → the panel's clipboard fallback.
        const composer =
          ctx.adapter?.composer().value ??
          document.querySelector<HTMLElement>('textarea, [contenteditable="true"]')
        if (composer === null) return 'copied'
        if (composer instanceof HTMLTextAreaElement) {
          composer.value = composer.value === '' ? content : composer.value + '\n\n' + content
          composer.dispatchEvent(new Event('input', { bubbles: true }))
        } else {
          composer.focus()
          document.execCommand('insertText', false, content)
        }
        return 'inserted'
      },
    })
  }
  document.addEventListener(SNIPPETS_OPEN_EVENT, onOpen)
  return () => {
    document.removeEventListener(SNIPPETS_OPEN_EVENT, onOpen)
    closeSnippetPanel()
  }
}
