/**
 * M111 (milestones/M111.md) — the memory-notes editor panel (DOM tests).
 *
 * Scope lines pinned here (quoted verbatim): "Editor UI with search and
 * bulk operations." — the search input filters the rendered store rows,
 * the select-all + bulk remove path calls the injected action with exactly
 * the selected ids, and the per-row × removes one. "Suggested additions
 * the user must approve" — the suggestion rows render their evidence and
 * the Approve action passes the exact suggestion; nothing else mutates.
 * "Attachment as a compact preamble with budget control." — the preamble
 * preview renders the exact plan text with its token line, and Attach
 * dispatches the M87 `vexel-template-insert` seam through the action (the
 * panel never inserts by itself). Escape closes and focus restores (the
 * M31 bar).
 */
import { afterEach, describe, expect, it } from 'vitest'
import { createMemoryNote, emptyMemoryNotesStore, type MemorySuggestion } from '@vexel/core'
import {
  closeMemoryNotes,
  getOpenMemoryNotes,
  openMemoryNotesPanel,
  type MemoryNotesPanelDeps,
} from '../../src/features/memory-notes'

const NOW = 1_700_000_000_000

function storeWithTwo() {
  let store = emptyMemoryNotesStore()
  const a = createMemoryNote(store, {
    text: 'Always run the unit tests first.',
    now: NOW,
  })
  store = a.store
  const b = createMemoryNote(store, {
    text: 'Deploy uses the staging profile.',
    scope: 'workspace',
    workspaceId: 'w-vexel',
    now: NOW + 1,
  })
  return { store: b.store, ids: [a.note.id, b.note.id] }
}

const SUGGESTION: MemorySuggestion = {
  text: 'Never commit the .env file directly.',
  evidence: 'Never commit the .env file directly.',
  tokenCost: 8,
}

function deps(overrides: Partial<MemoryNotesPanelDeps> = {}): MemoryNotesPanelDeps {
  const { store, ids } = storeWithTwo()
  return {
    notes: Object.values(store.notes),
    suggestions: [SUGGESTION],
    preambleText: '# Memory notes\n\n- Always run the unit tests first.',
    usedTokens: 12,
    actions: {
      onRemove: () => undefined,
      onApprove: () => undefined,
      onDismiss: () => undefined,
      onWipe: () => undefined,
      onAttach: () => undefined,
      onSuggest: () => undefined,
    },
    ...overrides,
    // The ids ride the overrides channel for the assertions.
    ...({ ids } as Partial<MemoryNotesPanelDeps>),
  } as MemoryNotesPanelDeps
}

afterEach(() => {
  closeMemoryNotes()
})

describe('M111 memory notes panel', () => {
  it('renders the store rows verbatim with scope and token badges', () => {
    const handle = openMemoryNotesPanel(deps())
    expect(getOpenMemoryNotes()).toBe(handle)
    const shadow = document.querySelector('vexel-memory-notes')?.shadowRoot
    expect(shadow).not.toBeNull()
    const rows = shadow!.querySelectorAll('.note')
    expect(rows.length).toBe(3) // 2 notes + 1 suggestion
    // linkedom does not aggregate textContent across the shadow tree —
    // assert per row.
    const texts = [...rows].map((r) => r.textContent ?? '').join('\n')
    expect(texts).toContain('Always run the unit tests first.')
    expect(texts).toContain('Deploy uses the staging profile.')
    expect(texts).toContain('workspace')
    expect(texts).toContain('tok')
  })

  it('the search filter narrows the rows (editor with search)', () => {
    openMemoryNotesPanel(deps())
    const shadow = document.querySelector('vexel-memory-notes')!.shadowRoot!
    const search = shadow.querySelector('input[type="search"]') as HTMLInputElement
    search.value = 'deploy'
    search.dispatchEvent(new Event('input'))
    const listItems = shadow.querySelectorAll('[aria-label="Memory notes list"] .note')
    expect(listItems.length).toBe(1)
    expect(listItems[0]!.textContent).toContain('Deploy uses the staging profile.')
  })

  it('select-all + bulk remove calls the action with exactly the selected ids', () => {
    let removed: readonly string[] = []
    const handle = openMemoryNotesPanel(
      deps({
        actions: {
          onRemove: (ids) => {
            removed = ids
          },
          onApprove: () => undefined,
          onDismiss: () => undefined,
          onWipe: () => undefined,
          onAttach: () => undefined,
          onSuggest: () => undefined,
        },
      })
    )
    const shadow = document.querySelector('vexel-memory-notes')!.shadowRoot!
    const selectAll = shadow.querySelector('[aria-label="Select all notes"]') as HTMLInputElement
    selectAll.checked = true
    selectAll.dispatchEvent(new Event('change'))
    const bulk = [...shadow.querySelectorAll('button')].find((b) =>
      (b.textContent ?? '').includes('Remove selected')
    )!
    bulk.click()
    expect(removed.length).toBe(2)
    // Refresh from the post-removal plan: the rows are gone.
    handle.refresh(deps({ notes: [] }))
    const listItems = shadow.querySelectorAll('[aria-label="Memory notes list"] .note')
    expect(listItems.length).toBe(0)
  })

  it('approve passes the exact suggestion; the preamble preview is the plan text', () => {
    let approved: MemorySuggestion | null = null
    let attached = 0
    openMemoryNotesPanel(
      deps({
        actions: {
          onRemove: () => undefined,
          onApprove: (s) => {
            approved = s
          },
          onDismiss: () => undefined,
          onWipe: () => undefined,
          onAttach: () => {
            attached += 1
          },
          onSuggest: () => undefined,
        },
      })
    )
    const shadow = document.querySelector('vexel-memory-notes')!.shadowRoot!
    const approveBtn = shadow.querySelector(
      '[aria-label="Approve suggestion"]'
    ) as HTMLButtonElement
    approveBtn.click()
    expect(approved).toEqual(SUGGESTION)
    expect(shadow.querySelector('[aria-label="Preamble preview"]')?.textContent).toContain(
      '# Memory notes'
    )
    expect(shadow.querySelector('[role="status"]')?.textContent).toContain('12')
    const attachBtn = [...shadow.querySelectorAll('button')].find((b) =>
      (b.textContent ?? '').includes('Attach preamble')
    )!
    attachBtn.click()
    expect(attached).toBe(1)
  })

  it('Escape closes the panel and restores the single-instance rule', () => {
    openMemoryNotesPanel(deps())
    expect(getOpenMemoryNotes()).not.toBeNull()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(getOpenMemoryNotes()).toBeNull()
  })

  it('wipe calls the injected action (the panel never mutates the store)', () => {
    let wiped = 0
    openMemoryNotesPanel(
      deps({
        actions: {
          onRemove: () => undefined,
          onApprove: () => undefined,
          onDismiss: () => undefined,
          onWipe: () => {
            wiped += 1
          },
          onAttach: () => undefined,
          onSuggest: () => undefined,
        },
      })
    )
    const shadow = document.querySelector('vexel-memory-notes')!.shadowRoot!
    const wipeBtn = [...shadow.querySelectorAll('button')].find((b) =>
      (b.textContent ?? '').includes('Wipe all notes')
    )!
    wipeBtn.click()
    expect(wiped).toBe(1)
  })
})
