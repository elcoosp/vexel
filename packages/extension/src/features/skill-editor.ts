/**
 * skill-editor — the M89 skill authoring surface (editor, live preview,
 * lint, test-run).
 *
 * M89 (milestones/M89.md) scope, quoted verbatim:
 *   - "Editor page (options) with Markdown editing, schema-aware
 *     frontmatter form and variables palette." — this module is the
 *     registered surface (the prompt-history-panel pattern from M94): a
 *     Shadow-DOM dialog over the schema-aware form (SKILL_EDITOR_FIELDS),
 *     the Markdown body editor, the variables palette (chips that insert
 *     the token at the cursor) and the declared-input sample fields. The
 *     milestone's risk mitigation "plain textarea first" is taken
 *     literally for the body; the form is the structured half.
 *   - "Live preview with sample inputs and token meter." — the preview
 *     renders through planSkillPreview (the M87 engine over the draft
 *     body with the sample values); the meter shows the M42 estimate
 *     previewTemplate returns. Preview equals payload: test-run
 *     dispatches the SAME source and values (one rendering, byte
 *     identical — the M87 structural guarantee).
 *   - "Lint feedback inline." — the violations/warnings list reads the
 *     SAME parse the save gate uses (parseSkillEditorDraft), so the
 *     editor, `skills lint` and the palette cannot disagree.
 *   - "Save to workspace `.vexel/skills` or user dir via companion." —
 *     the save port rides `skills.save` over the M2 rpc (the bridge
 *     /v1/skills/save route and the companion `skills save` command use
 *     the same planSkillSave gate). "Invalid skills cannot be saved
 *     without override." — the override is an explicit second button
 *     that passes force: true; the path-safety refusal never offers one.
 *   - "Test-run inserts rendered text into the composer." — the surface
 *     dispatches the M87 `vexel-template-insert` event; the insertion
 *     feature lands the text. There is NO send seam in this module —
 *     test-run never submits the composer.
 *
 * The keyboard contract ("Keyboard accessible editor.") is structural:
 * every control is a real button/input/textarea with an accessible name,
 * none is tab-negative, Escape closes and focus returns to the opener
 * (the saveFocus seam).
 */
import { t } from '@lingui/core/macro'
import '../i18n'
import { saveFocus } from '@vexel/ui'
import {
  assembleSkillMarkdown,
  parseSkillEditorDraft,
  planSkillPreview,
  planSkillSave,
  variablePaletteEntries,
  type SkillEditorDraft,
  type SkillViolation,
} from '@vexel/core'
import { rpc } from '@vexel/protocol'
import type { FeatureContext } from './host'
import { generateSkillShareLink } from './deep-links'
import { TEMPLATE_INSERT_EVENT, type TemplateInsertDetail } from './prompt-template'

/** The DOM event any surface (palette, popup, options) can dispatch. */
export const SKILL_EDITOR_OPEN_EVENT = 'vexel-skill-editor-open'

/** The save payload the surface hands the port (one wire shape, M89). */
export interface SkillEditorSavePayload {
  readonly raw: string
  readonly name: string
  readonly relPath: string
  readonly force: boolean
}

export type SkillSaveResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string }

/** The narrow port the surface needs; the feature injects the rpc one. */
export interface SkillEditorDeps {
  saveSkill(payload: SkillEditorSavePayload): Promise<SkillSaveResult>
  notify?(kind: 'info' | 'success' | 'warning', title: string): void
}

export interface SkillEditorHandle {
  close(): void
}

let openHandle: SkillEditorHandle | null = null

/** The open handle (the prompt-history-panel pattern, for tests/owners). */
export function getOpenSkillEditor(): SkillEditorHandle | null {
  return openHandle
}

const PANEL_CSS = [
  ':host{all:initial}',
  '*{box-sizing:border-box;font:13px/1.45 system-ui,sans-serif}',
  '.panel{position:fixed;top:6vh;right:24px;width:min(560px,92vw);max-height:86vh;overflow:auto;',
  'background:var(--vexel-surface,#1d1f24);color:inherit;color-scheme:dark light;border:1px solid #4447;',
  'border-radius:10px;padding:14px;z-index:2147483600;box-shadow:0 12px 40px #0007}',
  '.row{display:flex;gap:8px;margin:6px 0;flex-wrap:wrap}',
  '.row label{display:flex;flex-direction:column;gap:2px;flex:1;min-width:120px;font-weight:600}',
  'input,textarea,select{padding:6px 8px;border-radius:6px;border:1px solid #5558;background:transparent;color:inherit}',
  'textarea{width:100%;min-height:120px;font-family:ui-monospace,monospace}',
  'button{padding:6px 12px;border-radius:6px;border:1px solid #5558;background:#2b2e35;color:inherit;cursor:pointer}',
  'button:hover{filter:brightness(1.15)}',
  '.lint{margin:6px 0;padding:6px 8px;border-radius:6px;background:#0003;white-space:pre-wrap}',
  '.lint .bad{color:#ff9a9a}.lint .warn{color:#ffd48a}',
  '.preview{margin:6px 0;padding:8px;border-radius:6px;background:#0002;white-space:pre-wrap;max-height:180px;overflow:auto}',
  '.meter{opacity:.75;font-variant-numeric:tabular-nums}',
  '.chip{padding:2px 8px;border-radius:999px;font-size:12px}',
  '.head{display:flex;align-items:center;justify-content:space-between;gap:8px}',
  'h2{margin:0;font-size:14px}',
].join('')

// Overloaded so typed tags keep their element type while the custom
// element host (`vexel-skill-editor`, not in the DOM lib's tag map) falls
// back to the base HTMLElement (attachShadow lives there).
function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: Record<string, string>
): HTMLElementTagNameMap[K]
function el(tag: string, attrs?: Record<string, string>): HTMLElement
function el(tag: string, attrs: Record<string, string> = {}): HTMLElement {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value)
  return node
}

export interface SkillEditorOpenDetail {
  /** The initial draft (an existing SKILL.md the author opened). */
  readonly raw?: string
}

/**
 * Open the editor dialog. All state lives in the closure; `close()` is
 * idempotent and restores focus to the opener (the keyboard contract).
 */
export function openSkillEditor(deps: SkillEditorDeps, initialRaw?: string): SkillEditorHandle {
  closeSkillEditor()
  const restore = saveFocus(document)

  const notify = (kind: 'info' | 'success' | 'warning', title: string): void => {
    deps.notify?.(kind, title)
  }

  // The parsed initial draft: the form prefills from it and its declared
  // inputs ride the M87 model verbatim (round-trip, never re-modeled).
  const initial = parseSkillEditorDraft(initialRaw ?? '', '')
  let draft: SkillEditorDraft = initial.ok
    ? initial.draft
    : { name: '', description: '', body: initialRaw ?? '' }

  const host = el('vexel-skill-editor', { 'data-vexel-ui': 'true' })
  const shadow = host.attachShadow({ mode: 'open' })
  const style = el('style')
  style.textContent = PANEL_CSS
  const panel = el('div', { class: 'panel', role: 'dialog', 'aria-label': t`Skill editor` })

  const head = el('div', { class: 'head' })
  const title = el('h2')
  title.textContent = t`Skill editor`
  const closeBtn = el('button', {
    type: 'button',
    class: 'close',
    'aria-label': t`Close skill editor`,
  })
  closeBtn.textContent = '×'
  head.append(title, closeBtn)

  // The schema-aware frontmatter form (SKILL_EDITOR_FIELDS renders these).
  const nameField = el('input', { type: 'text', 'aria-label': t`Skill name`, value: draft.name })
  const descField = el('input', {
    type: 'text',
    'aria-label': t`Description`,
    value: draft.description,
  })
  const tagsField = el('input', {
    type: 'text',
    'aria-label': t`Tags (comma-separated)`,
    value: (draft.tags ?? []).join(', '),
  })
  const triggersField = el('input', {
    type: 'text',
    'aria-label': t`Triggers (comma-separated)`,
    value: (draft.triggers ?? []).join(', '),
  })
  const licenseField = el('input', {
    type: 'text',
    'aria-label': t`License`,
    value: draft.license ?? '',
  })
  const formRow = el('div', { class: 'row' })
  const nameLabel = el('label')
  nameLabel.append(t`Name`, nameField)
  const descLabel = el('label')
  descLabel.append(t`Description`, descField)
  const tagsLabel = el('label')
  tagsLabel.append(t`Tags`, tagsField)
  const triggersLabel = el('label')
  triggersLabel.append(t`Triggers`, triggersField)
  const licenseLabel = el('label')
  licenseLabel.append(t`License`, licenseField)
  formRow.append(nameLabel, descLabel, tagsLabel, triggersLabel, licenseLabel)

  const bodyField = el('textarea', { 'aria-label': t`Skill body` })
  bodyField.value = draft.body

  // The variables palette: declared inputs first, then the built-ins.
  const palette = el('div', { class: 'row', role: 'toolbar', 'aria-label': t`Variables palette` })
  const paletteEntries = variablePaletteEntries(draft.inputs)
  const bodyInsert = (token: string): void => {
    const at = bodyField.selectionStart ?? bodyField.value.length
    const next =
      bodyField.value.slice(0, at) + token + bodyField.value.slice(bodyField.selectionEnd ?? at)
    bodyField.value = next
    bodyField.dispatchEvent(new Event('input', { bubbles: true }))
  }
  for (const entry of paletteEntries.slice(0, 14)) {
    const chip = el('button', {
      type: 'button',
      class: 'chip',
      'aria-label': t`Insert ${entry.token}`,
      title: entry.label,
    })
    chip.textContent = entry.token
    chip.addEventListener('click', () => bodyInsert(entry.token))
    palette.append(chip)
  }

  // The declared-input sample fields (the M87 form model, sample mode).
  const sampleRow = el('div', { class: 'row' })
  const sampleValues: Record<string, string> = {}
  for (const input of draft.inputs ?? []) {
    const field = el('input', {
      type: 'text',
      'aria-label': t`Sample value for ${input.id}`,
      placeholder: input.prompt ?? input.id,
    })
    field.addEventListener('input', () => {
      sampleValues[input.id] = field.value
      refreshPreview()
    })
    const label = el('label')
    label.append(t`Sample: ${input.id}`, field)
    sampleRow.append(label)
  }

  const lint = el('div', { class: 'lint', role: 'status', 'aria-label': t`Lint feedback` })
  const preview = el('div', {
    class: 'preview',
    role: 'region',
    'aria-label': t`Preview`,
  })
  const meter = el('span', { class: 'meter', 'aria-label': t`Token estimate` })
  const meterRow = el('div', { class: 'row' })
  meterRow.append(meter)

  const actions = el('div', { class: 'row' })
  const saveBtn = el('button', { type: 'button', 'aria-label': t`Save skill` })
  saveBtn.textContent = t`Save skill`
  const testRunBtn = el('button', {
    type: 'button',
    'aria-label': t`Test run (insert without sending)`,
  })
  testRunBtn.textContent = t`Test run`
  // M147 ("Link generator in UI."): the share link is built from the
  // CURRENT editor text through the core generator — an invalid skill
  // refuses with the named reason instead of emitting an unparsable
  // link; the exact URL lands on the clipboard.
  const shareBtn = el('button', {
    type: 'button',
    'aria-label': t`Copy share link (web+vexel://)`,
  })
  shareBtn.textContent = t`Copy share link`
  shareBtn.addEventListener('click', () => {
    const raw = assembleSkillMarkdown(draft)
    void generateSkillShareLink(raw).then((res) => {
      if (!res.ok) {
        notify('warning', t`Share link refused: ${res.error}`)
        return
      }
      void navigator.clipboard
        ?.writeText(res.url)
        .then(() => notify('success', t`Share link copied — the receiver reviews before install.`))
        .catch(() => notify('warning', t`The clipboard refused the share link.`))
    })
  })
  actions.append(saveBtn, testRunBtn, shareBtn)

  panel.append(head, formRow, bodyField, palette, sampleRow, lint, preview, meterRow, actions)
  shadow.append(style, panel)
  document.body.append(host)

  // --- the live state machine: one parse → lint + preview + save gate ---

  const setLint = (violations: readonly SkillViolation[], warnings: readonly string[]): void => {
    lint.textContent = ''
    for (const v of violations) {
      const line = el('span', { class: 'bad' })
      line.textContent = v.code + ' [' + v.field + ']: ' + v.reason
      lint.append(line, el('br'))
    }
    for (const w of warnings) {
      const line = el('span', { class: 'warn' })
      line.textContent = w
      lint.append(line, el('br'))
    }
    if (violations.length === 0 && warnings.length === 0) {
      lint.textContent = t`No issues — the skill passes the Skills v2 validator.`
    }
  }

  const refreshPreview = (): void => {
    const raw = assembleSkillMarkdown(draft)
    const plan = planSkillPreview(raw, sampleValues)
    if (plan.ok) {
      preview.textContent = plan.text
      meter.textContent = String(plan.tokens)
    } else {
      preview.textContent = ''
      meter.textContent = '—'
    }
    // Save affordances ride the SAME parse ("Invalid skills cannot be
    // saved without override."): violations keep the plain Save from
    // writing and expose the explicit override button; the PATH refusal
    // never offers one (there is no safe directory to force).
    overrideBtn?.remove()
    overrideBtn = null
    const savePlan = planSkillSave(raw, { force: false })
    if (!savePlan.ok && savePlan.code === 'VIOLATIONS') {
      overrideBtn = el('button', {
        type: 'button',
        'aria-label': t`Override and save skill`,
      })
      overrideBtn.textContent = t`Save anyway (override)`
      overrideBtn.addEventListener('click', () => attemptSave(true))
      actions.append(overrideBtn)
    }
    const parsed = parseSkillEditorDraft(raw, '')
    setLint(parsed.ok ? [] : parsed.violations, parsed.ok ? parsed.warnings : [])
  }

  const readForm = (): void => {
    const tags = tagsField.value
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item !== '')
    const triggers = triggersField.value
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item !== '')
    const inputs = draft.inputs
    draft = {
      name: nameField.value.trim(),
      description: descField.value.trim(),
      ...(tags.length > 0 ? { tags } : {}),
      ...(triggers.length > 0 ? { triggers } : {}),
      ...(licenseField.value.trim() !== '' ? { license: licenseField.value.trim() } : {}),
      ...(inputs !== undefined ? { inputs } : {}),
      body: bodyField.value,
    }
  }

  const refreshAll = (): void => {
    readForm()
    refreshPreview()
  }
  for (const field of [nameField, descField, tagsField, triggersField, licenseField, bodyField]) {
    field.addEventListener('input', refreshAll)
  }

  // --- the actions ---

  let closed = false
  let overrideBtn: HTMLButtonElement | null = null

  const close = (): void => {
    if (closed) return
    closed = true
    openHandle = null
    // Focus returns to the opener BEFORE the host leaves the DOM —
    // removing a focused host would otherwise leave activeElement unset.
    restore()
    host.remove()
  }
  closeBtn.addEventListener('click', close)
  const onKeydown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.stopPropagation()
      close()
    }
  }
  panel.addEventListener('keydown', onKeydown)

  const attemptSave = (force: boolean): void => {
    const raw = assembleSkillMarkdown(draft)
    const plan = planSkillSave(raw, { force })
    if (!plan.ok) {
      if (plan.code === 'PATH') {
        notify('warning', plan.reason ?? t`No safe skills directory for this name.`)
        return
      }
      notify('warning', t`The skill has validation errors — save with override or fix them.`)
      return
    }
    void deps
      .saveSkill({ raw, name: plan.name, relPath: plan.relPath, force })
      .then((result) => {
        if (result.ok) {
          notify('success', t`Skill saved to ${plan.relPath}`)
          close()
        } else {
          notify('warning', result.reason)
        }
      })
      .catch((err: unknown) => {
        notify('warning', err instanceof Error ? err.message : String(err))
      })
  }
  saveBtn.addEventListener('click', () => attemptSave(false))

  // Test-run: dispatch the M87 insertion seam with the SAME source and
  // values the preview rendered. No send seam exists in this module.
  testRunBtn.addEventListener('click', () => {
    const raw = assembleSkillMarkdown(draft)
    const plan = planSkillPreview(raw, sampleValues)
    if (!plan.ok) {
      notify('warning', plan.reason)
      return
    }
    const detail: TemplateInsertDetail = {
      source: draft.body,
      inputs: draft.inputs ?? [],
      values: { ...sampleValues },
    }
    document.dispatchEvent(new CustomEvent(TEMPLATE_INSERT_EVENT, { detail }))
    notify('success', t`Rendered skill inserted into the composer — nothing was sent.`)
  })

  refreshAll()
  nameField.focus()
  openHandle = { close }

  return {
    close: () => {
      close()
    },
  }
}

/** Close the open editor, if any (idempotent). */
export function closeSkillEditor(): void {
  openHandle?.close()
  openHandle = null
}

/**
 * The rpc-backed save port: the payload rides `skills.save` over the M2
 * wire to the bridge `/v1/skills/save` route (the same planSkillSave gate
 * the companion `skills save` command answers).
 */
export function rpcSkillSavePort(
  rpcFn: typeof rpc
): (payload: SkillEditorSavePayload) => Promise<SkillSaveResult> {
  return async (payload) => {
    const res = (await rpcFn('skills.save', { raw: payload.raw, force: payload.force })) as {
      ok?: boolean
      error?: string
    }
    return res.ok === true
      ? { ok: true }
      : { ok: false, reason: res.error ?? 'the save was refused' }
  }
}

/**
 * The registered feature body (registry.ts lazy-chunks this module):
 * opens the editor on the `vexel-skill-editor-open` seam and the
 * Alt+Shift+E chord, gated by the `features.skillEditor` kill switch the
 * registry checks before init. Returns the M6 dispose.
 */
export function initSkillEditor(ctx: FeatureContext): () => void {
  const open = (detail?: SkillEditorOpenDetail): void => {
    openSkillEditor(
      {
        saveSkill: rpcSkillSavePort(rpc),
        notify: (kind, title) => ctx.ui.notify({ kind, title }),
      },
      detail?.raw
    )
  }
  const onOpenEvent = (event: Event): void => {
    open((event as CustomEvent<SkillEditorOpenDetail>).detail)
  }
  const onKeydown = (event: KeyboardEvent): void => {
    if (event.altKey && event.shiftKey && (event.key === 'E' || event.key === 'e')) {
      event.preventDefault()
      open()
    }
  }
  document.addEventListener(SKILL_EDITOR_OPEN_EVENT, onOpenEvent)
  document.addEventListener('keydown', onKeydown)
  return () => {
    document.removeEventListener(SKILL_EDITOR_OPEN_EVENT, onOpenEvent)
    document.removeEventListener('keydown', onKeydown)
    closeSkillEditor()
  }
}
