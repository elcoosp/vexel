/**
 * M30 (milestones/M30.md) — the gallery page entry.
 *
 * "Storybook-less gallery page served by testkit for visual tests." One
 * static bundle renders every primitive in its interactive states; the
 * real-browser suite loads it through the testkit gallery server and runs
 * axe-core against it (M30 acceptance: "Axe has 0 serious violations on
 * the gallery"). The page is plain DOM — no framework, no routing.
 */
import {
  VxButtonElement,
  VxMenuItemElement,
  VxChipElement,
  VxDialogElement,
  VxInputElement,
  VxListboxElement,
  VxMenuElement,
  VxOptionElement,
  VxPopoverElement,
  VxSwitchElement,
  VxTabElement,
  VxTabPanelElement,
  VxTabsElement,
  VxToastElement,
  VxToastHostElement,
  VxTooltipElement,
  VxIconButtonElement,
} from '../../../ui/src/index.ts'

export const GALLERY_SECTION_COUNT = 12

export function renderGallery(root: ParentNode): void {
  const section = (title: string): HTMLElement => {
    const el = document.createElement('section')
    el.className = 'vx-gallery-section'
    const heading = document.createElement('h2')
    heading.textContent = title
    el.appendChild(heading)
    root.appendChild(el)
    return el
  }
  const row = (parent: HTMLElement): HTMLElement => {
    const el = document.createElement('div')
    el.className = 'vx-gallery-row'
    parent.appendChild(el)
    return el
  }

  // Buttons — every variant/size/state (aria-disabled handled natively).
  const buttons = section('Buttons')
  for (const variant of ['primary', 'secondary', 'ghost', 'danger', 'soft']) {
    const btn = document.createElement('vx-button') as VxButtonElement
    btn.setAttribute('variant', variant)
    btn.textContent = variant
    row(buttons).appendChild(btn)
  }
  const disabled = document.createElement('vx-button') as VxButtonElement
  disabled.setAttribute('disabled', '')
  disabled.textContent = 'disabled'
  row(buttons).appendChild(disabled)
  const loading = document.createElement('vx-button') as VxButtonElement
  loading.setAttribute('loading', '')
  loading.textContent = 'saving'
  row(buttons).appendChild(loading)

  // Icon buttons — every icon-only control carries its accessible name.
  const iconButtons = section('Icon buttons')
  for (const label of ['Save to file', 'Copy thread', 'Open tour']) {
    const iconBtn = document.createElement('vx-icon-button') as VxIconButtonElement
    iconBtn.setAttribute('label', label)
    iconBtn.textContent = '?'
    row(iconButtons).appendChild(iconBtn)
  }

  // Input.
  const inputs = section('Inputs')
  const input = document.createElement('vx-input') as VxInputElement
  input.setAttribute('label', 'Destination path')
  input.setAttribute('value', 'src/billing/retry.ts')
  input.setAttribute('clearable', '')
  row(inputs).appendChild(input)

  // Switch.
  const switches = section('Switches')
  const on = document.createElement('vx-switch') as VxSwitchElement
  on.setAttribute('checked', '')
  on.setAttribute('label', 'Redact secrets on paste')
  row(switches).appendChild(on)
  const off = document.createElement('vx-switch') as VxSwitchElement
  off.setAttribute('label', 'Stream-safe highlighting')
  row(switches).appendChild(off)

  // Chips.
  const chips = section('Chips')
  const skill = document.createElement('vx-chip') as VxChipElement
  skill.setAttribute('selectable', '')
  skill.setAttribute('selected', '')
  skill.setAttribute('label', 'review-pr')
  skill.textContent = '/review-pr'
  row(chips).appendChild(skill)
  const folder = document.createElement('vx-chip') as VxChipElement
  folder.setAttribute('removable', '')
  folder.setAttribute('label', 'pkg/handlers')
  folder.textContent = 'pkg/handlers/'
  row(chips).appendChild(folder)

  // Tabs + panels (aria-controls / aria-labelledby wiring is live).
  const tabsSection = section('Tabs')
  const tabs = document.createElement('vx-tabs') as VxTabsElement
  tabs.setAttribute('aria-label', 'Palette modes')
  const tabSkills = document.createElement('vx-tab') as VxTabElement
  tabSkills.setAttribute('name', 'skills')
  tabSkills.setAttribute('panel', 'gallery-panel-skills')
  tabSkills.textContent = 'Skills'
  const tabFiles = document.createElement('vx-tab') as VxTabElement
  tabFiles.setAttribute('name', 'files')
  tabFiles.setAttribute('panel', 'gallery-panel-files')
  tabFiles.textContent = 'Files'
  tabs.append(tabSkills, tabFiles)
  const panelSkills = document.createElement('vx-tab-panel') as VxTabPanelElement
  panelSkills.setAttribute('name', 'gallery-panel-skills')
  panelSkills.textContent = 'Reusable prompt skills.'
  const panelFiles = document.createElement('vx-tab-panel') as VxTabPanelElement
  panelFiles.setAttribute('name', 'gallery-panel-files')
  panelFiles.textContent = 'Workspace files and folders.'
  tabsSection.append(tabs, panelSkills, panelFiles)

  // Listbox (roving tabindex + aria-selected).
  const listSection = section('Listbox')
  const list = document.createElement('vx-listbox') as VxListboxElement
  list.setAttribute('aria-label', 'Skill files')
  for (const name of ['SKILL.md', 'references/api.md', 'references/examples.md']) {
    const opt = document.createElement('vx-option') as VxOptionElement
    opt.setAttribute('value', name)
    opt.textContent = name
    list.appendChild(opt)
  }
  listSection.appendChild(list)

  // Menu (roving tabindex + menuitem roles).
  const menuSection = section('Menu')
  const menu = document.createElement('vx-menu') as VxMenuElement
  menu.setAttribute('aria-label', 'Row actions')
  for (const entry of ['Review changes', 'Apply to workspace', 'Download .md']) {
    const item = document.createElement('vx-menu-item') as VxMenuItemElement
    item.setAttribute('value', entry.toLowerCase().replaceAll(' ', '-'))
    item.textContent = entry
    menu.appendChild(item)
  }
  menuSection.appendChild(menu)

  // Popover + dialog (hidden panels live outside the flow, opened on demand).
  const overlays = section('Overlays')
  const popAnchor = document.createElement('vx-button') as VxButtonElement
  popAnchor.setAttribute('variant', 'secondary')
  popAnchor.textContent = 'Open popover'
  const popover = document.createElement('vx-popover') as VxPopoverElement
  popover.setAttribute('anchor', '#gallery-popover-anchor')
  popover.setAttribute('placement', 'bottom-start')
  popover.setAttribute('close-on-outside-click', 'false')
  popover.textContent = 'Positioned panel — flip/shift/size engine'
  popAnchor.id = 'gallery-popover-anchor'
  const dialogHost = document.createElement('vx-dialog') as VxDialogElement
  dialogHost.setAttribute('label', 'Gallery dialog')
  const dialogBtn = document.createElement('vx-button') as VxButtonElement
  dialogBtn.textContent = 'Dialog first control'
  dialogHost.appendChild(dialogBtn)
  const toastHost = document.createElement('vx-toast-host') as VxToastHostElement
  const toast = document.createElement('vx-toast') as VxToastElement
  toast.setAttribute('kind', 'error')
  toast.setAttribute('duration', '0')
  toast.textContent = 'Save denied by the workspace policy'
  toastHost.appendChild(toast)
  overlays.append(popAnchor, popover, dialogHost, toastHost, toastHost)

  // Tooltip.
  const tooltipSection = section('Tooltip')
  const tooltip = document.createElement('vx-tooltip') as VxTooltipElement
  tooltip.setAttribute('label', 'Save code block to local file via Vexel Bridge')
  const tipTrigger = document.createElement('vx-icon-button') as VxIconButtonElement
  tipTrigger.setAttribute('label', 'Save')
  tipTrigger.textContent = 'S'
  tooltip.appendChild(tipTrigger)
  tooltipSection.appendChild(tooltip)
}

// Auto-render when served in a browser (the entry doubles as the page script).
const mount = document.getElementById('vx-gallery')
if (mount) renderGallery(mount)

export { VxButtonElement, VxToastHostElement, VxDialogElement }
