/**
 * personalization — the M138 personalization surface (manager + panel).
 *
 *   M138 (milestones/M138.md): "Learn local preferences (formatting,
 *   language, verbosity) from user edits and accepts and apply as visible,
 *   removable soft instructions."
 *
 * Scope lines pinned here (quoted verbatim):
 *   - "Preference model storing rules with evidence counts." — the pure
 *     schema is core/personalization.ts; this module binds it to the live
 *     sealed store (`vexel:personalization:v1`) and the M111 memory store.
 *   - "Suggestion UI to adopt a preference with preview." — the panel is a
 *     view-only surface (the plan + actions arrive as props, the DOM-test
 *     discipline): the offered-text extraction, the threshold-gated
 *     suggestions with the preview-equals-payload adopt, the applied rules
 *     with their memory-note linkage, and the export/import/reset.
 *   - "Application as preamble through memory (M111)." — the sync rides
 *     the M111 store: every applied preference is ONE memory note (source
 *     'user'), so the M111 editor renders it and the M111 preamble carries
 *     it. A note removed in the M111 editor DETACHES its rule (reported,
 *     never resurrected).
 *   - "Reset and export." — the JSON store round-trip (fail-closed parse)
 *     and the full reset that also removes the linked memory notes.
 *   - "No hidden behavior." — nothing applies without the explicit adopt;
 *     extraction runs ONLY over text the user pastes into the panel (no
 *     background scan); the panel renders the whole rule store.
 *
 * Privacy model (the M20/M111 discipline): preferences are user content —
 * the store rides ONE sealed envelope at rest; plaintext rules exist only
 * in memory and on the extension-internal wire. The manager owns the ports
 * (the ai-manager/memory-notes discipline); every failure answers a typed
 * degradation, never a throw.
 */
import { t } from '@lingui/core/macro'
import '../i18n'
import { saveFocus } from '@vexel/ui'
import {
  adoptPreference,
  dismissPreference,
  emptyMemoryNotesStore,
  emptyPersonalizationStore,
  extractPreferenceObservations,
  exportPersonalization,
  parseMemoryNotesJson,
  parsePersonalizationJson,
  planPreferenceMemorySync,
  planPreferenceSuggestions,
  previewPreferenceApplication,
  recordPreferenceEvidence,
  removeMemoryNotes,
  removePreference,
  resetPersonalization,
  type ExtractedPreference,
  type MemoryNotesStoreV1,
  type PersonalizationStoreV1,
  type PreferenceObservationInput,
  type PreferenceRule,
  type PreferencePreview,
} from '@vexel/core'
import { getVexelStores } from '../storage/namespaces'
import { vaultDecrypt, vaultEncrypt } from '../privacy/vault-client'
import { getSettingsSnapshot } from '../settings/store.ts'
import type { FeatureContext } from './host'

/** The DOM event any surface (rail, popup, options) can dispatch. */
export const PERSONALIZATION_OPEN_EVENT = 'vexel-personalization-open'

export type PersonalizationOutcome<T> = { ok: true; value: T } | { ok: false; reason: string }

// ---------------------------------------------------------------------------
// The ports (the sealed `vexel:personalization:v1` envelope + the M111 store)
// ---------------------------------------------------------------------------

export interface PersonalizationManagerPorts {
  /** The sealed envelope read for the rule store (null when absent). */
  load(): Promise<unknown | null>
  /** The sealed envelope write for the rule store. */
  save(raw: unknown): Promise<void>
  /** The M111 memory store read (parsed JSON, null when absent). */
  memoryLoad(): Promise<unknown | null>
  /** The M111 memory store write. */
  memorySave(raw: unknown): Promise<void>
  now?(): number
}

// ---------------------------------------------------------------------------
// The manager (ports + the pure core tables)
// ---------------------------------------------------------------------------

/**
 * The manager: every call loads the stores fresh, mutates through the
 * core tables, and seals the results — the single-source discipline (the
 * panel and the sync can never disagree about what either store holds).
 * The memory store is ONLY touched through the sync plan (application as
 * preamble through memory), never ad hoc.
 */
export function createPersonalizationManager(ports: PersonalizationManagerPorts) {
  const now = ports.now ?? (() => Date.now())

  async function loadStore(): Promise<PersonalizationStoreV1 | null> {
    try {
      const raw = await ports.load()
      if (raw === null || raw === undefined) return emptyPersonalizationStore()
      const parsed = parsePersonalizationJson(raw)
      return parsed.ok ? parsed.store : null
    } catch {
      return null
    }
  }

  async function saveStore(store: PersonalizationStoreV1): Promise<boolean> {
    try {
      await ports.save(store)
      return true
    } catch {
      return false
    }
  }

  async function loadMemory(): Promise<
    { ok: true; value: MemoryNotesStoreV1 } | { ok: false; reason: string }
  > {
    const memory = await loadMemoryStore()
    if (memory === null) return { ok: false, reason: 'memory-unavailable' }
    return { ok: true, value: memory }
  }

  async function loadMemoryStore(): Promise<MemoryNotesStoreV1 | null> {
    try {
      const raw = await ports.memoryLoad()
      if (raw === null || raw === undefined) return emptyMemoryNotesStore()
      const parsed = parseMemoryNotesJson(raw)
      return parsed.ok ? parsed.store : null
    } catch {
      return null
    }
  }

  async function saveMemory(raw: unknown): Promise<boolean> {
    try {
      await ports.memorySave(raw)
      return true
    } catch {
      return false
    }
  }

  return {
    /** The live rule store (the panel's source of truth). */
    async list(): Promise<PersonalizationOutcome<PersonalizationStoreV1>> {
      const store = await loadStore()
      if (store === null) return { ok: false, reason: 'store-unavailable' }
      return { ok: true, value: store }
    },

    /** The deterministic observations over text the user explicitly offered. */
    async extractFromText(text: string): Promise<PersonalizationOutcome<ExtractedPreference[]>> {
      return { ok: true, value: extractPreferenceObservations(text) }
    },

    /** Record one observation (the evidence tally; never auto-applies). */
    async recordObservation(
      input: PreferenceObservationInput
    ): Promise<PersonalizationOutcome<PreferenceRule>> {
      const store = await loadStore()
      if (store === null) return { ok: false, reason: 'store-unavailable' }
      try {
        const recorded = recordPreferenceEvidence(store, input, now())
        if (!(await saveStore(recorded.store))) return { ok: false, reason: 'store-unavailable' }
        return { ok: true, value: recorded.rule }
      } catch (err) {
        return { ok: false, reason: err instanceof Error ? err.message : 'invalid' }
      }
    },

    /** Extract + record in one panel action (the offered-text source). */
    async recordFromText(text: string): Promise<PersonalizationOutcome<number>> {
      const store = await loadStore()
      if (store === null) return { ok: false, reason: 'store-unavailable' }
      try {
        let next = store
        let count = 0
        for (const observation of extractPreferenceObservations(text)) {
          const recorded = recordPreferenceEvidence(
            next,
            {
              kind: observation.kind,
              value: observation.value,
              text: observation.text,
              source: 'edit',
            },
            now()
          )
          next = recorded.store
          count += 1
        }
        if (!(await saveStore(next))) return { ok: false, reason: 'store-unavailable' }
        return { ok: true, value: count }
      } catch (err) {
        return { ok: false, reason: err instanceof Error ? err.message : 'invalid' }
      }
    },

    /**
     * The sync: apply the adopted rules THROUGH the M111 store. The memory
     * notes land first (a rule never claims applied without its note), the
     * rule store second; a memory failure refuses the whole sync so the
     * two stores can never disagree.
     */
    async sync(): Promise<
      PersonalizationOutcome<{ notes: number; detached: string[]; linked: string[] }>
    > {
      const store = await loadStore()
      if (store === null) return { ok: false, reason: 'store-unavailable' }
      const memory = await loadMemory()
      if (!memory.ok) return { ok: false, reason: memory.reason }
      const plan = planPreferenceMemorySync(store, memory.value, now())
      if (plan.notes.length > 0) {
        const notes = { ...memory.value.notes }
        for (const note of plan.notes) notes[note.id] = note
        if (!(await saveMemory({ schema: memory.value.schema, notes }))) {
          return { ok: false, reason: 'memory-unavailable' }
        }
      }
      if (!(await saveStore(plan.store))) return { ok: false, reason: 'store-unavailable' }
      return {
        ok: true,
        value: { notes: plan.notes.length, detached: plan.detached, linked: plan.linked },
      }
    },

    /** Adoption: the ONLY path to applied — adopt, then sync immediately. */
    async adopt(id: string): Promise<PersonalizationOutcome<PreferenceRule>> {
      const store = await loadStore()
      if (store === null) return { ok: false, reason: 'store-unavailable' }
      try {
        const adopted = adoptPreference(store, id, now())
        const memory = await loadMemory()
        if (!memory.ok) return { ok: false, reason: memory.reason }
        const plan = planPreferenceMemorySync(adopted.store, memory.value, now())
        if (plan.notes.length > 0) {
          const notes = { ...memory.value.notes }
          for (const note of plan.notes) notes[note.id] = note
          if (!(await saveMemory({ schema: memory.value.schema, notes }))) {
            return { ok: false, reason: 'memory-unavailable' }
          }
        }
        if (!(await saveStore(plan.store))) return { ok: false, reason: 'store-unavailable' }
        const rule = plan.store.rules[id]
        if (rule === undefined) return { ok: false, reason: 'invalid' }
        return { ok: true, value: rule }
      } catch (err) {
        return { ok: false, reason: err instanceof Error ? err.message : 'invalid' }
      }
    },

    /** Dismiss a suggestion (the rule never re-suggests; evidence keeps counting). */
    async dismiss(id: string): Promise<PersonalizationOutcome<PreferenceRule>> {
      const store = await loadStore()
      if (store === null) return { ok: false, reason: 'store-unavailable' }
      try {
        const dismissed = dismissPreference(store, id, now())
        if (!(await saveStore(dismissed.store))) return { ok: false, reason: 'store-unavailable' }
        return { ok: true, value: dismissed.rule }
      } catch (err) {
        return { ok: false, reason: err instanceof Error ? err.message : 'invalid' }
      }
    },

    /** Remove a rule AND its linked memory note (removable from here too). */
    async remove(id: string): Promise<PersonalizationOutcome<number>> {
      const store = await loadStore()
      if (store === null) return { ok: false, reason: 'store-unavailable' }
      try {
        const removed = removePreference(store, id, now())
        if (removed.memoryNoteIds.length > 0) {
          const memory = await loadMemory()
          if (memory.ok) {
            const pruned = removeMemoryNotes(memory.value, removed.memoryNoteIds)
            if (!(await saveMemory(pruned))) return { ok: false, reason: 'memory-unavailable' }
          }
        }
        if (!(await saveStore(removed.store))) return { ok: false, reason: 'store-unavailable' }
        return { ok: true, value: removed.memoryNoteIds.length }
      } catch (err) {
        return { ok: false, reason: err instanceof Error ? err.message : 'invalid' }
      }
    },

    /** Reset: the empty rule store AND the linked memory notes removed. */
    async reset(): Promise<PersonalizationOutcome<number>> {
      const store = await loadStore()
      if (store === null) return { ok: false, reason: 'store-unavailable' }
      const noteIds = Object.values(store.rules)
        .filter((rule) => rule.memoryNoteId !== undefined)
        .map((rule) => rule.memoryNoteId as string)
      if (noteIds.length > 0) {
        const memory = await loadMemory()
        if (memory.ok) {
          const pruned = removeMemoryNotes(memory.value, noteIds)
          if (!(await saveMemory(pruned))) return { ok: false, reason: 'memory-unavailable' }
        }
      }
      if (!(await saveStore(resetPersonalization(store)))) {
        return { ok: false, reason: 'store-unavailable' }
      }
      return { ok: true, value: noteIds.length }
    },

    /** The export contract (the store JSON — the import path re-parses it). */
    async exportJson(): Promise<PersonalizationOutcome<string>> {
      const store = await loadStore()
      if (store === null) return { ok: false, reason: 'store-unavailable' }
      return { ok: true, value: JSON.stringify(exportPersonalization(store, now()), null, 2) }
    },

    /** The import contract: fail-closed parse, then replace the store. */
    async importJson(raw: string): Promise<PersonalizationOutcome<number>> {
      let parsed: unknown
      try {
        parsed = JSON.parse(raw)
      } catch {
        return { ok: false, reason: 'invalid-json' }
      }
      const checked = parsePersonalizationJson(parsed)
      if (!checked.ok) return { ok: false, reason: checked.reason }
      if (!(await saveStore(checked.store))) return { ok: false, reason: 'store-unavailable' }
      return { ok: true, value: Object.keys(checked.store.rules).length }
    },
  }
}

// ---------------------------------------------------------------------------
// The store ports (the sealed envelopes over the offscreen vault)
// ---------------------------------------------------------------------------

/** The real ports: the M138 sealed envelope + the M111 sealed envelope. */
export function personalizationPorts(): PersonalizationManagerPorts {
  const store = getVexelStores().personalization.rules
  const memory = getVexelStores().memory.notes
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
    async memoryLoad() {
      const res = await memory.get()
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
    async memorySave(raw: unknown) {
      const enc = await vaultEncrypt(JSON.stringify(raw))
      if (enc === null) throw new Error('vault-seal-unavailable')
      await memory.set({ enc, updatedAt: Date.now() })
    },
  }
}

let sharedManager: ReturnType<typeof createPersonalizationManager> | null = null

/** The background/page shared manager (one store, one seal discipline). */
export function getPersonalizationManager(): ReturnType<typeof createPersonalizationManager> {
  sharedManager ??= createPersonalizationManager(personalizationPorts())
  return sharedManager
}

// ---------------------------------------------------------------------------
// The panel (view-only: plan + actions as props)
// ---------------------------------------------------------------------------

export interface PersonalizationPanelActions {
  onExtract(text: string): void
  onAdopt(id: string): void
  onDismiss(id: string): void
  onRemove(id: string): void
  onReset(): void
  onExport(): void
  onImport(raw: string): void
}

export interface PersonalizationPanelDeps {
  rules: readonly PreferenceRule[]
  previews: Readonly<Record<string, PreferencePreview>>
  /** The export payload to surface in the import box (null = nothing pending). */
  exportJson: string | null
  actions: PersonalizationPanelActions
  onClose?: () => void
}

export interface PersonalizationPanelHandle {
  close(): void
  refresh(deps: PersonalizationPanelDeps): void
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
textarea, input[type="search"] { width: 100%; padding: 6px 10px; border-radius: 8px; border: 1px solid rgba(0,0,0,.2); font-size: 13px; }
textarea { min-height: 56px; resize: vertical; }
.list { overflow-y: auto; display: flex; flex-direction: column; gap: 6px; min-height: 48px; }
.rule { display: flex; gap: 8px; align-items: flex-start; padding: 6px 8px; border-radius: 8px; background: rgba(0,0,0,.04); font-size: 13px; flex-wrap: wrap; }
.rule .text { flex: 1 1 100%; word-break: break-word; }
.badge { font-size: 11px; padding: 1px 6px; border-radius: 999px; background: rgba(0,0,0,.08); white-space: nowrap; }
.preview { flex: 1 1 100%; font-size: 12px; background: rgba(0,0,0,.04); padding: 6px 8px; border-radius: 8px; white-space: pre-wrap; }
button { cursor: pointer; border-radius: 8px; border: 1px solid rgba(0,0,0,.2); background: transparent; padding: 5px 10px; font-size: 12px; }
button.primary { background: rgba(0,0,0,.75); color: #fff; border-color: transparent; }
button.danger { color: #b00; }
.count { font-size: 12px; opacity: .7; }
.section-title { font-size: 12px; font-weight: 600; opacity: .75; margin: 4px 0 0; }
`

let openHandle: PersonalizationPanelHandle | null = null

/** The open panel handle (null when closed) — the one-instance rule. */
export function getOpenPersonalization(): PersonalizationPanelHandle | null {
  return openHandle
}

/** Close the panel if open (idempotent). */
export function closePersonalization(): void {
  openHandle?.close()
}

/**
 * Open the personalization panel. View-only: the plan (rules, previews)
 * and the actions arrive as props, so the DOM test drives the exact bytes
 * with stub actions and the init wiring below stays thin.
 */
export function openPersonalizationPanel(
  deps: PersonalizationPanelDeps
): PersonalizationPanelHandle {
  closePersonalization()
  const restore = saveFocus(document)

  const host = el('vexel-personalization', { 'data-vexel-ui': 'true' })
  const shadow = host.attachShadow({ mode: 'open' })
  const style = el('style')
  style.textContent = PANEL_CSS
  const overlay = el('div', { class: 'overlay' })
  const panel = el('div', {
    class: 'panel',
    role: 'dialog',
    'aria-label': t`Personalization`,
  })

  const head = el('div', { class: 'row' })
  const title = el('h2')
  title.textContent = t`Personalization`
  const closeBtn = el<HTMLButtonElement>('button', {
    type: 'button',
    class: 'close',
    'aria-label': t`Close personalization`,
  })
  closeBtn.textContent = '×'
  head.append(title, closeBtn)

  const extractBox = el<HTMLTextAreaElement>('textarea', {
    'aria-label': t`Thread text to analyze`,
    placeholder: t`Paste text you wrote to extract preference observations…`,
  })
  const extractBtn = el<HTMLButtonElement>('button', { type: 'button' })
  extractBtn.textContent = t`Extract preferences`

  const extractTitle = el('p', { class: 'section-title' })
  extractTitle.textContent = t`Suggestions (nothing applies without Adopt)`
  const suggestList = el('div', {
    class: 'list',
    role: 'list',
    'aria-label': t`Suggested preferences`,
  })

  const appliedTitle = el('p', { class: 'section-title' })
  appliedTitle.textContent = t`Applied (each preference is one memory note)`
  const appliedList = el('div', {
    class: 'list',
    role: 'list',
    'aria-label': t`Applied preferences`,
  })

  const allTitle = el('p', { class: 'section-title' })
  allTitle.textContent = t`All rules (evidence and status)`
  const allList = el('div', { class: 'list', role: 'list', 'aria-label': t`All preference rules` })

  const importBox = el<HTMLTextAreaElement>('textarea', {
    'aria-label': t`Import JSON`,
    placeholder: t`Paste an exported preferences JSON…`,
  })
  const importBtn = el<HTMLButtonElement>('button', { type: 'button' })
  importBtn.textContent = t`Import`

  const actions = el('div', { class: 'row' })
  const exportBtn = el<HTMLButtonElement>('button', { type: 'button' })
  exportBtn.textContent = t`Export`
  const resetBtn = el<HTMLButtonElement>('button', { type: 'button', class: 'danger' })
  resetBtn.textContent = t`Reset preferences`
  actions.append(exportBtn, resetBtn)

  const status = el('span', { class: 'count', role: 'status' })

  panel.append(
    head,
    extractBox,
    extractBtn,
    extractTitle,
    suggestList,
    appliedTitle,
    appliedList,
    allTitle,
    allList,
    importBox,
    importBtn,
    actions,
    status
  )
  overlay.append(panel)
  shadow.append(style, overlay)

  let current: PersonalizationPanelDeps = deps

  const KIND_LABEL: Record<string, string> = {
    formatting: t`formatting`,
    language: t`language`,
    verbosity: t`verbosity`,
  }

  function ruleRow(rule: PreferenceRule, mode: 'suggest' | 'applied' | 'all'): HTMLElement {
    const row = el('div', { class: 'rule', role: 'listitem' })
    const kind = el('span', { class: 'badge' })
    kind.textContent = KIND_LABEL[rule.kind] ?? rule.kind
    const value = el('span', { class: 'badge' })
    value.textContent = rule.value
    const count = el('span', { class: 'badge' })
    count.textContent = t`evidence` + ' ' + String(rule.evidence.count)
    row.append(kind, value, count)
    if (mode === 'all') {
      const statusBadge = el('span', { class: 'badge' })
      statusBadge.textContent = rule.status
      row.append(statusBadge)
    }
    if (mode === 'applied') {
      const note = el('span', { class: 'badge' })
      note.textContent =
        rule.memoryNoteId !== undefined ? t`applied via memory note` : t`not applied`
      row.append(note)
    }
    const text = el('span', { class: 'text' })
    text.textContent = rule.text
    row.append(text)
    if (mode === 'suggest') {
      const preview = current.previews[rule.id]
      if (preview !== undefined) {
        const box = el('div', {
          class: 'preview',
          role: 'region',
          'aria-label': t`Application preview`,
        })
        box.textContent =
          t`Will attach as memory note:` +
          ' ' +
          preview.text +
          ' (' +
          String(preview.tokenCost) +
          ' tok)'
        row.append(box)
      }
      const adoptBtn = el<HTMLButtonElement>('button', {
        type: 'button',
        class: 'primary',
        'aria-label': t`Adopt preference`,
      })
      adoptBtn.textContent = t`Adopt`
      adoptBtn.addEventListener('click', () => current.actions.onAdopt(rule.id))
      const dismissBtn = el<HTMLButtonElement>('button', {
        type: 'button',
        'aria-label': t`Dismiss preference`,
      })
      dismissBtn.textContent = t`Dismiss`
      dismissBtn.addEventListener('click', () => current.actions.onDismiss(rule.id))
      row.append(adoptBtn, dismissBtn)
    }
    if (mode === 'applied') {
      const removeBtn = el<HTMLButtonElement>('button', {
        type: 'button',
        class: 'danger',
        'aria-label': t`Remove preference`,
      })
      removeBtn.textContent = t`Remove`
      removeBtn.addEventListener('click', () => current.actions.onRemove(rule.id))
      row.append(removeBtn)
    }
    return row
  }

  function render(): void {
    const suggested = planPreferenceSuggestions({
      schema: 'vexel.personalization/v1',
      rules: Object.fromEntries(current.rules.map((rule) => [rule.id, rule])),
    })
    suggestList.textContent = ''
    for (const rule of suggested) suggestList.append(ruleRow(rule, 'suggest'))
    if (suggested.length === 0) {
      const empty = el('span', { class: 'count' })
      empty.textContent = t`No suggestions — evidence below the threshold.`
      suggestList.append(empty)
    }
    appliedList.textContent = ''
    const applied = current.rules.filter((rule) => rule.status === 'adopted')
    for (const rule of applied) appliedList.append(ruleRow(rule, 'applied'))
    if (applied.length === 0) {
      const empty = el('span', { class: 'count' })
      empty.textContent = t`Nothing applied yet.`
      appliedList.append(empty)
    }
    allList.textContent = ''
    for (const rule of current.rules) allList.append(ruleRow(rule, 'all'))
    if (current.rules.length === 0) {
      const empty = el('span', { class: 'count' })
      empty.textContent = t`No rules yet — paste text above to extract observations.`
      allList.append(empty)
    }
    if (current.exportJson !== null) {
      importBox.value = current.exportJson
      importBox.setAttribute('aria-label', t`Import JSON (exported payload filled in)`)
    }
    status.textContent = t`Rules:` + ' ' + String(current.rules.length)
  }

  extractBtn.addEventListener('click', () => {
    current.actions.onExtract(extractBox.value)
  })
  importBtn.addEventListener('click', () => {
    current.actions.onImport(importBox.value)
  })
  exportBtn.addEventListener('click', () => {
    current.actions.onExport()
  })
  resetBtn.addEventListener('click', () => {
    current.actions.onReset()
  })

  const onKey = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') handle.close()
  }
  document.addEventListener('keydown', onKey)

  const handle: PersonalizationPanelHandle = {
    close() {
      document.removeEventListener('keydown', onKey)
      host.remove()
      restore()
      if (openHandle === handle) openHandle = null
      deps.onClose?.()
    },
    refresh(next: PersonalizationPanelDeps) {
      current = next
      render()
    },
  }
  openHandle = handle
  render()
  document.body.append(host)
  extractBox.focus()
  return handle
}

// ---------------------------------------------------------------------------
// The feature init (the M6 kill switch gates the listener)
// ---------------------------------------------------------------------------

/**
 * Register the M138 surface: the open event plus the panel wiring. The
 * kill switch is read live at every open — a disabled feature answers the
 * event with nothing. The ports are injectable (the DOM-test discipline):
 * the default wires the real sealed-envelope manager.
 */
export function initPersonalization(
  ctx: FeatureContext,
  ports: {
    manager?: ReturnType<typeof createPersonalizationManager>
    enabled?: () => boolean
  } = {}
): () => void {
  const manager = ports.manager ?? getPersonalizationManager()
  const enabled = ports.enabled ?? (() => getSettingsSnapshot().features.personalization === true)

  let current: PersonalizationPanelDeps | null = null
  let pendingExport: string | null = null

  async function depsWith(): Promise<PersonalizationPanelDeps | null> {
    const listed = await manager.list()
    if (!listed.ok) return null
    const previews: Record<string, PreferencePreview> = {}
    for (const rule of planPreferenceSuggestions(listed.value)) {
      previews[rule.id] = previewPreferenceApplication(rule)
    }
    return {
      rules: Object.values(listed.value.rules),
      previews,
      exportJson: pendingExport,
      actions: current?.actions ?? (undefined as unknown as PersonalizationPanelActions),
    }
  }

  async function refresh(): Promise<void> {
    if (current === null) return
    const next = await depsWith()
    if (next === null) return
    current = next
    getOpenPersonalization()?.refresh(current)
  }

  const onOpen = (): void => {
    if (!enabled()) return
    void (async () => {
      // The open reconcile: the sync re-derives the memory linkage (a note
      // removed in the M111 editor detaches its rule here — reported, never
      // resurrected) before the panel renders. A failed sync degrades to
      // rendering the store as-is.
      const synced = await manager.sync()
      if (!synced.ok) ctx.log.warn('personalization', 'sync degraded: ' + synced.reason)
      const initial = await depsWith()
      if (initial === null) {
        ctx.log.warn('personalization', 'store unavailable at open')
        return
      }
      current = {
        ...initial,
        actions: {
          onExtract: (text) =>
            void (async () => {
              const recorded = await manager.recordFromText(text)
              ctx.log.info(
                'personalization',
                'extracted observations: ' + String(recorded.ok ? recorded.value : 0)
              )
              await refresh()
            })(),
          onAdopt: (id) =>
            void (async () => {
              const outcome = await manager.adopt(id)
              if (!outcome.ok) ctx.log.warn('personalization', 'adopt failed: ' + outcome.reason)
              await refresh()
            })(),
          onDismiss: (id) =>
            void (async () => {
              await manager.dismiss(id)
              await refresh()
            })(),
          onRemove: (id) =>
            void (async () => {
              await manager.remove(id)
              await refresh()
            })(),
          onReset: () =>
            void (async () => {
              await manager.reset()
              await refresh()
            })(),
          onExport: () =>
            void (async () => {
              const exported = await manager.exportJson()
              if (!exported.ok) return
              // The export lands in the panel's import box (visible,
              // user-copyable) — the preview-equals-payload discipline.
              pendingExport = exported.value
              await refresh()
            })(),
          onImport: (raw) =>
            void (async () => {
              const imported = await manager.importJson(raw)
              if (!imported.ok) ctx.log.warn('personalization', 'import failed: ' + imported.reason)
              await refresh()
            })(),
        },
      }
      const handle = openPersonalizationPanel(current)
      handle.refresh(current)
    })()
  }

  document.addEventListener(PERSONALIZATION_OPEN_EVENT, onOpen)
  return () => document.removeEventListener(PERSONALIZATION_OPEN_EVENT, onOpen)
}

/** The settings gate helper the registry uses (the M6 kill switch). */
export function personalizationEnabled(): boolean {
  return getSettingsSnapshot().features.personalization === true
}
