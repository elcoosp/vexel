/**
 * memory-notes — the M111 memory surface (manager + editor panel + attach).
 *
 *   M111 (milestones/M111.md): "Provide a transparent memory of user
 *   preferences and project facts with global/workspace scopes,
 *   viewer/editor, and suggested additions the user must approve."
 *
 * Scope lines pinned here (quoted verbatim):
 *   - "Memory item schema with source, scope, expiry and token cost." —
 *     the pure schema is core/memory-notes.ts; this module binds it to the
 *     live store.
 *   - "Editor UI with search and bulk operations." — the panel below is a
 *     view-only surface (the plan + actions arrive as props, the DOM-test
 *     discipline): search filters, checkbox bulk-remove, the suggestion
 *     section with approve/dismiss, wipe, and the budgeted preamble
 *     preview.
 *   - "Suggestion engine proposing items from threads (on-device),
 *     requiring approval." — core planMemorySuggestions over text the user
 *     explicitly offers; NOTHING lands in the store without the Approve
 *     click.
 *   - "Attachment as a compact preamble with budget control." — the
 *     preamble is DERIVED from the same store the panel renders (the
 *     visibility acceptance: "No memory item is used without being
 *     visible in the UI") and rides the M87 `vexel-template-insert` seam
 *     (user-consented, never the send button).
 *   - "Export/import and wipe." — the JSON store round-trip (fail-closed
 *     parse) and the purge table (core purgeMemoryNotes — "Wipe is
 *     complete").
 *
 * The store at rest is the ONE sealed envelope `vexel:memory-notes:v1`
 * (the M20/M108 discipline — user content): plaintext notes exist only in
 * memory and on the extension-internal wire. The manager owns the ports
 * (the ai-manager/embeddings-manager discipline); every failure answers a
 * typed degradation, never a throw.
 */
import { t } from '@lingui/core/macro'
import '../i18n'
import { saveFocus } from '@vexel/ui'
import {
  approveSuggestion,
  buildMemoryPreamble,
  createMemoryNote,
  emptyMemoryNotesStore,
  isMemoryNotesStore,
  parseMemoryNotesJson,
  planMemorySuggestions,
  purgeMemoryNotes,
  removeMemoryNotes,
  type MemoryNote,
  type MemoryNotesStoreV1,
  type MemorySuggestion,
} from '@vexel/core'
import { getVexelStores } from '../storage/namespaces'
import { vaultDecrypt, vaultEncrypt } from '../privacy/vault-client'
import { getSettingsSnapshot } from '../settings/store.ts'
import type { FeatureContext } from './host'
import { TEMPLATE_INSERT_EVENT, type TemplateInsertDetail } from './prompt-template'

/** The DOM event any surface (rail, popup, options) can dispatch. */
export const MEMORY_NOTES_OPEN_EVENT = 'vexel-memory-notes-open'

/** The preamble budget the attach action uses (the M42 estimator reads it). */
export const MEMORY_PREAMBLE_BUDGET_TOKENS = 400

// ---------------------------------------------------------------------------
// The manager (ports + the pure core tables)
// ---------------------------------------------------------------------------

export interface MemoryNotesManagerPorts {
  /** The sealed envelope read (null when the store is absent). */
  load(): Promise<unknown | null>
  /** The sealed envelope write (the seal happens here or in the port). */
  save(raw: unknown): Promise<void>
  now?(): number
}

export type MemoryNotesOutcome<T> = { ok: true; value: T } | { ok: false; reason: string }

/**
 * The manager: every call loads the store fresh, mutates through the core
 * tables, and seals the result — the single-source discipline (the panel
 * and the preamble can never disagree about what the store holds).
 */
export function createMemoryNotesManager(ports: MemoryNotesManagerPorts) {
  const now = ports.now ?? (() => Date.now())

  async function loadStore(): Promise<MemoryNotesStoreV1 | null> {
    try {
      const raw = await ports.load()
      if (raw === null || raw === undefined) return emptyMemoryNotesStore()
      const parsed = parseMemoryNotesJson(raw)
      return parsed.ok ? parsed.store : null
    } catch {
      return null
    }
  }

  async function saveStore(store: MemoryNotesStoreV1): Promise<boolean> {
    try {
      await ports.save(store)
      return true
    } catch {
      return false
    }
  }

  return {
    /** The live store (the panel's source of truth). */
    async list(): Promise<MemoryNotesOutcome<MemoryNotesStoreV1>> {
      const store = await loadStore()
      if (store === null) return { ok: false, reason: 'store-unavailable' }
      return { ok: true, value: store }
    },

    /** Add one user note (scope + expiry from the editor form). */
    async add(input: {
      text: string
      scope?: 'global' | 'workspace'
      workspaceId?: string
      expiresAt?: number | null
    }): Promise<MemoryNotesOutcome<MemoryNote>> {
      const store = await loadStore()
      if (store === null) return { ok: false, reason: 'store-unavailable' }
      try {
        const created = createMemoryNote(store, { ...input, now: now() })
        if (!(await saveStore(created.store))) return { ok: false, reason: 'store-unavailable' }
        return { ok: true, value: created.note }
      } catch (err) {
        return { ok: false, reason: err instanceof Error ? err.message : 'invalid' }
      }
    },

    /** Bulk remove by ids (the editor's checkbox operations). */
    async remove(ids: readonly string[]): Promise<MemoryNotesOutcome<number>> {
      const store = await loadStore()
      if (store === null) return { ok: false, reason: 'store-unavailable' }
      const next = removeMemoryNotes(store, ids)
      if (!(await saveStore(next))) return { ok: false, reason: 'store-unavailable' }
      return { ok: true, value: ids.length }
    },

    /** The on-device suggestions for one thread's text (never auto-applied). */
    async suggestFromThread(
      threadText: string,
      limit?: number
    ): Promise<MemoryNotesOutcome<MemorySuggestion[]>> {
      const store = await loadStore()
      if (store === null) return { ok: false, reason: 'store-unavailable' }
      return {
        ok: true,
        value: planMemorySuggestions({
          threadText,
          existing: store,
          now: now(),
          ...(limit !== undefined ? { limit } : {}),
        }),
      }
    },

    /** Approval: the ONLY path a suggestion takes into the store. */
    async approve(
      suggestion: MemorySuggestion,
      opts: { scope?: 'global' | 'workspace'; workspaceId?: string; expiresAt?: number | null }
    ): Promise<MemoryNotesOutcome<MemoryNote>> {
      const store = await loadStore()
      if (store === null) return { ok: false, reason: 'store-unavailable' }
      const approved = approveSuggestion(store, suggestion, { ...opts, now: now() })
      if (!(await saveStore(approved.store))) return { ok: false, reason: 'store-unavailable' }
      return { ok: true, value: approved.note }
    },

    /**
     * The budgeted preamble, derived from the SAME store the panel renders
     * (the visibility acceptance). `now` rides the manager clock so expiry
     * is honest at attach time.
     */
    async buildPreamble(opts: {
      budgetTokens?: number
      activeWorkspaceId?: string
    }): Promise<MemoryNotesOutcome<ReturnType<typeof buildMemoryPreamble>>> {
      const store = await loadStore()
      if (store === null) return { ok: false, reason: 'store-unavailable' }
      const preamble = buildMemoryPreamble(store, {
        budgetTokens: opts.budgetTokens ?? MEMORY_PREAMBLE_BUDGET_TOKENS,
        activeWorkspaceId: opts.activeWorkspaceId,
        now: now(),
      })
      return { ok: true, value: preamble }
    },

    /** Purge (scope filter / expired-only / full wipe). */
    async purge(opts: {
      scope?: 'global' | 'workspace'
      workspaceId?: string
      expiredOnly?: boolean
    }): Promise<MemoryNotesOutcome<number>> {
      const store = await loadStore()
      if (store === null) return { ok: false, reason: 'store-unavailable' }
      const wiped = purgeMemoryNotes(store, { ...opts, now: now() })
      if (!(await saveStore(wiped.store))) return { ok: false, reason: 'store-unavailable' }
      return { ok: true, value: wiped.removedIds.length }
    },

    /** The export contract (the store JSON — the import path re-parses it). */
    async exportJson(): Promise<MemoryNotesOutcome<string>> {
      const store = await loadStore()
      if (store === null) return { ok: false, reason: 'store-unavailable' }
      return { ok: true, value: JSON.stringify(store, null, 2) }
    },

    /** The import contract: fail-closed parse, then replace the store. */
    async importJson(raw: string): Promise<MemoryNotesOutcome<number>> {
      let parsed: unknown
      try {
        parsed = JSON.parse(raw)
      } catch {
        return { ok: false, reason: 'invalid-json' }
      }
      const checked = parseMemoryNotesJson(parsed)
      if (!checked.ok) return { ok: false, reason: checked.reason }
      if (!(await saveStore(checked.store))) return { ok: false, reason: 'store-unavailable' }
      return { ok: true, value: Object.keys(checked.store.notes).length }
    },
  }
}

// ---------------------------------------------------------------------------
// The store ports (the sealed `vexel:memory-notes:v1` envelope)
// ---------------------------------------------------------------------------

/** The real ports: the M111 sealed envelope over the offscreen vault. */
export function memoryNotesPorts(): MemoryNotesManagerPorts {
  const store = getVexelStores().memory.notes
  return {
    async load() {
      const res = await store.get()
      if (!res.ok) return null
      const { enc, updatedAt } = res.value
      if (updatedAt === 0 && enc.iv === '' && enc.ct === '') return null
      const plain = await vaultDecrypt(enc)
      if (plain === null) return null
      try {
        return JSON.parse(plain) as unknown
      } catch {
        return null
      }
    },
    async save(raw: unknown) {
      const enc = await vaultEncrypt(JSON.stringify(raw))
      // A null seal (vault unavailable) refuses the write — the store
      // never lands plaintext at rest (the M20 discipline).
      if (enc === null) throw new Error('vault-seal-unavailable')
      await store.set({ enc, updatedAt: Date.now() })
    },
  }
}

let sharedManager: ReturnType<typeof createMemoryNotesManager> | null = null

/** The background/page shared manager (one store, one seal discipline). */
export function getMemoryNotesManager(): ReturnType<typeof createMemoryNotesManager> {
  sharedManager ??= createMemoryNotesManager(memoryNotesPorts())
  return sharedManager
}

// ---------------------------------------------------------------------------
// The editor panel (view-only: plan + actions as props)
// ---------------------------------------------------------------------------

export interface MemoryNotesPanelActions {
  onRemove(ids: readonly string[]): void
  onApprove(suggestion: MemorySuggestion): void
  onDismiss(id: string): void
  onWipe(): void
  onAttach(): void
  onSuggest(threadText: string): void
}

export interface MemoryNotesPanelDeps {
  notes: readonly MemoryNote[]
  suggestions: readonly MemorySuggestion[]
  preambleText: string
  usedTokens: number
  actions: MemoryNotesPanelActions
  onClose?: () => void
}

export interface MemoryNotesPanelHandle {
  close(): void
  refresh(deps: MemoryNotesPanelDeps): void
}

function el<T extends HTMLElement = HTMLElement>(
  tag: string,
  attrs: Record<string, string> = {}
): T {
  const node = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v)
  return node as T
}

const PANEL_CSS = `
:host { all: initial; }
* { box-sizing: border-box; font-family: system-ui, sans-serif; }
.overlay { position: fixed; inset: 0; background: rgba(0,0,0,.4); display: flex; align-items: center; justify-content: center; z-index: 2147483646; }
.panel { background: var(--vexel-bg, #fff); color: var(--vexel-fg, #111); border-radius: 12px; width: min(560px, 92vw); max-height: 80vh; display: flex; flex-direction: column; padding: 16px; gap: 10px; overflow: hidden; }
.row { display: flex; align-items: center; gap: 8px; }
h2 { margin: 0; font-size: 16px; flex: 1; }
input[type="search"], textarea { width: 100%; padding: 6px 10px; border-radius: 8px; border: 1px solid rgba(0,0,0,.2); font-size: 13px; }
textarea { min-height: 44px; resize: vertical; }
.list { overflow-y: auto; display: flex; flex-direction: column; gap: 6px; min-height: 60px; }
.note { display: flex; gap: 8px; align-items: flex-start; padding: 6px 8px; border-radius: 8px; background: rgba(0,0,0,.04); font-size: 13px; }
.note .text { flex: 1; word-break: break-word; }
.badge { font-size: 11px; padding: 1px 6px; border-radius: 999px; background: rgba(0,0,0,.08); white-space: nowrap; }
.preamble { font-size: 12px; background: rgba(0,0,0,.04); padding: 8px; border-radius: 8px; white-space: pre-wrap; max-height: 120px; overflow-y: auto; }
button { cursor: pointer; border-radius: 8px; border: 1px solid rgba(0,0,0,.2); background: transparent; padding: 5px 10px; font-size: 12px; }
button.primary { background: rgba(0,0,0,.75); color: #fff; border-color: transparent; }
button.danger { color: #b00; }
.count { font-size: 12px; opacity: .7; }
.section-title { font-size: 12px; font-weight: 600; opacity: .75; margin: 4px 0 0; }
`

let openHandle: MemoryNotesPanelHandle | null = null

/** The open panel handle (null when closed) — the one-instance rule. */
export function getOpenMemoryNotes(): MemoryNotesPanelHandle | null {
  return openHandle
}

/** Close the panel if open (idempotent). */
export function closeMemoryNotes(): void {
  openHandle?.close()
}

/**
 * Open the editor panel. View-only: the plan (notes, suggestions,
 * preamble) and the actions arrive as props, so the DOM test drives the
 * exact bytes with stub actions and the init wiring below stays thin.
 */
export function openMemoryNotesPanel(deps: MemoryNotesPanelDeps): MemoryNotesPanelHandle {
  closeMemoryNotes()
  const restore = saveFocus(document)

  const host = el('vexel-memory-notes', { 'data-vexel-ui': 'true' })
  const shadow = host.attachShadow({ mode: 'open' })
  const style = el('style')
  style.textContent = PANEL_CSS
  const overlay = el('div', { class: 'overlay' })
  const panel = el('div', {
    class: 'panel',
    role: 'dialog',
    'aria-label': t`Memory notes`,
  })

  const head = el('div', { class: 'row' })
  const title = el('h2')
  title.textContent = t`Memory notes`
  const closeBtn = el<HTMLButtonElement>('button', {
    type: 'button',
    class: 'close',
    'aria-label': t`Close memory notes`,
  })
  closeBtn.textContent = '×'
  head.append(title, closeBtn)

  const search = el<HTMLInputElement>('input', {
    type: 'search',
    'aria-label': t`Search memory notes`,
    placeholder: t`Search…`,
  })

  const selectAll = el<HTMLInputElement>('input', {
    type: 'checkbox',
    'aria-label': t`Select all notes`,
  })
  const bulkRemove = el<HTMLButtonElement>('button', { type: 'button', class: 'danger' })
  bulkRemove.textContent = t`Remove selected`
  bulkRemove.disabled = true
  const headActions = el('div', { class: 'row' })
  headActions.append(selectAll, bulkRemove)

  const list = el('div', { class: 'list', role: 'list', 'aria-label': t`Memory notes list` })
  const suggestTitle = el('p', { class: 'section-title' })
  suggestTitle.textContent = t`Suggestions (nothing is stored without approval)`
  const suggestList = el('div', { class: 'list', role: 'list', 'aria-label': t`Suggested notes` })
  const suggestBox = el<HTMLTextAreaElement>('textarea', {
    'aria-label': t`Thread text to analyze`,
    placeholder: t`Paste a thread to extract preference suggestions…`,
  })
  const suggestBtn = el<HTMLButtonElement>('button', { type: 'button' })
  suggestBtn.textContent = t`Suggest from text`

  const preambleTitle = el('p', { class: 'section-title' })
  preambleTitle.textContent = t`Preamble preview`
  const preamble = el('div', {
    class: 'preamble',
    role: 'region',
    'aria-label': t`Preamble preview`,
  })
  const tokenLine = el('span', { class: 'count', role: 'status' })

  const actions = el('div', { class: 'row' })
  const attachBtn = el<HTMLButtonElement>('button', { type: 'button', class: 'primary' })
  attachBtn.textContent = t`Attach preamble`
  const wipeBtn = el<HTMLButtonElement>('button', { type: 'button', class: 'danger' })
  wipeBtn.textContent = t`Wipe all notes`
  actions.append(attachBtn, wipeBtn)

  panel.append(
    head,
    search,
    headActions,
    list,
    suggestTitle,
    suggestList,
    suggestBox,
    suggestBtn,
    preambleTitle,
    preamble,
    tokenLine,
    actions
  )
  overlay.append(panel)
  shadow.append(style, overlay)

  const selected = new Set<string>()
  let query = ''
  let current: MemoryNotesPanelDeps = deps

  function noteRow(note: MemoryNote): HTMLElement {
    const row = el('div', { class: 'note', role: 'listitem' })
    const box = el<HTMLInputElement>('input', { type: 'checkbox' })
    box.setAttribute('aria-label', t`Select note`)
    box.addEventListener('change', () => {
      if (box.checked) selected.add(note.id)
      else selected.delete(note.id)
      bulkRemove.disabled = selected.size === 0
    })
    const text = el('span', { class: 'text' })
    text.textContent = note.text
    const scope = el('span', { class: 'badge' })
    scope.textContent =
      note.scope === 'workspace' ? t`workspace` + ' ' + (note.workspaceId ?? '') : t`global`
    const cost = el('span', { class: 'badge' })
    cost.textContent = String(note.tokenCost) + ' tok'
    const expiry = el('span', { class: 'badge' })
    if (note.expiresAt !== null) expiry.textContent = t`expires`
    const removeBtn = el<HTMLButtonElement>('button', {
      type: 'button',
      class: 'danger',
      'aria-label': t`Remove note`,
    })
    removeBtn.textContent = '×'
    removeBtn.addEventListener('click', () => {
      current.actions.onRemove([note.id])
    })
    row.append(box, text, scope, cost, ...(note.expiresAt !== null ? [expiry] : []), removeBtn)
    return row
  }

  function suggestionRow(suggestion: MemorySuggestion, index: number): HTMLElement {
    const row = el('div', { class: 'note', role: 'listitem' })
    const text = el('span', { class: 'text' })
    text.textContent = suggestion.text
    const evidence = el('span', { class: 'badge' })
    evidence.textContent = t`evidence`
    evidence.title = suggestion.evidence
    const approveBtn = el<HTMLButtonElement>('button', {
      type: 'button',
      'aria-label': t`Approve suggestion`,
    })
    approveBtn.textContent = t`Approve`
    approveBtn.addEventListener('click', () => {
      current.actions.onApprove(suggestion)
    })
    const dismissBtn = el<HTMLButtonElement>('button', {
      type: 'button',
      'aria-label': t`Dismiss suggestion`,
    })
    dismissBtn.textContent = '×'
    dismissBtn.addEventListener('click', () => {
      current.actions.onDismiss('suggestion-' + String(index))
    })
    row.append(text, evidence, approveBtn, dismissBtn)
    return row
  }

  function render(): void {
    // The store is the source of truth — the panel renders it verbatim
    // (the visibility acceptance: a note the preamble could use is a note
    // this list shows).
    const q = query.trim().toLowerCase()
    const visible = current.notes.filter((n) => q === '' || n.text.toLowerCase().includes(q))
    list.textContent = ''
    for (const note of visible) list.append(noteRow(note))
    if (visible.length === 0) {
      const empty = el('span', { class: 'count' })
      empty.textContent = t`No notes yet — add one or approve a suggestion.`
      list.append(empty)
    }
    suggestList.textContent = ''
    current.suggestions.forEach((s, i) => suggestList.append(suggestionRow(s, i)))
    if (current.suggestions.length === 0) {
      const empty = el('span', { class: 'count' })
      empty.textContent = t`No suggestions pending.`
      suggestList.append(empty)
    }
    preamble.textContent =
      current.preambleText === ''
        ? t`Nothing attaches — the store is empty or nothing matches this workspace.`
        : current.preambleText
    tokenLine.textContent = t`Preamble tokens:` + ' ' + String(current.usedTokens)
    bulkRemove.disabled = selected.size === 0
  }

  search.addEventListener('input', () => {
    query = search.value
    render()
  })
  selectAll.addEventListener('change', () => {
    const q = query.trim().toLowerCase()
    const visible = current.notes.filter((n) => q === '' || n.text.toLowerCase().includes(q))
    if (selectAll.checked) {
      for (const n of visible) selected.add(n.id)
    } else {
      selected.clear()
    }
    render()
  })
  bulkRemove.addEventListener('click', () => {
    if (selected.size === 0) return
    current.actions.onRemove([...selected])
    selected.clear()
  })
  suggestBtn.addEventListener('click', () => {
    current.actions.onSuggest(suggestBox.value)
  })
  attachBtn.addEventListener('click', () => {
    current.actions.onAttach()
  })
  wipeBtn.addEventListener('click', () => {
    current.actions.onWipe()
    selected.clear()
  })

  const onKey = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') handle.close()
  }
  document.addEventListener('keydown', onKey)

  const handle: MemoryNotesPanelHandle = {
    close() {
      document.removeEventListener('keydown', onKey)
      host.remove()
      restore()
      if (openHandle === handle) openHandle = null
      deps.onClose?.()
    },
    refresh(next: MemoryNotesPanelDeps) {
      current = next
      render()
    },
  }
  openHandle = handle
  render()
  document.body.append(host)
  search.focus()
  return handle
}

// ---------------------------------------------------------------------------
// The feature init (the M6 kill switch gates the listener)
// ---------------------------------------------------------------------------

/** Init: the rail/options entry dispatches `vexel-memory-notes-open`. */
export function initMemoryNotes(ctx: FeatureContext): () => void {
  const manager = getMemoryNotesManager()

  // The panel's live plan — every action mutates the store through the
  // manager and re-renders from the SAME source (never a local copy).
  let current: MemoryNotesPanelDeps | null = null

  async function depsWith(
    suggestions?: readonly MemorySuggestion[]
  ): Promise<MemoryNotesPanelDeps | null> {
    const listed = await manager.list()
    if (!listed.ok) return null
    const preamble = await manager.buildPreamble({})
    return {
      notes: Object.values(listed.value.notes),
      suggestions: suggestions ?? current?.suggestions ?? [],
      preambleText: preamble.ok ? preamble.value.text : '',
      usedTokens: preamble.ok ? preamble.value.usedTokens : 0,
      actions: current?.actions ?? (undefined as unknown as MemoryNotesPanelActions),
    }
  }

  async function refresh(suggestions?: readonly MemorySuggestion[]): Promise<void> {
    if (current === null) return
    const next = await depsWith(suggestions)
    if (next === null) return
    current = next
    getOpenMemoryNotes()?.refresh(current)
  }

  const onOpen = (): void => {
    void (async () => {
      const initial = await depsWith([])
      if (initial === null) {
        ctx.log.warn('memory-notes', 'store unavailable at open')
        return
      }
      current = {
        ...initial,
        actions: {
          onRemove: (ids) =>
            void (async () => {
              await manager.remove(ids)
              await refresh()
            })(),
          onApprove: (suggestion) =>
            void (async () => {
              await manager.approve(suggestion, {})
              await refresh([])
            })(),
          onDismiss: () => void refresh([]),
          onWipe: () =>
            void (async () => {
              await manager.purge({})
              await refresh([])
            })(),
          onAttach: () =>
            void (async () => {
              const next = await manager.buildPreamble({})
              if (!next.ok || next.value.text === '') return
              const detail: TemplateInsertDetail = {
                source: next.value.text,
                inputs: [],
                values: {},
              }
              document.dispatchEvent(
                new CustomEvent<TemplateInsertDetail>(TEMPLATE_INSERT_EVENT, { detail })
              )
            })(),
          onSuggest: (threadText) =>
            void (async () => {
              const suggestions = await manager.suggestFromThread(threadText)
              await refresh(suggestions.ok ? suggestions.value : [])
            })(),
        },
      }
      const handle = openMemoryNotesPanel(current)
      handle.refresh(current)
    })()
  }

  document.addEventListener(MEMORY_NOTES_OPEN_EVENT, onOpen)
  return () => document.removeEventListener(MEMORY_NOTES_OPEN_EVENT, onOpen)
}

/** The settings gate helper the registry uses (the M6 kill switch). */
export function memoryNotesEnabled(): boolean {
  return getSettingsSnapshot().features.memoryNotes === true
}

/** Re-export for the panel's unit consumers (the store round-trip guard). */
export { isMemoryNotesStore }
