import { t } from '@lingui/core/macro'
import '../i18n'
import { announce, saveFocus } from '@vexel/ui'
import { rpc } from '@vexel/protocol'

/**
 * ai-manager-panel — the M105 model manager surface.
 *
 *   M105 scope: "Model manager UI: sizes, download, delete, storage usage,
 *   verification by hash." Acceptance criteria pinned here:
 *   - "Downloads require explicit consent and show size." → every row
 *     renders the size line (the byte figure, or the browser-managed
 *     notice when the platform reports its own), and the Download action
 *     carries the explicit-consent checkbox state — the background's pure
 *     table independently refuses a download missing either gate.
 *   - "Every AI feature degrades gracefully when no model is available."
 *     → the capability rows show the typed state + the engine that would
 *     serve a run right now, so a browser without any built-in model
 *     answers honest states instead of errors.
 *
 * Privacy statement (scope: "Privacy statement: no content leaves the
 * device"): the panel states it in the footer, and the unit suite pins the
 * egress scan over the engine sources + the zero-fetch inference run.
 *
 * A11y (M31 seam): role="dialog", focus save/restore, Escape closes,
 * polite live-region announcements; the wrapper carries
 * `data-vexel-ui="true"` in an open ShadowRoot (AGENTS.md §3B).
 */

export interface AiManagerPanelHandle {
  close(): void
}

const PANEL_CSS = `
.panel {
  position: fixed;
  top: 16px;
  right: 16px;
  z-index: 2147483646;
  width: min(460px, calc(100vw - 32px));
  max-height: min(80vh, 620px);
  display: flex;
  flex-direction: column;
  background: var(--vx-surface, #fff);
  color: var(--vx-on-surface, #1f1f1f);
  border: 1px solid var(--vx-border, #dadce0);
  border-radius: 14px;
  box-shadow: var(--vx-shadow-floating, 0 12px 32px rgba(15, 23, 42, 0.14));
  font-family: var(--vx-font-sans, "Google Sans", -apple-system, sans-serif);
  font-size: 12.5px;
  overflow: hidden;
}
.head { display: flex; align-items: center; justify-content: space-between; padding: 10px 12px 6px; font-weight: 600; }
.body { overflow-y: auto; padding: 0 12px 12px; display: flex; flex-direction: column; gap: 6px; }
.sub { color: var(--vx-on-surface-muted, #80868b); font-size: 11px; padding: 2px 0 2px; text-transform: uppercase; letter-spacing: 0.04em; }
.row { display: flex; flex-direction: column; gap: 3px; padding: 8px 10px; border: 1px solid var(--vx-border-subtle, #eceff1); border-radius: 10px; }
.row-top { display: flex; align-items: center; gap: 6px; }
.label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
.badge { font-size: 10.5px; font-weight: 600; padding: 1px 8px; border-radius: 999px; border: 1px solid var(--vx-border, #dadce0); color: var(--vx-on-surface-muted, #80868b); white-space: nowrap; }
.badge[data-state='available'], .badge[data-state='ready'] { color: var(--vx-success, #188038); border-color: var(--vx-success, #188038); }
.badge[data-state='downloadable'], .badge[data-state='downloading'] { color: var(--vx-accent, #1a73e8); border-color: var(--vx-accent, #1a73e8); }
.badge[data-state='failed'], .badge[data-state='unavailable'] { color: var(--vx-on-surface-muted, #80868b); }
.meta { color: var(--vx-on-surface-muted, #80868b); font-size: 11px; }
.size { color: var(--vx-on-surface-muted, #80868b); font-size: 11px; }
.btns { display: flex; gap: 2px; flex-wrap: wrap; align-items: center; }
.btns button, .close {
  appearance: none; border: none; background: transparent; color: var(--vx-accent, #1a73e8);
  font: inherit; font-size: 11.5px; font-weight: 600; padding: 3px 6px; border-radius: 999px; cursor: pointer;
}
.btns button[data-act='remove'] { color: var(--vx-danger, #d93025); }
.btns button:disabled { color: var(--vx-on-surface-muted, #80868b); cursor: default; }
.consent { display: flex; gap: 6px; align-items: center; font-size: 11px; color: var(--vx-on-surface-muted, #80868b); }
.storage { color: var(--vx-on-surface-muted, #80868b); font-size: 11px; padding: 2px 0; }
.privacy { color: var(--vx-on-surface-muted, #80868b); font-size: 11px; border-top: 1px solid var(--vx-border-subtle, #eceff1); padding: 8px 12px; }
.empty { color: var(--vx-on-surface-muted, #80868b); padding: 4px 2px 12px; }
`

let openHandle: AiManagerPanelHandle | null = null

export function getOpenAiManagerPanel(): AiManagerPanelHandle | null {
  return openHandle
}

export function closeAiManagerPanel(): void {
  openHandle?.close()
}

/** Human size line: the byte figure, or the browser-managed notice. */
export function modelSizeLabel(bytes: number | null): string {
  if (bytes === null)
    return t`Downloaded and managed by your browser — size reported at install time.`
  if (bytes < 1024) return t`${String(bytes)} B`
  if (bytes < 1024 * 1024) return t`${String(Math.round(bytes / 1024))} kB`
  return t`${String((bytes / (1024 * 1024)).toFixed(1))} MB`
}

interface WireModel {
  id: string
  kind: string
  api?: string
  label: string
  state: string
  bytes?: number
  sha256?: string
  updatedAt: number
}

interface WireCapability {
  api: string
  state: string
  engine: string
}

interface ManagerSnapshot {
  capabilities?: { apis: WireCapability[]; fallback: boolean }
  models?: { models: WireModel[]; usage?: { usage: number; quota: number } | null }
  error?: string
}

/** The state badge word per capability/model row. */
function stateLabel(state: string): string {
  switch (state) {
    case 'available':
      return t`available`
    case 'downloadable':
      return t`downloadable`
    case 'downloading':
      return t`downloading`
    case 'ready':
      return t`ready`
    case 'unavailable':
      return t`unavailable`
    case 'registered':
      return t`not downloaded`
    case 'failed':
      return t`failed`
    default:
      return state
  }
}

export function openAiManagerPanel(): AiManagerPanelHandle {
  closeAiManagerPanel()
  const restore = saveFocus(document)

  const host = document.createElement('vexel-ai-manager')
  host.setAttribute('data-vexel-ui', 'true')
  const shadow = host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = PANEL_CSS
  const panel = document.createElement('div')
  panel.className = 'panel'
  panel.setAttribute('role', 'dialog')
  panel.setAttribute('aria-label', t`AI models`)

  const head = document.createElement('div')
  head.className = 'head'
  const title = document.createElement('span')
  title.textContent = t`AI models`
  const closeBtn = document.createElement('button')
  closeBtn.type = 'button'
  closeBtn.className = 'close'
  closeBtn.setAttribute('aria-label', t`Close AI model manager`)
  closeBtn.textContent = '×'
  head.append(title, closeBtn)

  const body = document.createElement('div')
  body.className = 'body'

  const capsHead = document.createElement('div')
  capsHead.className = 'sub'
  capsHead.textContent = t`Built-in AI`

  const capsBox = document.createElement('div')
  capsBox.className = 'rows-capabilities'
  capsBox.style.display = 'flex'
  capsBox.style.flexDirection = 'column'
  capsBox.style.gap = '6px'

  const modelsHead = document.createElement('div')
  modelsHead.className = 'sub'
  modelsHead.textContent = t`Models and engines`

  const modelsBox = document.createElement('div')
  modelsBox.style.display = 'flex'
  modelsBox.style.flexDirection = 'column'
  modelsBox.style.gap = '6px'

  const storage = document.createElement('div')
  storage.className = 'storage'

  const live = document.createElement('div')
  live.setAttribute('aria-live', 'polite')
  live.setAttribute('role', 'status')
  live.className = 'vx-sr-only'

  const privacy = document.createElement('div')
  privacy.className = 'privacy'
  privacy.textContent = t`Runs on this device only — nothing you send is uploaded by Vexel.`

  body.append(capsHead, capsBox, modelsHead, modelsBox, storage)
  panel.append(head, body, privacy, live)
  shadow.append(style, panel)
  document.body.append(host)
  announce(t`AI model manager opened`)

  let closed = false

  const close = (): void => {
    if (closed) return
    closed = true
    openHandle = null
    host.remove()
    restore()
  }
  closeBtn.addEventListener('click', close)
  const onKeyDown = (ev: Event): void => {
    if ((ev as KeyboardEvent).key === 'Escape') {
      ev.stopPropagation()
      close()
    }
  }
  host.addEventListener('keydown', onKeyDown, true)

  const render = (snapshot: ManagerSnapshot): void => {
    capsBox.textContent = ''
    modelsBox.textContent = ''
    if (snapshot.error) {
      const empty = document.createElement('div')
      empty.className = 'empty'
      empty.textContent = t`AI layer is unavailable` + ' (' + snapshot.error + ').'
      capsBox.append(empty)
      return
    }
    const caps = snapshot.capabilities?.apis ?? []
    for (const cap of caps) {
      const row = document.createElement('div')
      row.className = 'row'
      row.dataset.api = cap.api
      const top = document.createElement('div')
      top.className = 'row-top'
      const label = document.createElement('span')
      label.className = 'label'
      label.textContent = cap.api
      const badge = document.createElement('span')
      badge.className = 'badge'
      badge.dataset.state = cap.state
      badge.textContent = stateLabel(cap.state)
      top.append(label, badge)
      const meta = document.createElement('div')
      meta.className = 'meta'
      meta.textContent =
        cap.engine === 'native'
          ? t`Built-in model`
          : cap.engine === 'fallback'
            ? t`Bundled local engine`
            : t`No engine available yet`
      row.append(top, meta)
      capsBox.append(row)
    }

    const models = snapshot.models?.models ?? []
    for (const model of models) {
      const row = document.createElement('div')
      row.className = 'row'
      row.dataset.model = model.id
      const top = document.createElement('div')
      top.className = 'row-top'
      const label = document.createElement('span')
      label.className = 'label'
      label.textContent = model.label
      const badge = document.createElement('span')
      badge.className = 'badge'
      badge.dataset.state = model.state
      badge.textContent = stateLabel(model.state)
      top.append(label, badge)
      // The size line is ALWAYS rendered (the size-must-be-shown gate).
      const size = document.createElement('div')
      size.className = 'size'
      size.dataset.size = 'true'
      size.textContent = modelSizeLabel(model.bytes ?? null)
      row.append(top, size)

      const btns = document.createElement('div')
      btns.className = 'btns'
      const consent = document.createElement('label')
      consent.className = 'consent'
      const box = document.createElement('input')
      box.type = 'checkbox'
      box.setAttribute('aria-label', t`I agree to download this model on this device`)
      consent.append(box, document.createTextNode(t`I agree`))
      const downloadBtn = document.createElement('button')
      downloadBtn.type = 'button'
      downloadBtn.textContent = t`Download`
      downloadBtn.disabled = model.state === 'ready' || model.state === 'downloading'
      downloadBtn.addEventListener('click', () => {
        // The explicit consent rides the click; the size was displayed.
        void rpc('ai.modelAct', {
          id: model.id,
          action: 'download',
          consent: box.checked,
          sizeDisplayed: true,
        }).then((res) => {
          if (res.ok && res.value.ok) {
            announce(t`Model ready`)
          } else {
            announce(t`Download refused`)
          }
          void refresh()
        })
      })
      btns.append(consent, downloadBtn)

      const verifyBtn = document.createElement('button')
      verifyBtn.type = 'button'
      verifyBtn.textContent = t`Verify`
      verifyBtn.addEventListener('click', () => {
        void rpc('ai.modelAct', {
          id: model.id,
          action: 'verify',
          consent: undefined,
          sizeDisplayed: undefined,
        }).then((res) => {
          if (res.ok) announce(String(res.value.verdict ?? ''))
          void refresh()
        })
      })
      btns.append(verifyBtn)

      if (model.kind === 'native') {
        const removeBtn = document.createElement('button')
        removeBtn.type = 'button'
        removeBtn.dataset.act = 'remove'
        removeBtn.textContent = t`Remove record`
        removeBtn.addEventListener('click', () => {
          void rpc('ai.modelAct', {
            id: model.id,
            action: 'remove',
            consent: undefined,
            sizeDisplayed: undefined,
          }).then(() => void refresh())
        })
        btns.append(removeBtn)
      }
      row.append(btns)
      modelsBox.append(row)
    }
    if (models.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'empty'
      empty.textContent = t`No models yet.`
      modelsBox.append(empty)
    }

    const usage = snapshot.models?.usage
    if (usage && usage.quota > 0) {
      const mb = (n: number): string => (n / (1024 * 1024)).toFixed(1)
      storage.textContent = t`Storage used ${String(mb(usage.usage))} MB of ${String(mb(usage.quota))} MB`
    } else {
      storage.textContent = ''
    }
  }

  const refresh = async (): Promise<void> => {
    if (closed) return
    const snapshot: ManagerSnapshot = {}
    const caps = await rpc('ai.capabilities', {})
    if (!caps.ok) snapshot.error = caps.error.code
    else snapshot.capabilities = caps.value
    const models = await rpc('ai.models', {})
    if (models.ok) snapshot.models = models.value
    else if (!snapshot.error) snapshot.error = models.error.code
    render(snapshot)
  }

  void refresh()

  const handle: AiManagerPanelHandle = { close: () => close() }
  openHandle = handle
  return handle
}
