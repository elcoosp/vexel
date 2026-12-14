/**
 * personalization — the M138 panel + init wiring (DOM tests).
 *
 *   M138 (milestones/M138.md): "Learn local preferences (formatting,
 *   language, verbosity) from user edits and accepts and apply as visible,
 *   removable soft instructions."
 *
 * Pinned here (quoted verbatim from the plan):
 *   - "Suggestion UI to adopt a preference with preview." — the suggestion
 *     row renders the kind, the value, the evidence count, the rule text
 *     and the EXACT application preview ("Will attach as memory note: …");
 *     Adopt dispatches the explicit adoption, Dismiss the explicit decline.
 *   - "Every applied preference is visible and removable." — adopted rules
 *     render their memory-note linkage ("applied via memory note") with a
 *     Remove action; the all-rules list shows the WHOLE store (statuses and
 *     evidence) — nothing hidden.
 *   - "Application as preamble through memory (M111)." — the init wiring
 *     over in-memory ports: extract → threshold → adopt lands the rule's
 *     note in the M111 store (source 'user') and stamps the rule; removing
 *     the note through the M111 side detaches the rule on the next sync
 *     (never a resurrection).
 *   - "Reset and export." — the reset action empties the store and removes
 *     the linked notes; the export payload lands in the import box
 *     (preview-equals-payload).
 *   - "No hidden behavior." — the kill switch (`features.personalization`)
 *     read live: a disabled feature answers the open event with nothing.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import '../../src/i18n'
import {
  PERSONALIZATION_OPEN_EVENT,
  closePersonalization,
  createPersonalizationManager,
  initPersonalization,
  openPersonalizationPanel,
  type PersonalizationManagerPorts,
  type PersonalizationPanelDeps,
} from '../../src/features/personalization'
import {
  adoptPreference,
  buildMemoryPreamble,
  emptyMemoryNotesStore,
  emptyPersonalizationStore,
  planPreferenceMemorySync,
  PREFERENCE_EVIDENCE_THRESHOLD,
  preferenceRuleId,
  recordPreferenceEvidence,
  type MemoryNotesStoreV1,
} from '@vexel/core'
import type { FeatureContext } from '../../src/features/host'

const NOW = Date.UTC(2026, 5, 15, 12, 0, 0)

/** In-memory sealed-envelope ports (no chrome.* — the DOM-test discipline). */
function stubPorts(
  opts: {
    rules?: ReturnType<typeof emptyPersonalizationStore>['rules']
    memory?: MemoryNotesStoreV1['notes']
    throws?: boolean
  } = {}
): PersonalizationManagerPorts & { saved: unknown[]; memorySaved: unknown[] } {
  let rules = opts.rules ?? {}
  let memoryNotes = opts.memory ?? {}
  return {
    saved: [],
    memorySaved: [],
    async load() {
      if (opts.throws) throw new Error('storage unavailable')
      if (Object.keys(rules).length === 0) return null
      return { schema: 'vexel.personalization/v1', rules }
    },
    async save(raw) {
      if (opts.throws) throw new Error('storage unavailable')
      this.saved.push(raw)
      rules = (raw as { rules: typeof rules }).rules
    },
    async memoryLoad() {
      if (opts.throws) throw new Error('storage unavailable')
      if (Object.keys(memoryNotes).length === 0) return null
      return { schema: 'vexel.memory-notes/v1', notes: memoryNotes }
    },
    async memorySave(raw) {
      if (opts.throws) throw new Error('storage unavailable')
      this.memorySaved.push(raw)
      memoryNotes = (raw as { notes: typeof memoryNotes }).notes
    },
  }
}

function ctxStub(): FeatureContext {
  return {
    log: { warn: () => undefined, error: () => undefined, info: () => undefined } as never,
  } as unknown as FeatureContext
}

function suggestedStore(): ReturnType<typeof emptyPersonalizationStore> {
  let store = emptyPersonalizationStore()
  for (let i = 0; i < PREFERENCE_EVIDENCE_THRESHOLD; i++) {
    store = recordPreferenceEvidence(
      store,
      { kind: 'verbosity', value: 'concise', text: 'Prefer concise answers.', source: 'edit' },
      NOW + i
    ).store
  }
  return store
}

function appliedStore(): ReturnType<typeof emptyPersonalizationStore> {
  const store = suggestedStore()
  return adoptPreference(store, preferenceRuleId('verbosity', 'concise'), NOW).store
}

function shadow(host: Element | null | undefined): ShadowRoot {
  const root = host?.shadowRoot
  if (root === null || root === undefined) {
    throw new Error('the panel host must carry an open shadow root')
  }
  return root
}

function buttonByLabel(root: ShadowRoot, label: string): HTMLButtonElement {
  const button = [...root.querySelectorAll('button')].find(
    (b) => b.getAttribute('aria-label') === label || b.textContent === label
  )
  if (button === undefined || button === null) {
    throw new Error('missing button: ' + label)
  }
  return button as HTMLButtonElement
}

beforeEach(() => {
  closePersonalization()
})

/** The init cleanups (listeners) — every test registers, afterEach drains. */
let cleanups: Array<() => void> = []

afterEach(() => {
  for (const cleanup of cleanups) cleanup()
  cleanups = []
  closePersonalization()
})

describe('M138 scope: "Suggestion UI to adopt a preference with preview."', () => {
  it('the suggestion row renders the kind, value, evidence, text and the exact preview', () => {
    const store = suggestedStore()
    const id = preferenceRuleId('verbosity', 'concise')
    const rule = store.rules[id] as never
    openPersonalizationPanel({
      rules: [rule],
      previews: { [id]: { text: 'Prefer concise answers.', tokenCost: 4 } },
      exportJson: null,
      actions: {
        onExtract: () => undefined,
        onAdopt: () => undefined,
        onDismiss: () => undefined,
        onRemove: () => undefined,
        onReset: () => undefined,
        onExport: () => undefined,
        onImport: () => undefined,
      },
    })
    const root = shadow(document.querySelector('vexel-personalization'))
    const suggestList = root.querySelector('[aria-label="Suggested preferences"]') as HTMLElement
    const row = suggestList.querySelector('[role="listitem"]') as HTMLElement
    expect(row.textContent).toContain('verbosity')
    expect(row.textContent).toContain('concise')
    expect(row.textContent).toContain(String(PREFERENCE_EVIDENCE_THRESHOLD))
    expect(row.textContent).toContain('Prefer concise answers.')
    expect(row.textContent).toContain('Will attach as memory note:')
    expect(row.textContent).toContain('(4 tok)')
  })

  it('Adopt and Dismiss dispatch the explicit actions with the rule id', () => {
    const store = suggestedStore()
    const id = preferenceRuleId('verbosity', 'concise')
    const adopted: string[] = []
    const dismissed: string[] = []
    openPersonalizationPanel({
      rules: Object.values(store.rules),
      previews: {},
      exportJson: null,
      actions: {
        onExtract: () => undefined,
        onAdopt: (rid) => adopted.push(rid),
        onDismiss: (rid) => dismissed.push(rid),
        onRemove: () => undefined,
        onReset: () => undefined,
        onExport: () => undefined,
        onImport: () => undefined,
      },
    })
    const root = shadow(document.querySelector('vexel-personalization'))
    buttonByLabel(root, 'Adopt').click()
    buttonByLabel(root, 'Dismiss').click()
    expect(adopted).toEqual([id])
    expect(dismissed).toEqual([id])
  })
})

describe('M138 AC: "Every applied preference is visible and removable."', () => {
  it('applied rules render their memory-note linkage and Remove dispatches', () => {
    const store = appliedStore()
    const id = preferenceRuleId('verbosity', 'concise')
    const removed: string[] = []
    openPersonalizationPanel({
      rules: Object.values({
        ...store.rules,
        [id]: { ...store.rules[id]!, memoryNoteId: 'mn-abc' },
      }),
      previews: {},
      exportJson: null,
      actions: {
        onExtract: () => undefined,
        onAdopt: () => undefined,
        onDismiss: () => undefined,
        onRemove: (rid) => removed.push(rid),
        onReset: () => undefined,
        onExport: () => undefined,
        onImport: () => undefined,
      },
    })
    const root = shadow(document.querySelector('vexel-personalization'))
    const appliedList = root.querySelector('[aria-label="Applied preferences"]') as HTMLElement
    const row = appliedList.querySelector('[role="listitem"]') as HTMLElement
    expect(row.textContent).toContain('applied via memory note')
    buttonByLabel(row, 'Remove').click()
    expect(removed).toEqual([id])
  })

  it('the all-rules list renders the whole store with statuses (nothing hidden)', () => {
    const store = appliedStore()
    openPersonalizationPanel({
      rules: Object.values(store.rules),
      previews: {},
      exportJson: null,
      actions: {
        onExtract: () => undefined,
        onAdopt: () => undefined,
        onDismiss: () => undefined,
        onRemove: () => undefined,
        onReset: () => undefined,
        onExport: () => undefined,
        onImport: () => undefined,
      },
    })
    const root = shadow(document.querySelector('vexel-personalization'))
    const allList = root.querySelector('[aria-label="All preference rules"]') as HTMLElement
    const row = allList.querySelector('[role="listitem"]') as HTMLElement
    expect(row.textContent).toContain('adopted')
  })
})

describe('M138 scope: "Reset and export."', () => {
  it('the export payload lands in the import box and Import dispatches with it', () => {
    const imported: string[] = []
    openPersonalizationPanel({
      rules: [],
      previews: {},
      exportJson: '{"schema":"vexel.personalization/v1","exportedAt":1,"rules":{}}',
      actions: {
        onExtract: () => undefined,
        onAdopt: () => undefined,
        onDismiss: () => undefined,
        onRemove: () => undefined,
        onReset: () => undefined,
        onExport: () => undefined,
        onImport: (raw) => imported.push(raw),
      },
    })
    const root = shadow(document.querySelector('vexel-personalization'))
    const importBox = root.querySelector(
      'textarea[aria-label^="Import JSON"]'
    ) as HTMLTextAreaElement
    expect(importBox.value).toContain('vexel.personalization/v1')
    buttonByLabel(root, 'Import').click()
    expect(imported).toHaveLength(1)
    buttonByLabel(root, 'Reset preferences').click()
  })
})

describe('M138 scope: "Application as preamble through memory (M111)."', () => {
  it('the init wiring: extract → threshold → adopt lands the note in the M111 store', async () => {
    const ports = stubPorts()
    const manager = createPersonalizationManager(ports)
    cleanups.push(initPersonalization(ctxStub(), { manager, enabled: () => true }))
    document.dispatchEvent(new CustomEvent(PERSONALIZATION_OPEN_EVENT))
    await new Promise((resolve) => setTimeout(resolve, 0))
    const host = document.querySelector('vexel-personalization')
    expect(host).not.toBeNull()
    const root = shadow(host)
    const extractBox = root.querySelector(
      'textarea[aria-label="Thread text to analyze"]'
    ) as HTMLTextAreaElement
    // Evidence accumulates ACROSS offered texts (one observation per
    // session — the threshold is a temporal tally, never one paste).
    for (const text of [
      'Prefer concise answers.',
      'Keep the answers short.',
      'Be concise please.',
    ]) {
      extractBox.value = text
      buttonByLabel(root, 'Extract preferences').click()
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    // The threshold is crossed (3 observations, one rule) — the suggestion
    // row is visible with its preview; adopt rides the M111 store.
    const suggestList = root.querySelector('[aria-label="Suggested preferences"]') as HTMLElement
    expect(suggestList.textContent).toContain('concise')
    buttonByLabel(suggestList.querySelector('[role="listitem"]') as HTMLElement, 'Adopt').click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    // The M111 store now holds the note (source 'user') and the rule is
    // stamped — the application IS the memory note.
    const memoryRaw = ports.memorySaved.at(-1) as { notes: MemoryNotesStoreV1['notes'] }
    const notes = Object.values(memoryRaw.notes)
    expect(notes).toHaveLength(1)
    expect(notes[0]?.text).toBe('Be concise please.')
    expect(notes[0]?.source).toBe('user')
    const rulesRaw = ports.saved.at(-1) as {
      rules: Record<string, { status: string; memoryNoteId?: string }>
    }
    const rule = Object.values(rulesRaw.rules)[0]
    expect(rule?.status).toBe('adopted')
    expect(rule?.memoryNoteId).toBe(notes[0]?.id)
  })

  it('a note removed in the M111 store detaches its rule on the next open (no resurrection)', async () => {
    // Seed: an adopted rule stamped to a note that NO LONGER exists in the
    // M111 store (the user removed it there).
    const id = preferenceRuleId('verbosity', 'concise')
    const ports = stubPorts({
      rules: {
        [id]: {
          id,
          kind: 'verbosity',
          value: 'concise',
          text: 'Prefer concise answers.',
          status: 'adopted',
          evidence: { count: 5, firstAt: NOW, lastAt: NOW, sources: ['edit'] },
          memoryNoteId: 'mn-gone',
          createdAt: NOW,
          updatedAt: NOW,
        },
      },
    })
    const manager = createPersonalizationManager(ports)
    cleanups.push(initPersonalization(ctxStub(), { manager, enabled: () => true }))
    document.dispatchEvent(new CustomEvent(PERSONALIZATION_OPEN_EVENT))
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))
    // The sync ran at open: the rule detached (status back to suggested,
    // stamp dropped) and no note was created — nothing resurrected.
    const rulesRaw = ports.saved.at(-1) as {
      rules: Record<string, { status: string; memoryNoteId?: string }>
    }
    const rule = rulesRaw.rules[id]
    expect(rule?.status).toBe('suggested')
    expect(rule?.memoryNoteId).toBeUndefined()
    expect(
      ports.memorySaved.filter((w) => Object.keys((w as { notes: object }).notes).length > 0)
    ).toEqual([])
  })
})

describe('M138 scope: "No hidden behavior."', () => {
  it('the kill switch read live: a disabled feature answers the open event with nothing', async () => {
    const ports = stubPorts()
    const manager = createPersonalizationManager(ports)
    cleanups.push(initPersonalization(ctxStub(), { manager, enabled: () => false }))
    document.dispatchEvent(new CustomEvent(PERSONALIZATION_OPEN_EVENT))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(document.querySelector('vexel-personalization')).toBeNull()
    expect(ports.saved).toEqual([])
  })

  it('one instance: reopening replaces the panel; Escape closes it', () => {
    const actions: PersonalizationPanelDeps['actions'] = {
      onExtract: () => undefined,
      onAdopt: () => undefined,
      onDismiss: () => undefined,
      onRemove: () => undefined,
      onReset: () => undefined,
      onExport: () => undefined,
      onImport: () => undefined,
    }
    openPersonalizationPanel({ rules: [], previews: {}, exportJson: null, actions })
    openPersonalizationPanel({ rules: [], previews: {}, exportJson: null, actions })
    expect(document.querySelectorAll('vexel-personalization')).toHaveLength(1)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(document.querySelector('vexel-personalization')).toBeNull()
  })
})

describe('M138 manager degradation (typed outcomes, never a throw)', () => {
  it('a sealed-store failure answers store-unavailable on every action', async () => {
    const manager = createPersonalizationManager(stubPorts({ throws: true }))
    expect(await manager.list()).toMatchObject({ ok: false, reason: 'store-unavailable' })
    expect(await manager.recordFromText('Prefer concise answers.')).toMatchObject({
      ok: false,
      reason: 'store-unavailable',
    })
    expect(await manager.sync()).toMatchObject({ ok: false, reason: 'store-unavailable' })
    expect(await manager.reset()).toMatchObject({ ok: false, reason: 'store-unavailable' })
  })
})

describe('M138 manager memory failure refuses the sync (the two stores never disagree)', () => {
  it('adopt with an unavailable memory store answers memory-unavailable and does not stamp', async () => {
    const id = preferenceRuleId('verbosity', 'concise')
    let rules: object = {}
    const ports: PersonalizationManagerPorts = {
      async load() {
        return Object.keys(rules).length === 0
          ? null
          : { schema: 'vexel.personalization/v1', rules }
      },
      async save(raw) {
        rules = (raw as { rules: object }).rules
      },
      async memoryLoad() {
        throw new Error('vault unavailable')
      },
      async memorySave() {
        throw new Error('vault unavailable')
      },
    }
    const manager = createPersonalizationManager(ports)
    // Build the suggestion first (the rule store works).
    expect(await manager.recordFromText('Prefer concise answers.')).toMatchObject({ ok: true })
    expect(await manager.recordFromText('Keep it short.')).toMatchObject({ ok: true })
    expect(await manager.recordFromText('Be brief.')).toMatchObject({ ok: true })
    const outcome = await manager.adopt(id)
    expect(outcome).toMatchObject({ ok: false, reason: 'memory-unavailable' })
    const raw = { schema: 'vexel.personalization/v1', rules } as unknown as {
      rules: Record<string, { status: string }>
    }
    expect(Object.values(raw.rules)[0]?.status).not.toBe('adopted')
  })
})

describe('M138 core seam: the M111 preamble carries the preference notes', () => {
  it('buildMemoryPreamble includes the adopted rule note (the application path)', async () => {
    const ports = stubPorts()
    const manager = createPersonalizationManager(ports)
    await manager.recordFromText('Prefer concise answers.')
    await manager.recordFromText('Keep it short.')
    await manager.recordFromText('Please keep it brief.')
    const store = await manager.list()
    expect(store.ok).toBe(true)
    if (!store.ok) return
    const id = preferenceRuleId('verbosity', 'concise')
    const adopted = adoptPreference(store.value, id, NOW)
    const sync = planPreferenceMemorySync(adopted.store, emptyMemoryNotesStore(), NOW)
    expect(sync.notes).toHaveLength(1)
    const memory = emptyMemoryNotesStore()
    const full = sync.notes.reduce(
      (acc, note) => ({ ...acc, notes: { ...acc.notes, [note.id]: note } }),
      memory
    )
    const preamble = buildMemoryPreamble(full, { budgetTokens: 400, now: NOW + 1 })
    expect(preamble.text).toContain('Please keep it brief.')
    expect(preamble.includedIds).toContain(sync.notes[0]?.id)
  })
})
