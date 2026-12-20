import { t } from '@lingui/core/macro'
import { comboFromEvent } from '@vexel/core'
import { initLocaleSync } from './i18n'
import {
  DEFAULT_SETTINGS,
  SETTINGS_FIELDS,
  importSettings,
  type SettingsField,
  type VexelSettings,
} from './settings/schema'
import { getSettingsController, getSettingsSnapshot } from './settings/store'
import { getProfilesController, type ProfilesController } from './settings/profiles-store'
import { settingsMatchQuery, settingSearchHaystack } from './settings/search'
import { forgetEverything, KNOWN_IDB_DATABASES } from './privacy/forget'
import { closeVaultDocument } from './privacy/vault-client'
import { loadBridgeAuth, signedBridgeHeaders } from './bridge/auth'
import { mountDoctor } from './doctor/surface'
import { mountSiteAccess } from './adapters/site-access-surface'
import { mountPolicySurface } from './policy/policy-surface'
import { companionPolicyPort, companionAuditPort } from './policy/companion-port'
import { mountAuditSurface } from './audit/audit-surface'
import { renderCapabilityMatrix } from './adapters/capability-matrix-surface'
import { openAiManagerPanel } from './features/ai-manager-panel'
import { openEmbeddingsManagerPanel } from './features/embeddings-manager-panel'
import { openCrashViewer } from './features/error-viewer-panel'
import { mountDriftDashboard } from './adapters/drift-surface'
import { mountMetricsTransparency } from './features/metrics-transparency'
// M183: the IA registry surface — nav rail, disclosure tiers, power mode,
// the keyboard layer and the one redirect-aware deep-link resolver.
import { applyIaDeepLink, mountIaNavigation, type IaMountDeps } from './ia/options-ia'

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
  shortcuts: () => t`Shortcuts`,
  context: () => t`Context`,
  repair: () => t`Repair`,
  virtualization: () => t`Virtualization`,
  voice: () => t`Voice dictation`,
  audio: () => t`Read aloud`,
  privacy: () => t`Privacy`,
  features: () => t`Features`,
  bridge: () => t`Bridge`,
  advanced: () => t`Advanced`,
  driftPatch: () => t`Selector hot-patches`,
}

const fieldLabels: Record<string, () => string> = {
  'general.language': () => t`Language`,
  'general.theme': () => t`Theme`,
  'input.pasteThreshold': () => t`Large paste threshold`,
  // M40: the smart-paste detection threshold ("threshold per setting").
  'input.smartPasteConfidence': () => t`Smart paste confidence (%)`,
  'input.triggerCharacters': () => t`Trigger characters`,
  'input.triggerMode': () => t`Trigger mode`,
  // M37: the remappable global shortcuts (capture control).
  'shortcuts.scrollLastPrompt': () => t`Scroll to last prompt`,
  'shortcuts.nextPrompt': () => t`Next prompt`,
  'shortcuts.prevPrompt': () => t`Previous prompt`,
  'shortcuts.nextCodeBlock': () => t`Next code block`,
  'shortcuts.prevCodeBlock': () => t`Previous code block`,
  'shortcuts.notifyHistory': () => t`Notification history`,
  'shortcuts.cheatSheet': () => t`Shortcut cheat sheet`,
  'context.honorIgnore': () => t`Respect ignore rules`,
  'context.tokenBudget': () => t`Context token budget`,
  'context.warnPercent': () => t`Budget warn threshold (%)`,
  'context.calibrationPercent': () => t`Token calibration (%)`,
  'repair.enabled': () => t`Code repair`,
  'repair.autoFormat': () => t`Auto-format repaired code`,
  'repair.scanIntervalMs': () => t`Repair scan interval (ms)`,
  // M131: the dictation section (opt-in + disclosure posture).
  'voice.enabled': () => t`Voice dictation`,
  'voice.mode': () => t`Dictation mode`,
  'voice.lang': () => t`Dictation language`,
  'voice.localOnly': () => t`Local engines only`,
  'driftPatch.enabled': () => t`Signed selector hot-patches`,
  'driftPatch.feedUrl': () => t`Patch feed URL`,
  'voice.cloudAllowed': () => t`Allow cloud speech engines`,
  'shortcuts.voiceDictate': () => t`Voice dictation`,
  // M132: the read-aloud section + trigger.
  'audio.rate': () => t`Speech rate`,
  'audio.pauseMs': () => t`Pause between blocks (ms)`,
  'audio.codeMode': () => t`Code reading`,
  'audio.localVoicesOnly': () => t`On-device voices only`,
  'audio.voice': () => t`Preferred voice`,
  'features.readAloud': () => t`Read aloud card`,
  'shortcuts.readAloud': () => t`Read aloud`,
  'virtualization.enabled': () => t`Virtualize long threads`,
  'virtualization.keepRecentTurns': () => t`Turns to keep rendered`,
  'privacy.threadCacheOptIn': () => t`Cache answers on this device`,
  'privacy.threadCacheTtlDays': () => t`Cached answers expire after (days)`,
  // M6 kill switches — the host disposes the feature live on toggle.
  'features.paste': () => t`Paste interception`,
  'features.attachments': () => t`Attachment manager panel`,
  'features.palette': () => t`Command palette`,
  'features.codeSave': () => t`Save code to file`,
  'features.export': () => t`Thread export & TOC`,
  'features.preview': () => t`Instant preview cache`,
  'features.onboarding': () => t`First-run onboarding`,
  'features.recents': () => t`Recent files cache`,
  'features.tutorials': () => t`Interactive tutorials`,
  'bridge.pairingStatus': () => t`Bridge pairing`,
  // M16: the picker's saved selection (the options page shows the raw id;
  // the popup and the palette own the friendly picker).
  'bridge.workspaceId': () => t`Active workspace`,
  'advanced.debugLogging': () => t`Debug logging`,
  // M183: the power-user mode (the maintenance group's switch).
  'advanced.powerMode': () => t`Power-user mode`,
}

// M183: the IA group titles (the registry owns the structure; the page
// owns the copy — the same split as sectionLabels).
const iaGroupLabels: Record<string, () => string> = {
  essentials: () => t`Essentials`,
  context: () => t`Context & repair`,
  privacy: () => t`Privacy & redaction`,
  intelligence: () => t`Intelligence`,
  connectivity: () => t`Connectivity`,
  companion: () => t`Companion`,
  transparency: () => t`Transparency`,
  maintenance: () => t`Maintenance`,
}

const controller = getSettingsController()
let pinnedPaths = new Set<string>()
let statusTimer = 0
// M63: the profiles controller (named profiles + per-site overrides) and
// the reset-undo snapshot (the doc captured before a "Reset all").
let profiles: ProfilesController
let preResetDoc: VexelSettings | null = null

function fieldLabel(field: SettingsField): string {
  const build = fieldLabels[field.path]
  return build ? build() : field.path
}

function statusUndo(): void {
  // M63 "undo for resets": the last pre-reset doc is restorable for the
  // status window; the button rides the same status bar.
  const status = document.querySelector('#status')
  if (!status || !preResetDoc) return
  const undo = document.createElement('button')
  undo.type = 'button'
  undo.className = 'reset-btn'
  undo.textContent = t`Undo reset`
  undo.setAttribute('aria-label', t`Restore the settings from before the reset`)
  undo.addEventListener('click', () => {
    if (!preResetDoc) return
    const captured = preResetDoc
    preResetDoc = null
    void controller.applyPatch(captured as unknown as Record<string, unknown>).then((res) => {
      if (!res.ok) {
        setStatus(res.issues[0]?.message ?? 'Invalid settings', true)
        return
      }
      setStatus(t`Reset undone`)
      render()
    })
  })
  status.appendChild(document.createTextNode(' '))
  status.appendChild(undo)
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
  // M37: shortcut fields capture the next keydown as a canonical combo —
  // invalid or conflicting combos are rejected by the schema validator and
  // surface as the page's error status (the conflict warning).
  if (field.kind === 'shortcut') {
    const wrap = document.createElement('span')
    wrap.className = 'shortcut-control'
    const kbd = document.createElement('kbd')
    kbd.textContent = String(value ?? '')
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'capture-btn'
    let capturing = false
    let stop: (() => void) | null = null
    btn.textContent = t`Change`
    btn.addEventListener('click', () => {
      if (capturing) {
        stop?.()
        return
      }
      capturing = true
      btn.classList.add('capturing')
      btn.textContent = t`Press keys…`
      const onKey = (ev: Event): void => {
        const kev = ev as KeyboardEvent
        ev.preventDefault()
        ev.stopPropagation()
        // Bare modifier presses keep the capture alive until a real combo.
        if (
          kev.key === 'Shift' ||
          kev.key === 'Control' ||
          kev.key === 'Meta' ||
          kev.key === 'Alt'
        ) {
          return
        }
        stop?.()
        if (kev.key === 'Escape') return // Escape cancels the capture
        const combo = comboFromEvent(kev)
        if (!combo) return
        void writeField(field, combo)
      }
      stop = () => {
        capturing = false
        btn.classList.remove('capturing')
        btn.textContent = t`Change`
        window.removeEventListener('keydown', onKey, true)
      }
      window.addEventListener('keydown', onKey, true)
    })
    wrap.append(kbd, btn)
    return wrap
  }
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
      if (field.float === true ? !Number.isFinite(parsed) : !Number.isInteger(parsed)) {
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
    row.dataset.path = field.path
    // M63 "Every setting reachable by search": the haystack now carries the
    // description too (label + path + description), so a topic word finds
    // the row — the conjunctive matcher is settingsMatchQuery.
    row.dataset.search = settingSearchHaystack(field, fieldLabel(field))

    const label = document.createElement('label')
    label.textContent = fieldLabel(field)
    const hint = document.createElement('span')
    hint.className = 'hint'
    hint.textContent = field.path
    label.append(hint)
    row.append(label)

    const control = buildControl(field, getPath(field.path))
    // M174 (axe label/select-name): the control rendered OUTSIDE the label
    // element, so every input and select was unnamed. Explicit for/id
    // association names each form control (the shortcut capture control is
    // a wrapper div — its inner button carries its own visible text).
    if (
      control instanceof HTMLInputElement ||
      control instanceof HTMLSelectElement ||
      control instanceof HTMLTextAreaElement
    ) {
      control.id = 'vexel-setting-' + field.path
      label.htmlFor = control.id
    }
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

/** M183: the IA mount deps — one wired bundle reused by render + deep links. */
function iaDeps(): IaMountDeps {
  return {
    doc: document,
    fields: SETTINGS_FIELDS,
    getPowerMode: () => getSettingsSnapshot().advanced.powerMode === true,
    setPowerMode: async (next: boolean) => {
      const res = await controller.applyPatch({ advanced: { powerMode: next } })
      if (!res.ok) {
        setStatus(res.issues[0]?.message ?? 'Invalid settings', true)
        return
      }
      setStatus(next ? t`Power-user mode on` : t`Power-user mode off`)
    },
    groupLabels: Object.fromEntries(
      Object.entries(iaGroupLabels).map(([id, build]) => [id, build()])
    ),
    navLabel: t`Settings sections`,
  }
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
  // M183: the sections render into the staging root and the IA mount moves
  // them into their disclosure groups (idempotent across re-renders).
  mountIaNavigation(iaDeps())
}

function fieldByPath(path: string): SettingsField | null {
  return SETTINGS_FIELDS.find((field) => field.path === path) ?? null
}

function applySearchFilter(): void {
  const query = (document.querySelector<HTMLInputElement>('#search')?.value ?? '')
    .trim()
    .toLowerCase()
  for (const row of document.querySelectorAll<HTMLElement>('.row')) {
    const path = row.dataset.path ?? ''
    const field = fieldByPath(path)
    const label = field ? fieldLabel(field) : (row.dataset.search ?? '')
    const matches =
      query === '' ||
      (field ? settingsMatchQuery(field, label, query) : (row.dataset.search ?? '').includes(query))
    row.classList.toggle('hidden', !matches)
  }
  for (const sectionEl of document.querySelectorAll<HTMLElement>('section')) {
    const anyVisible = sectionEl.querySelectorAll('.row:not(.hidden)').length > 0
    sectionEl.classList.toggle('hidden', !anyVisible)
    ;(sectionEl.querySelector('h2') as HTMLElement | null)?.classList.toggle('hidden', !anyVisible)
  }
}

// ---------------------------------------------------------------------------
// M63 — profiles and per-site overrides (the options-page surface).
// ---------------------------------------------------------------------------

/** The current doc as a full profile patch (a switch restores it exactly). */
function currentSettingsPatch(): Record<string, unknown> {
  return getSettingsSnapshot() as unknown as Record<string, unknown>
}

function renderProfiles(): void {
  const wrap = document.querySelector('#profiles-body')
  if (!wrap) return
  const doc = profiles.doc()
  const activeId = doc.activeProfileId

  const active = document.querySelector<HTMLSelectElement>('#profile-select')
  if (active) {
    active.replaceChildren()
    const none = document.createElement('option')
    none.value = ''
    none.textContent = t`No profile`
    active.append(none)
    for (const profile of doc.profiles) {
      const opt = document.createElement('option')
      opt.value = profile.id
      opt.textContent = profile.name
      active.append(opt)
    }
    active.value = activeId ?? ''
  }

  const overrideProfile = document.querySelector<HTMLSelectElement>('#override-profile')
  if (overrideProfile) {
    overrideProfile.replaceChildren()
    for (const profile of doc.profiles) {
      const opt = document.createElement('option')
      opt.value = profile.id
      opt.textContent = profile.name
      overrideProfile.append(opt)
    }
  }

  const overrideList = document.querySelector('#override-list')
  if (overrideList) {
    overrideList.replaceChildren()
    for (const override of doc.siteOverrides) {
      const profile = doc.profiles.find((p) => p.id === override.profileId)
      const row = document.createElement('div')
      row.className = 'override-row'
      // M174: the container declares role="list", so each row is a listitem.
      row.setAttribute('role', 'listitem')
      const label = document.createElement('span')
      label.className = 'override-label'
      label.textContent = override.pattern + ' → ' + (profile?.name ?? override.profileId)
      const remove = document.createElement('button')
      remove.type = 'button'
      remove.className = 'reset-btn'
      remove.textContent = t`Remove`
      remove.setAttribute('aria-label', t`Remove the override for ${override.pattern}`)
      remove.addEventListener('click', () => {
        void profiles.removeOverride(override.pattern).then(() => renderProfiles())
      })
      row.append(label, remove)
      overrideList.append(row)
    }
    if (doc.siteOverrides.length === 0) {
      const empty = document.createElement('p')
      empty.className = 'profiles-empty'
      empty.textContent = t`No per-site overrides yet — pin a profile to a site below.`
      overrideList.append(empty)
    }
  }

  const deleteBtn = document.querySelector<HTMLButtonElement>('#profile-delete')
  if (deleteBtn) deleteBtn.disabled = !activeId
}

function profileIssue(message: string): void {
  setStatus(message, true)
}

async function setupProfilesSection(): Promise<void> {
  profiles = getProfilesController()
  await profiles.ready()
  renderProfiles()

  const select = document.querySelector<HTMLSelectElement>('#profile-select')
  select?.addEventListener('change', () => {
    const id = select.value === '' ? null : select.value
    const profile = profiles.doc().profiles.find((candidate) => candidate.id === select.value)
    void profiles
      .setActive(id)
      .then(() => {
        // The switch rides the M4 controller's single-writer applyPatch; a
        // full-doc patch restores the profile exactly (and reverts the
        // previous profile's leaves), well inside the 200 ms budget.
        const patch = profile ? profile.patch : ({} as Record<string, unknown>)
        return controller.applyPatch(patch)
      })
      .then((res) => {
        if (!res.ok) {
          profileIssue(res.issues[0]?.message ?? 'Invalid settings')
          return
        }
        setStatus(t`Profile applied`)
        render()
      })
      .catch(() => undefined)
  })

  document.querySelector<HTMLInputElement>('#profile-name')?.addEventListener('keydown', (ev) => {
    if ((ev as KeyboardEvent).key === 'Enter') {
      ev.preventDefault()
      void createProfileFromCurrent()
    }
  })
  document
    .querySelector('#profile-create')
    ?.addEventListener('click', () => void createProfileFromCurrent())

  document.querySelector('#profile-delete')?.addEventListener('click', () => {
    const id = profiles.doc().activeProfileId
    if (!id) return
    void profiles.removeProfile(id).then(() => {
      setStatus(t`Profile deleted`)
      renderProfiles()
    })
  })

  document.querySelector('#override-add')?.addEventListener('click', () => {
    const patternInput = document.querySelector<HTMLInputElement>('#override-pattern')
    const profileSelect = document.querySelector<HTMLSelectElement>('#override-profile')
    if (!patternInput || !profileSelect || !profileSelect.value) return
    const pattern = patternInput.value.trim()
    void profiles
      .setOverride(pattern, profileSelect.value)
      .then((res) => {
        if (!res.ok) {
          profileIssue(res.issues[0]?.message ?? 'Invalid override')
          return
        }
        patternInput.value = ''
        setStatus(t`Override saved`)
        renderProfiles()
      })
      .catch(() => undefined)
  })
}

async function createProfileFromCurrent(): Promise<void> {
  const nameInput = document.querySelector<HTMLInputElement>('#profile-name')
  const name = (nameInput?.value ?? '').trim()
  if (!nameInput || !name) {
    setStatus(t`Name the profile first`, true)
    return
  }
  const res = await profiles.saveProfile(name, currentSettingsPatch())
  if (!res.ok) {
    profileIssue(res.issues[0]?.message ?? 'Invalid profile')
    return
  }
  nameInput.value = ''
  setStatus(t`Profile created from current settings`)
  renderProfiles()
}

/**
 * M63 introduced `options.html#setting=<path>`; M183 generalizes the deep
 * link through the ONE redirect-aware IA resolver: `#setting=` rows flash
 * as before, `#group=` and `#surface=` anchors land on their group, and
 * settings that left the schema (the M10-removed scan interval) redirect
 * to their owning group instead of dying silently.
 */
function applyDeepLink(): void {
  const hash = typeof location === 'undefined' ? '' : location.hash
  if (!hash) return
  const search = document.querySelector<HTMLInputElement>('#search')
  if (search) search.value = ''
  applyIaDeepLink(iaDeps(), hash)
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

/**
 * M20 (milestones/M20.md): "Popup/options: 'Clear all Vexel data' (storage,
 * IDB, journals, caches, bridge key) with confirmation." The engine
 * (privacy/forget.ts) wipes every chrome.storage area, the extension-origin
 * IndexedDB databases, CacheStorage and — best-effort — the paired bridge's
 * journal ring + secret allowlist (POST /v1/privacy/forget), then drops the
 * vault key document so the in-memory AES-GCM key is gone too.
 */
async function runForgetEverything(): Promise<void> {
  const chromeApi = (
    globalThis as unknown as {
      chrome?: {
        storage?: {
          local?: {
            get: (keys: null, cb: (items: Record<string, unknown>) => void) => void
            remove: (keys: string[], cb?: () => void) => void
          }
          session?: { clear?: (cb?: () => void) => void }
        }
      }
    }
  ).chrome
  const localArea = chromeApi?.storage?.local
  if (!localArea) {
    setStatus(t`Storage unavailable — nothing was cleared`, true)
    return
  }
  const getAllKeys = (): Promise<string[]> =>
    new Promise((resolve) => {
      try {
        localArea.get(null, (items) => resolve(Object.keys(items ?? {})))
      } catch {
        resolve([])
      }
    })
  const removeKeys = (keys: string[]): Promise<void> =>
    new Promise((resolve) => {
      try {
        localArea.remove(keys, () => resolve())
      } catch {
        resolve()
      }
    })
  const knownDatabases = [...KNOWN_IDB_DATABASES]
  const enumerated: string[] = []
  try {
    const dbs = await indexedDB.databases?.()
    for (const db of dbs ?? []) {
      if (typeof db?.name === 'string') enumerated.push(db.name)
    }
  } catch {
    // databases() unsupported (Firefox) — the known list still applies.
  }
  const cacheStorage = (globalThis as unknown as { caches?: CacheStorage }).caches
  const report = await forgetEverything({
    localArea: { getAllKeys, removeKeys },
    sessionArea: {
      clear: () =>
        new Promise<void>((resolve) => {
          try {
            const session = chromeApi?.storage?.session
            if (session?.clear) session.clear(() => resolve())
            else resolve()
          } catch {
            resolve()
          }
        }),
    },
    idbDelete: (name) =>
      new Promise<boolean>((resolve) => {
        try {
          const req = indexedDB.deleteDatabase(name)
          req.onsuccess = () => resolve(true)
          req.onerror = () => resolve(false)
          req.onblocked = () => resolve(false)
        } catch {
          resolve(false)
        }
      }),
    idbDatabases: async () => [...new Set([...enumerated, ...knownDatabases])],
    cachesPort: cacheStorage
      ? { keys: () => cacheStorage.keys(), delete: (name) => cacheStorage.delete(name) }
      : undefined,
    bridgeForget: async () => {
      const auth = await loadBridgeAuth()
      if (!auth) return { ok: false }
      const base = ['http://', '127', '.', '0', '.', '0', '.', '1:49152'].join('')
      const path = '/v1/privacy/forget'
      const headers = await signedBridgeHeaders(auth, 'POST', path, '{}')
      const res = await fetch(base + path, {
        method: 'POST',
        signal: AbortSignal.timeout(3000),
        headers,
        body: '{}',
      })
      return { ok: res.ok }
    },
  })
  // Drop the vault document so the in-memory key dies with the storage.
  void closeVaultDocument()
  const bridgeNote =
    report.bridgeForgetOk === null
      ? ''
      : report.bridgeForgetOk
        ? ' ' + t`Bridge journal purged`
        : ' ' + t`Bridge unreachable — journal kept`
  setStatus(t`Cleared ${report.localKeysRemoved} storage entries` + bridgeNote)
  window.setTimeout(() => window.location.reload(), 1400)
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
  // M63: the profiles + overrides section rides its own controller.
  await setupProfilesSection()
  applyDeepLink()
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
  // M183: the power-mode hint (the keyboard layer's help line).
  document
    .querySelector('#ia-hint')
    ?.replaceChildren(
      document.createTextNode(
        t`Power-user mode reveals every group, densifies the layout and enables the keyboard layer: "/" focuses search, "[" and "]" move between groups, Alt+P toggles the mode.`
      )
    )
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
  // M63 "undo for resets": capture the doc before the destructive reset;
  // the Undo action in the status bar restores it via the same validator.
  document.querySelector('#btn-reset-all')?.addEventListener('click', () => {
    void controller.getEffective().then((before) => {
      preResetDoc = JSON.parse(JSON.stringify(before)) as VexelSettings
      return controller.resetAll().then(() => {
        setStatus(t`Settings reset — defaults restored`)
        statusUndo()
        render()
      })
    })
  })
  document.querySelector('#import-cancel')?.addEventListener('click', () => {
    document.querySelector<HTMLDialogElement>('#import-dialog')?.close()
  })
  document.querySelector('#import-json')?.addEventListener('input', () => void previewImport())
  document.querySelector('#import-apply')?.addEventListener('click', () => void applyImport())

  // M20: Clear all Vexel data — destructive, so it asks for confirmation.
  document
    .querySelector('#btn-forget-all')
    ?.replaceChildren(document.createTextNode(t`Clear all Vexel data`))
  document
    .querySelector('#forget-title')
    ?.replaceChildren(document.createTextNode(t`Clear all Vexel data?`))
  document.querySelector('#forget-cancel')?.replaceChildren(document.createTextNode(t`Cancel`))
  document
    .querySelector('#forget-confirm')
    ?.replaceChildren(document.createTextNode(t`Clear everything`))
  document
    .querySelector('#forget-warning')
    ?.replaceChildren(
      document.createTextNode(
        t`This permanently removes every Vexel storage entry, the encrypted answer cache and its key, the connected-folder credential, cached files, and the bridge pairing key on this device. Settings return to defaults. This cannot be undone.`
      )
    )
  document.querySelector('#btn-forget-all')?.addEventListener('click', () => {
    document.querySelector<HTMLDialogElement>('#forget-dialog')?.showModal()
  })
  document.querySelector('#forget-cancel')?.addEventListener('click', () => {
    document.querySelector<HTMLDialogElement>('#forget-dialog')?.close()
  })
  document.querySelector('#forget-confirm')?.addEventListener('click', () => {
    document.querySelector<HTMLDialogElement>('#forget-dialog')?.close()
    void runForgetEverything()
  })

  // M38 (milestones/M38.md): the Doctor section — checks + fix actions.
  document.querySelector('#doctor-title')?.replaceChildren(document.createTextNode(t`Doctor`))
  document
    .querySelector('#doctor-sub')
    ?.replaceChildren(
      document.createTextNode(
        t`Run the connection and storage checks — every problem it finds comes with a fix.`
      )
    )
  document.querySelector('#doctor-run')?.replaceChildren(document.createTextNode(t`Run checks`))
  mountDoctor()

  // M105 (milestones/M105.md): the on-device AI section + model manager.
  document.querySelector('#ai-title')?.replaceChildren(document.createTextNode(t`On-device AI`))
  document
    .querySelector('#ai-sub')
    ?.replaceChildren(
      document.createTextNode(
        t`The built-in browser models and the bundled local engine — everything runs on this device.`
      )
    )
  document
    .querySelector('#ai-manage')
    ?.replaceChildren(document.createTextNode(t`Manage AI models`))
  document.querySelector('#ai-manage')?.addEventListener('click', () => {
    openAiManagerPanel()
  })

  // M106 (milestones/M106.md): the local embeddings section + model manager.
  document
    .querySelector('#embeddings-manage')
    ?.replaceChildren(document.createTextNode(t`Manage embeddings`))
  document.querySelector('#embeddings-manage')?.addEventListener('click', () => {
    openEmbeddingsManagerPanel()
  })

  // M171 (milestones/M171.md): the crash viewer — the local error log's
  // grouped, sanitized view over the errorLog.* routes; the share bundle
  // is built locally and the user submits it manually.
  document
    .querySelector('#diagnostics-title')
    ?.replaceChildren(document.createTextNode(t`Diagnostics`))
  document
    .querySelector('#diagnostics-sub')
    ?.replaceChildren(
      document.createTextNode(
        t`Errors captured on this device, grouped and sanitized. Reports are built locally and you submit them yourself — nothing is sent automatically.`
      )
    )
  document
    .querySelector('#error-viewer')
    ?.replaceChildren(document.createTextNode(t`Open the error log`))
  document.querySelector('#error-viewer')?.addEventListener('click', () => {
    openCrashViewer()
  })

  // M188 (milestones/M188.md): the drift dashboard — the signed
  // selector hot-patch channel's state, check and rollback, over the
  // driftPatch.* routes (the background is the only fetcher).
  document
    .querySelector('#drift-title')
    ?.replaceChildren(document.createTextNode(t`Selector hot-patches`))
  document
    .querySelector('#drift-sub')
    ?.replaceChildren(
      document.createTextNode(
        t`Signed, data-only selector updates for site drift — off by default, verified against a pinned key, and the bundled selectors always work.`
      )
    )
  // M172 (milestones/M172.md): the aggregate-metrics transparency page
  // — the consent toggles, the payload preview (THE transmitted bytes)
  // and the wipe, over the metrics.* routes (the background owns the
  // ONE egress path; nothing fetches on page load).
  document
    .querySelector('#metrics-title')
    ?.replaceChildren(document.createTextNode(t`Aggregate metrics`))
  document
    .querySelector('#metrics-sub')
    ?.replaceChildren(
      document.createTextNode(
        t`Optional, aggregate-only counters — off by default, no identifiers, buckets below the anonymity threshold never leave the device, and the payload preview is exactly what a send transmits. Point it at your own collector to self-host.`
      )
    )
  mountDriftDashboard()
  mountMetricsTransparency()

  // M160 (milestones/M160.md): the site-access section — the per-origin
  // opt-in + permission prompts for new origins ("User-facing opt-in per
  // site and permission prompts for new origins."). The surface guards the
  // chrome context (a non-extension environment renders nothing useful,
  // but the mount itself never throws).
  document
    .querySelector('#site-access-title')
    ?.replaceChildren(document.createTextNode(t`Site access`))
  document
    .querySelector('#site-access-sub')
    ?.replaceChildren(
      document.createTextNode(
        t`Vexel stays dormant on origins you have not granted — enabling a site carries an explicit per-origin permission prompt and can be revoked at any time.`
      )
    )
  try {
    const siteAccessBody = document.querySelector('#site-access-body')
    if (siteAccessBody) {
      mountSiteAccess(siteAccessBody as HTMLElement)
    }
  } catch (error) {
    // The chrome extension context is unavailable (tests, a bare page):
    // the section renders its static text only.
    void error
  }

  // M74 (milestones/M74.md): the capability grants section — the prompt
  // and revocation UI over the companion's capability.* wire methods
  // ("Policy storage and revocation UI; companion enforces regardless of
  // extension claims."). The port guards the native-messaging context (a
  // host without the companion renders the static text only).
  document
    .querySelector('#policy-title')
    ?.replaceChildren(document.createTextNode(t`Capability grants`))
  document
    .querySelector('#policy-sub')
    ?.replaceChildren(
      document.createTextNode(
        t`The companion refuses writes, formatter runs and skill installs without an explicit grant — decisions are remembered per scope (once, session, always) and revoking takes effect immediately.`
      )
    )
  try {
    const policyBody = document.querySelector('#policy-body')
    if (policyBody) {
      mountPolicySurface(policyBody as HTMLElement, companionPolicyPort())
    }
  } catch (error) {
    // No native messaging host (tests, a bare page, the companion
    // uninstalled): the section renders its static text only.
    void error
  }

  // M75 (milestones/M75.md): the activity log section — the timeline
  // viewer over the companion's audit.* wire methods ("Timeline viewer in
  // options with filters and per-thread grouping.").
  document.querySelector('#audit-title')?.replaceChildren(document.createTextNode(t`Activity log`))
  document
    .querySelector('#audit-sub')
    ?.replaceChildren(
      document.createTextNode(
        t`Every sensitive companion action — reads, writes, commands, installs and grant decisions — is recorded in a local hash-chained log you can filter, export and verify.`
      )
    )
  try {
    const auditBody = document.querySelector('#audit-body')
    if (auditBody) {
      mountAuditSurface(auditBody as HTMLElement, companionAuditPort())
    }
  } catch (error) {
    // No native messaging host: the section renders its static text only.
    void error
  }

  // M161 (milestones/M161.md): the capability matrix section — generated
  // from the registered adapters ("Capability matrix UI in options." /
  // "Matrix accurate (generated from adapters).").
  document
    .querySelector('#capability-matrix-title')
    ?.replaceChildren(document.createTextNode(t`Site capability matrix`))
  document
    .querySelector('#capability-matrix-sub')
    ?.replaceChildren(
      document.createTextNode(
        t`What each supported site enables, generated from the registered adapters.`
      )
    )
  const matrixBody = document.querySelector('#capability-matrix-body')
  if (matrixBody) {
    void renderCapabilityMatrix(matrixBody as HTMLElement).catch(() => {
      // A lazy-chunk fetch failure (extension reload race) leaves the
      // static text; a reload re-renders.
    })
  }

  // M63: the profiles + per-site overrides section (localized like the rest).
  document
    .querySelector('#profiles-title')
    ?.replaceChildren(document.createTextNode(t`Profiles & per-site settings`))
  document
    .querySelector('#profiles-sub')
    ?.replaceChildren(
      document.createTextNode(
        t`Save the current settings as a named profile, switch profiles, and pin one to a site.`
      )
    )
  document
    .querySelector('#lbl-active-profile')
    ?.replaceChildren(document.createTextNode(t`Active profile`))
  document
    .querySelector('#lbl-profile-name')
    ?.replaceChildren(document.createTextNode(t`New profile name`))
  document
    .querySelector('#profile-create')
    ?.replaceChildren(document.createTextNode(t`Create from current settings`))
  document
    .querySelector('#profile-delete')
    ?.replaceChildren(document.createTextNode(t`Delete active profile`))
  document
    .querySelector('#lbl-override-pattern')
    ?.replaceChildren(document.createTextNode(t`Site (host or *.suffix)`))
  document
    .querySelector('#lbl-override-profile')
    ?.replaceChildren(document.createTextNode(t`Profile`))
  document.querySelector('#override-add')?.replaceChildren(document.createTextNode(t`Pin override`))

  void boot()
})
