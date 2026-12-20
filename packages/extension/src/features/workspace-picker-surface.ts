/**
 * workspace-picker-surface — the M16 workspace picker (DOM half).
 *
 * M16 (milestones/M16.md): "Extension UI: workspace picker in palette and
 * popup; paths are always workspace-relative." Both surfaces render the
 * SAME pure plan (`./workspace-picker.ts`): the popup gets a select in the
 * status card plus the legacy-root migration prompt, the palette gets a
 * breadcrumb-row select in files mode. Every control is a real labeled
 * element; copy rides Lingui; a change writes the `bridge.workspaceId`
 * setting through the caller's callback (the settings store fans the new
 * value out to the open tabs live, the M4 propagation seam).
 */
import { t } from '@lingui/core/macro'
import { getSettingsSnapshot } from '../settings/store.ts'
import {
  planWorkspacePicker,
  type WorkspaceListAnswer,
  type WorkspacePickerPlan,
} from './workspace-picker.ts'

/** The popup's picker controls (popup.html `#workspace-*`). */
export interface WorkspacePickerElements {
  row: HTMLElement
  select: HTMLSelectElement
  migrateRow: HTMLElement
  migrateStatus: HTMLElement
}

/** The M16 migration command, shown verbatim for the copy-ready fix. */
export const WORKSPACE_MIGRATE_COMMAND = 'vexel-bridge add <dir>'

/**
 * Render the popup picker + migration prompt from the plan. Idempotent:
 * options are rebuilt on every call, so a registry change re-renders
 * in place without accumulating stale rows.
 */
export function updateWorkspacePopupPicker(
  els: WorkspacePickerElements,
  plan: WorkspacePickerPlan,
  onSelect: (id: string) => void
): void {
  if (els.select.dataset.wsPickerWired !== 'true') {
    els.select.dataset.wsPickerWired = 'true'
    els.select.addEventListener('change', () => {
      onSelect(els.select.value)
    })
  }
  const frag = document.createDocumentFragment()
  for (const option of plan.options) {
    const el = document.createElement('option')
    el.value = option.id
    el.textContent = option.readonly === true ? option.name + t` (read-only)` : option.name
    if (option.id === plan.selectedId) {
      // The option's `selected` flag (not select.value — linkedom-safe, the
      // repo's DOM-suite convention) carries the choice.
      el.selected = true
    }
    frag.appendChild(el)
  }
  els.select.replaceChildren(frag)
  els.row.hidden = !plan.showPicker
  if (els.migrateRow) {
    els.migrateRow.classList.toggle('visible', plan.showPrompt)
  }
  if (els.migrateStatus) {
    els.migrateStatus.textContent = plan.showPrompt
      ? t`This bridge still serves your legacy $HOME root — register real workspaces instead:`
      : ''
  }
}

/**
 * Render the palette breadcrumb picker (files mode). Appends a `.ws-picker`
 * select AFTER the current crumbs; removes a previous picker first so the
 * render stays idempotent inside the machine's re-render cycle. Returns the
 * select (null when the plan hides it — the caller renders nothing).
 */
export function renderWorkspacePalettePicker(
  breadcrumbsEl: HTMLElement,
  plan: WorkspacePickerPlan,
  onSelect: (id: string) => void
): HTMLSelectElement | null {
  const stale = breadcrumbsEl.querySelector('select.ws-picker')
  if (stale) stale.remove()
  if (!plan.showPicker) return null
  const select = document.createElement('select')
  select.className = 'crumb ws-picker'
  select.setAttribute('aria-label', t`Workspace`)
  for (const option of plan.options) {
    const el = document.createElement('option')
    el.value = option.id
    el.textContent = option.readonly === true ? option.name + t` (read-only)` : option.name
    if (option.id === plan.selectedId) el.selected = true
    select.appendChild(el)
  }
  select.addEventListener('change', () => {
    onSelect(select.value)
  })
  breadcrumbsEl.appendChild(select)
  return select
}

/**
 * The palette's breadcrumb render call: the surface owns the plan math (the
 * SAME pure plan the popup renders) so the view stays inside its module
 * budget. Non-files mode renders nothing and clears a stale control.
 */
export function renderPaletteWorkspacePicker(
  breadcrumbsEl: HTMLElement,
  answer: WorkspaceListAnswer | null,
  filesMode: boolean,
  onSelect: (id: string) => void
): void {
  const plan = planWorkspacePicker({
    savedId: getSettingsSnapshot().bridge.workspaceId,
    answer,
    bridgeConnected: answer !== null,
    localFolderConnected: false,
    legacyRoot: false,
  })
  renderWorkspacePalettePicker(
    breadcrumbsEl,
    filesMode ? plan : { ...plan, showPicker: false },
    onSelect
  )
}

export type { WorkspaceListAnswer } from './workspace-picker.ts'
