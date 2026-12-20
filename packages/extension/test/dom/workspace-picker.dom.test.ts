/**
 * M16 (milestones/M16.md) — the picker surfaces (DOM).
 *
 * "Extension UI: workspace picker in palette and popup" — the popup renders
 * the picker + the legacy-root migration prompt from the SAME plan the
 * palette's breadcrumb picker renders; both write the saved selection
 * through the `bridge.workspaceId` setting, and neither ever renders a
 * fabricated registry (the plan's notice states drive visibility).
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'

import { i18n } from '@lingui/core'
import '../../src/i18n'
import { planWorkspacePicker, type WorkspaceListAnswer } from '../../src/features/workspace-picker'
import {
  renderWorkspacePalettePicker,
  updateWorkspacePopupPicker,
  type WorkspacePickerElements,
} from '../../src/features/workspace-picker-surface'

i18n.activate('en')

const POPUP_HTML = path.resolve(import.meta.dirname, '../../public/popup.html')

const TWO: WorkspaceListAnswer = {
  ok: true,
  count: 2,
  workspaces: [
    { id: 'w-alpha', name: 'alpha' },
    { id: 'w-beta', name: 'beta', readonly: true },
  ],
}

function popupHost(): { host: HTMLElement; els: WorkspacePickerElements } {
  const host = document.createElement('div')
  host.innerHTML =
    '<div id="workspace-row" hidden><select id="workspace-select"></select></div>' +
    '<div id="workspace-migrate-row"><span id="workspace-migrate-status" role="status"></span>' +
    '<div class="cmd-box"><code>vexel-bridge add &lt;dir&gt;</code></div></div>'
  document.body.appendChild(host)
  const els: WorkspacePickerElements = {
    row: host.querySelector('#workspace-row') as unknown as HTMLElement,
    select: host.querySelector('#workspace-select') as unknown as HTMLSelectElement,
    migrateRow: host.querySelector('#workspace-migrate-row') as unknown as HTMLElement,
    migrateStatus: host.querySelector('#workspace-migrate-status') as unknown as HTMLElement,
  }
  return { host, els }
}

describe('M16 — the popup picker surface', () => {
  it('the popup.html carries the workspace row and the migration row (structure pin)', () => {
    const html = readFileSync(POPUP_HTML, 'utf8')
    expect(html).toContain('id="workspace-row"')
    expect(html).toContain('id="workspace-select"')
    expect(html).toContain('id="workspace-migrate-row"')
    expect(html).toContain('id="workspace-migrate-status"')
    // The migration command is the REAL M16 CLI verb, shown for copy.
    expect(html).toContain('vexel-bridge add')
  })

  it('renders one option per registry row and selects the plan choice', () => {
    const { host, els } = popupHost()
    const plan = planWorkspacePicker({
      savedId: 'w-beta',
      answer: TWO,
      bridgeConnected: true,
      localFolderConnected: false,
      legacyRoot: false,
    })
    updateWorkspacePopupPicker(els, plan, () => {})
    expect(els.row.hidden).toBe(false)
    expect(els.select.children).toHaveLength(2)
    expect(els.select.value).toBe('w-beta')
    expect(els.migrateRow.classList.contains('visible')).toBe(false)
    host.remove()
  })

  it('the legacy root shows the migration prompt beside a working picker', () => {
    const { host, els } = popupHost()
    const plan = planWorkspacePicker({
      savedId: '',
      answer: TWO,
      bridgeConnected: true,
      localFolderConnected: false,
      legacyRoot: true,
    })
    updateWorkspacePopupPicker(els, plan, () => {})
    expect(els.migrateRow.classList.contains('visible')).toBe(true)
    expect(els.migrateStatus.textContent || '').toContain('$HOME')
    // The row carries the copy-ready command (the static cmd-box in the HTML).
    expect(els.migrateRow.textContent || '').toContain('vexel-bridge add')
    expect(els.row.hidden).toBe(false)
    host.remove()
  })

  it('a change event writes the selection through the callback', () => {
    const { host, els } = popupHost()
    const plan = planWorkspacePicker({
      savedId: '',
      answer: TWO,
      bridgeConnected: true,
      localFolderConnected: false,
      legacyRoot: false,
    })
    let picked = ''
    updateWorkspacePopupPicker(els, plan, (id) => {
      picked = id
    })
    // linkedom-safe pick: the option's `selected` flag drives select.value.
    const beta = [...els.select.querySelectorAll('option')].find((o) => o.value === 'w-beta')
    beta!.selected = true
    els.select.dispatchEvent(new Event('change'))
    expect(picked).toBe('w-beta')
    host.remove()
  })
})

describe('M16 — the palette breadcrumb picker', () => {
  it('files mode with >1 workspace renders the picker; it re-renders idempotently', () => {
    const host = document.createElement('div')
    const breadcrumbsEl = document.createElement('div')
    host.appendChild(breadcrumbsEl)
    document.body.appendChild(host)
    const plan = planWorkspacePicker({
      savedId: 'w-alpha',
      answer: TWO,
      bridgeConnected: true,
      localFolderConnected: false,
      legacyRoot: false,
    })
    let picked = ''
    const first = renderWorkspacePalettePicker(breadcrumbsEl, plan, (id) => {
      picked = id
    })
    expect(first).not.toBeNull()
    expect(breadcrumbsEl.querySelectorAll('select.ws-picker')).toHaveLength(1)
    const again = renderWorkspacePalettePicker(breadcrumbsEl, plan, (id) => {
      picked = id
    })
    expect(again).not.toBeNull()
    expect(breadcrumbsEl.querySelectorAll('select.ws-picker')).toHaveLength(1)
    const beta = [...again!.querySelectorAll('option')].find((o) => o.value === 'w-beta')
    beta!.selected = true
    again!.dispatchEvent(new Event('change'))
    expect(picked).toBe('w-beta')
    host.remove()
  })

  it('no plan (single workspace) removes a stale picker and renders nothing', () => {
    const host = document.createElement('div')
    const breadcrumbsEl = document.createElement('div')
    breadcrumbsEl.innerHTML = '<select class="ws-picker"><option>a</option></select>'
    host.appendChild(breadcrumbsEl)
    document.body.appendChild(host)
    const plan = planWorkspacePicker({
      savedId: '',
      answer: { ok: true, count: 1, workspaces: [{ id: 'w-solo', name: 'solo' }] },
      bridgeConnected: true,
      localFolderConnected: false,
      legacyRoot: false,
    })
    const el = renderWorkspacePalettePicker(breadcrumbsEl, plan, () => {})
    expect(el).toBeNull()
    expect(breadcrumbsEl.querySelectorAll('select.ws-picker')).toHaveLength(0)
    host.remove()
  })
})
