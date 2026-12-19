/**
 * M184 (milestones/M184.md) — Side panel workspace (unit tests).
 *
 * Scope pinned here (quoted verbatim from milestones/M184.md):
 *   - "Views: files/context, packs, library, tasks, checkpoints, audit." →
 *     the workspace registry carries exactly these six views, in order,
 *     and every binding names a REAL source: a storage key that exists in
 *     the M3 namespace map or a wire method that exists in the M65
 *     protocol catalogue — a view bound to nothing fails here, not in
 *     front of a user.
 *   - "Fallback for browsers without side panel (popup/tab)." and the
 *     acceptance criterion "Graceful fallback where unsupported." → the
 *     open decision answers the side-panel API where it exists and a
 *     regular tab (the same side-panel.html page) where it does not —
 *     the decision is pure so the popup and the background cannot drift.
 *   - "Keyboard access." → the guarded decision table (the M183 BUG-07
 *     discipline): view switching and digit jumps exist, editable and
 *     IME-composing targets never fire, bare modifiers never fire.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import {
  isWorkspaceViewId,
  SIDE_PANEL_VIEWS,
  WORKSPACE_DEFAULT_VIEW,
  workspaceViewIds,
  type WorkspaceViewBinding,
} from '../../src/side-panel/registry.ts'
import { resolveWorkspaceOpen } from '../../src/side-panel/open.ts'
import {
  isEditableTarget,
  resolveWorkspaceKey,
  WORKSPACE_KEY_HELP,
  type WorkspaceKeyAction,
} from '../../src/side-panel/keyboard.ts'
import { STORAGE_KEYS } from '../../src/storage/namespaces.ts'
import { CATALOG } from '@vexel/protocol'

describe('M184 registry — "Views: files/context, packs, library, tasks, checkpoints, audit."', () => {
  it('carries exactly the six milestone views in milestone order', () => {
    expect(workspaceViewIds()).toEqual([
      'files',
      'packs',
      'library',
      'tasks',
      'checkpoints',
      'audit',
    ])
    expect(SIDE_PANEL_VIEWS.length).toBe(6)
    expect(new Set(workspaceViewIds()).size).toBe(6)
  })

  it('binds every view to a real source (catalogue method or shipped port)', () => {
    const methods = new Set<string>(Object.keys(CATALOG))
    // audit.* rides the companion's own service table (M75), whose REAL
    // extension-side seam is the shipped audit port — pinned against its
    // source like the docs-match-code tests.
    const companionPortSource = readFileSync(
      fileURLToPath(new URL('../../src/policy/companion-port.ts', import.meta.url)),
      'utf8'
    )
    for (const view of SIDE_PANEL_VIEWS) {
      const binding: WorkspaceViewBinding = view.binding
      if (binding.kind === 'storage') {
        expect(Object.values(STORAGE_KEYS), view.id + ' storage binding').toContain(binding.key)
      } else if (methods.has(binding.method)) {
        continue
      } else {
        expect(
          companionPortSource,
          view.id + ' companion binding must be requested by the shipped port'
        ).toContain("'" + binding.method + "'")
      }
    }
  })

  it('binds the wire views to the companion methods the milestone names', () => {
    const checkpoints = SIDE_PANEL_VIEWS.find((v) => v.id === 'checkpoints')
    const audit = SIDE_PANEL_VIEWS.find((v) => v.id === 'audit')
    expect(checkpoints?.binding).toEqual({ kind: 'wire', method: 'checkpoint.list' })
    expect(audit?.binding).toEqual({ kind: 'wire', method: 'audit.tail' })
  })

  it('answers the default view, membership and lookup against the registry', () => {
    expect(WORKSPACE_DEFAULT_VIEW).toBe('files')
    expect(isWorkspaceViewId('library')).toBe(true)
    expect(isWorkspaceViewId('notes')).toBe(false)
    expect(isWorkspaceViewId(undefined)).toBe(false)
  })
})

describe('M184 open decision — "Fallback for browsers without side panel (popup/tab)."', () => {
  it('opens the real sidePanel API where it exists (the gesture carries)', () => {
    const decision = resolveWorkspaceOpen({ sidePanelAvailable: true, tabId: 42 })
    expect(decision).toEqual({ kind: 'side-panel', tabId: 42 })
  })

  it('falls back to the workspace tab where the API is missing (graceful)', () => {
    const decision = resolveWorkspaceOpen({ sidePanelAvailable: false, tabId: 42 })
    expect(decision).toEqual({ kind: 'tab', url: 'side-panel.html' })
    expect(decision.kind === 'tab' && decision.url.endsWith('.html')).toBe(true)
  })

  it('falls back to the tab without a gesture or a tab id even with the API', () => {
    expect(resolveWorkspaceOpen({ sidePanelAvailable: true, tabId: null })).toEqual({
      kind: 'tab',
      url: 'side-panel.html',
    })
  })
})

describe('M184 keyboard — "Keyboard access."', () => {
  const ctx = { editable: false, composing: false }

  it('switches views with the bracket keys and jumps with digits 1..6', () => {
    expect(resolveWorkspaceKey({ key: ']' }, ctx)).toBe('next-view')
    expect(resolveWorkspaceKey({ key: '[' }, ctx)).toBe('prev-view')
    expect(resolveWorkspaceKey({ key: '3' }, ctx)).toEqual({ kind: 'jump', index: 2 })
    expect(resolveWorkspaceKey({ key: '1' }, ctx)).toEqual({ kind: 'jump', index: 0 })
    expect(resolveWorkspaceKey({ key: '7' }, ctx)).toBeNull()
    expect(resolveWorkspaceKey({ key: 'ArrowDown' }, ctx)).toBe('next-view')
    expect(resolveWorkspaceKey({ key: 'ArrowUp' }, ctx)).toBe('prev-view')
  })

  it('guards editable and IME-composing targets (the BUG-07 discipline)', () => {
    expect(resolveWorkspaceKey({ key: ']' }, { editable: true, composing: false })).toBeNull()
    expect(resolveWorkspaceKey({ key: ']' }, { editable: false, composing: true })).toBeNull()
  })

  it('never fires on chords or bare modifiers', () => {
    expect(resolveWorkspaceKey({ key: ']', ctrlKey: true }, ctx)).toBeNull()
    expect(resolveWorkspaceKey({ key: ']', metaKey: true }, ctx)).toBeNull()
    expect(resolveWorkspaceKey({ key: 'Shift' }, ctx)).toBeNull()
  })

  it('publishes the help table the docs and the surface render', () => {
    expect(WORKSPACE_KEY_HELP.length).toBeGreaterThanOrEqual(4)
    for (const row of WORKSPACE_KEY_HELP) {
      expect(typeof row.combo).toBe('string')
      expect(
        ['next-view', 'prev-view', 'jump', 'escape'].includes(row.action as WorkspaceKeyAction) ||
          typeof row.action === 'object'
      ).toBe(true)
    }
  })

  it('guards editable targets through the shared M183 helper', () => {
    expect(isEditableTarget({ tagName: 'INPUT' })).toBe(true)
    expect(isEditableTarget({ tagName: 'DIV', isContentEditable: true })).toBe(true)
    expect(isEditableTarget({ tagName: 'DIV' })).toBe(false)
  })
})
