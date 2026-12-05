import { t } from '@lingui/core/macro'
import { initLocaleSync } from './i18n'
import {
  DEFAULT_SETTINGS,
  SETTINGS_FIELDS,
  importSettings,
  type SettingsField,
} from './settings/schema'
import { getSettingsController, getSettingsSnapshot } from './settings/store'

/**
 * M4 (milestones/M4.md) — the extension options page.
 *
 *   "Create `options.html` + `options.ts` (framework-free … semantic HTML
 *   now) with sections, search-in-settings, reset-to-default per field" /
 *   "Settings import/export JSON with schema validation and diff preview
 *   before apply."
 *
 * The page is rendered from `SETTINGS_FIELDS` — the schema is the single
 * source of truth (same table that generates docs/settings.md), so a new
 * setting shows up here automatically. Writes go through the settings
 * controller: the whole merged document is validated before anything is
 * stored, and the live subscription applies changes to open AI Mode tabs
 * without a reload.
 */

const sectionLabels: Record<string, () => string> = {
  general: () => t`General`,
  input: () => t`Input`,
  context: () => t`Context`,
  repair: () => t`Repair`,
  virtualization: () => t`Virtualization`,
  privacy: () => t`Privacy`,
  features: () => t`Features`,
  bridge: () => t`Bridge`,
  advanced: () => t`Advanced`,
}

const fieldLabels: Record<string, () => string> = {
  'general.language': () => t`Language`,
  'general.theme': () => t`Theme`,
  'input.pasteThreshold': () => t`Large paste threshold`,
  'input.triggerCharacters': () => t`Trigger characters`,
  'input.triggerMode': () => t`Trigger mode`,
  'context.honorIgnore': () => t`Respect ignore rules`,
  'context.tokenBudget': () => t`Context token budget`,
  'repair.enabled': () => t`Code repair`,
  'repair.autoFormat': () => t`Auto-format repaired code`,
  'repair.scanIntervalMs': () => t`Repair scan interval (ms)`,
  'virtualization.enabled': () => t`Virtualize long threads`,
  'virtualization.keepRecentTurns': () => t`Turns to keep rendered`,
  'privacy.threadCacheOptIn': () => t`Cache answers on this device`,
  'privacy.threadCacheTtlDays': () => t`Cached answers expire after (days)`,
  // M6 kill switches — the host disposes the feature live on toggle.
  'features.paste': () => t`Paste interception`,
  'features.palette': () => t`Command palette`,
  'features.codeSave': () => t`Save code to file`,
  'features.export': () => t`Thread export & TOC`,
  'features.preview': () => t`Instant preview cache`,
  'features.onboarding': () => t`First-run onboarding`,
  'features.recents': () => t`Recent files cache`,
  'bridge.pairingStatus': () => t`Bridge pairing`,
  'advanced.debugLogging': () => t`Debug logging`,
}

const controller = getSettingsController()
let pinnedPaths = new Set<string>()
let statusTimer = 0

function fieldLabel(field: SettingsField): string {
  const build = fieldLabels[field.path]
  return build ? build() : field.path
}

function setStatus(message: string, isError = false): void {
  const status = document.querySelector('#status')
  if (!status) return
  status.textContent = message
  status.classList.toggle('error', isError)
  if (statusTimer) window.clearTimeout(statusTimer)
  statusTimer = window.setTimeout(() => {
    status.textContent = ''
  }, 2600)
}

function buildControl(field: SettingsField, value: unknown): HTMLElement {
  if (field.kind === 'boolean') {
    const input = document.createElement('input')
    input.type = 'checkbox'
    input.checked = value === true
    input.addEventListener('change', () => {
      void writeField(field, input.checked)
    })
    return input
  }
  if (field.kind === 'number') {
    const input = document.createElement('input')
    input.type = 'number'
    if (field.min !== undefined) input.min = String(field.min)
    if (field.max !== undefined) input.max = String(field.max)
    input.value = String(value ?? '')
    input.addEventListener('change', () => {
      const parsed = Number(input.value)
      if (!Number.isInteger(parsed)) {
        input.value = String(getPath(field.path))
        return
      }
      void writeField(field, parsed)
    })
    return input
  }
  if (field.kind === 'enum') {
    const select = document.createElement('select')
    for (const option of field.options ?? []) {
      const opt = document.createElement('option')
      opt.value = option
      opt.textContent = option === 'auto' ? t`Auto` : option
      select.append(opt)
    }
    select.value = String(value ?? '')
    select.addEventListener('change', () => {
      void writeField(field, select.value)
    })
    return select
  }
  const input = document.createElement('input')
  input.type = 'text'
  input.value = String(value ?? '')
  input.spellcheck = false
  input.addEventListener('change', () => {
    void writeField(field, input.value)
  })
  return input
}

function getPath(path: string): unknown {
  let node: unknown = getSettingsSnapshot()
  for (const part of path.split('.')) {
    if (!node || typeof node !== 'object') return undefined
    node = (node as Record<string, unknown>)[part]
  }
  return node
}

async function writeField(field: SettingsField, value: unknown): Promise<void> {
  const [section, leaf] = [field.section, field.path.split('.')[1]]
  const res = await controller.applyPatch({ [section]: { [leaf]: value } })
  if (!res.ok) {
    setStatus(res.issues[0]?.message ?? 'Invalid settings', true)
    render()
    return
  }
  setStatus(t`Saved`)
}

function renderSection(sectionKey: string, fields: SettingsField[]): HTMLElement {
  const section = document.createElement('section')
  section.dataset.section = sectionKey
  const h2 = document.createElement('h2')
  h2.textContent = sectionLabels[sectionKey]?.() ?? sectionKey
  section.append(h2)
  for (const field of fields) {
    const row = document.createElement('div')
    row.className = 'row'
    row.dataset.search = (fieldLabel(field) + ' ' + field.path).toLowerCase()

    const label = document.createElement('label')
    label.textContent = fieldLabel(field)
    const hint = document.createElement('span')
    hint.className = 'hint'
    hint.textContent = field.path
    label.append(hint)
    row.append(label)

    const control = buildControl(field, getPath(field.path))
    if (pinnedPaths.has(field.path)) {
      control.setAttribute('disabled', 'true')
      const badge = document.createElement('span')
      badge.className = 'managed-badge'
      badge.textContent = t`Pinned by policy`
      row.append(badge)
    }
    row.append(control)

    const reset = document.createElement('button')
    reset.type = 'button'
    reset.className = 'reset-btn'
    reset.textContent = t`Reset`
    reset.setAttribute('aria-label', t`Reset ${fieldLabel(field)} to its default`)
    reset.addEventListener('click', () => {
      const leaf = field.path.split('.')[1]
      const fallback = (DEFAULT_SETTINGS[field.section] as Record<string, unknown>)[leaf]
      void writeField(field, fallback)
    })
    row.append(reset)

    section.append(row)
  }
  return section
}

function render(): void {
  const root = document.querySelector('#sections')
  if (!root) return
  root.replaceChildren()
  const bySection = new Map<string, SettingsField[]>()
  for (const field of SETTINGS_FIELDS) {
    const list = bySection.get(field.section) ?? []
    list.push(field)
    bySection.set(field.section, list)
  }
  for (const [sectionKey, fields] of bySection) {
    root.append(renderSection(sectionKey, fields))
  }
  applySearchFilter()
}

function applySearchFilter(): void {
  const query = (document.querySelector<HTMLInputElement>('#search')?.value ?? '')
    .trim()
    .toLowerCase()
  for (const row of document.querySelectorAll<HTMLElement>('.row')) {
    const haystack = row.dataset.search ?? ''
    row.classList.toggle('hidden', query !== '' && !haystack.includes(query))
  }
  for (const sectionEl of document.querySelectorAll<HTMLElement>('section')) {
    const anyVisible = sectionEl.querySelectorAll('.row:not(.hidden)').length > 0
    sectionEl.classList.toggle('hidden', !anyVisible)
    ;(sectionEl.querySelector('h2') as HTMLElement | null)?.classList.toggle('hidden', !anyVisible)
  }
}

async function openImportDialog(): Promise<void> {
  const dialog = document.querySelector<HTMLDialogElement>('#import-dialog')
  const diffList = document.querySelector('#diff-list')
  if (!dialog || !diffList) return
  diffList.replaceChildren()
  ;(document.querySelector('#import-apply') as HTMLButtonElement | null)?.removeAttribute(
    'data-valid'
  )
  dialog.showModal()
}

async function previewImport(): Promise<void> {
  const dialog = document.querySelector<HTMLDialogElement>('#import-dialog')
  const diffList = document.querySelector('#diff-list')
  const textarea = document.querySelector<HTMLTextAreaElement>('#import-json')
  if (!dialog || !diffList || !textarea) return
  let parsed: unknown
  try {
    parsed = JSON.parse(textarea.value)
  } catch {
    diffList.replaceChildren()
    const row = document.createElement('div')
    row.textContent = t`Invalid JSON — nothing applied`
    diffList.append(row)
    return
  }
  const effective = await controller.getEffective()
  const preview = importSettings(effective, parsed)
  diffList.replaceChildren()
  if (!preview.ok) {
    for (const issue of preview.issues) {
      const row = document.createElement('div')
      row.textContent = issue.path + ': ' + issue.message
      diffList.append(row)
    }
    return
  }
  // Diff preview BEFORE apply (M4 acceptance): show the changed paths.
  if (preview.diff.length === 0) {
    const row = document.createElement('div')
    row.textContent = t`No changes`
    diffList.append(row)
  }
  for (const entry of preview.diff) {
    const row = document.createElement('div')
    row.textContent =
      entry.path + ': ' + JSON.stringify(entry.before) + ' → ' + JSON.stringify(entry.after)
    diffList.append(row)
  }
  const applyBtn = document.querySelector<HTMLButtonElement>('#import-apply')
  applyBtn?.setAttribute('data-valid', 'true')
}

async function applyImport(): Promise<void> {
  const applyBtn = document.querySelector<HTMLButtonElement>('#import-apply')
  if (!applyBtn || applyBtn.getAttribute('data-valid') !== 'true') {
    await previewImport()
    return
  }
  const textarea = document.querySelector<HTMLTextAreaElement>('#import-json')
  if (!textarea) return
  let parsed: unknown
  try {
    parsed = JSON.parse(textarea.value)
  } catch {
    return
  }
  const res = await controller.applyImport(parsed)
  if (!res.ok) {
    setStatus(res.issues[0]?.message ?? 'Invalid settings', true)
    return
  }
  document.querySelector<HTMLDialogElement>('#import-dialog')?.close()
  setStatus(t`Settings imported`)
  render()
}

async function exportSettings(): Promise<void> {
  const json = await controller.exportJson()
  const blob = new Blob([json], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = 'vexel-settings.json'
  anchor.click()
  URL.revokeObjectURL(url)
  setStatus(t`Settings exported`)
}

async function boot(): Promise<void> {
  await controller.ready()
  pinnedPaths = new Set(await controller.managedPaths())
  render()
  // Managed policy can change (M149 will manage it) — refresh on each open.
  controller.subscribe(() => {
    void controller.managedPaths().then((paths) => {
      pinnedPaths = new Set(paths)
      render()
    })
  })
}

document.addEventListener('DOMContentLoaded', () => {
  initLocaleSync(render)
  document.querySelector('#page-title')?.replaceChildren(document.createTextNode(t`Vexel settings`))
  document
    .querySelector('#page-subtitle')
    ?.replaceChildren(
      document.createTextNode(
        t`Every Vexel behavior you can tune, with its default one click away.`
      )
    )
  document
    .querySelector<HTMLInputElement>('#search')
    ?.setAttribute('placeholder', t`Search settings`)
  document
    .querySelector('#btn-import')
    ?.replaceChildren(document.createTextNode(t`Import settings`))
  document
    .querySelector('#btn-export')
    ?.replaceChildren(document.createTextNode(t`Export settings`))
  document.querySelector('#btn-reset-all')?.replaceChildren(document.createTextNode(t`Reset all`))
  document
    .querySelector('#import-title')
    ?.replaceChildren(document.createTextNode(t`Import settings`))
  document.querySelector('#import-cancel')?.replaceChildren(document.createTextNode(t`Cancel`))
  document.querySelector('#import-apply')?.replaceChildren(document.createTextNode(t`Apply import`))

  document.querySelector('#search')?.addEventListener('input', applySearchFilter)
  document.querySelector('#btn-import')?.addEventListener('click', () => void openImportDialog())
  document.querySelector('#btn-export')?.addEventListener('click', () => void exportSettings())
  document.querySelector('#btn-reset-all')?.addEventListener(
    'click',
    () =>
      void controller.resetAll().then(() => {
        setStatus(t`Saved`)
        render()
      })
  )
  document.querySelector('#import-cancel')?.addEventListener('click', () => {
    document.querySelector<HTMLDialogElement>('#import-dialog')?.close()
  })
  document.querySelector('#import-json')?.addEventListener('input', () => void previewImport())
  document.querySelector('#import-apply')?.addEventListener('click', () => void applyImport())

  void boot()
})
