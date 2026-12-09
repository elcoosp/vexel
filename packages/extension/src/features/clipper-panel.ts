/**
 * clipper-panel — the M129 web-clipper preview card (the DOM layer).
 *
 *   M129 (milestones/M129.md): "Capture the current page or selection as
 *   clean Markdown (readability extraction) with explicit user action and
 *   secret/PII scanning."
 *
 * Scope lines pinned here (quoted verbatim):
 *   - "Preview and edit before attach." — the card IS the preview: the
 *     harvested outline renders as Markdown into an EDITABLE textarea and
 *     the attach decision consumes exactly the edited bytes (the pure
 *     planClipRun scans the textarea's value, never the captured snapshot).
 *   - "Respect sensitive page warnings (banking, email) with confirmation."
 *     — a sensitive capture opens with a warning row and the Attach action
 *     refuses until the explicit confirm click.
 *   - "Source URL and timestamp header." — the header lines render in the
 *     editable preview too, so what the user reads is what attaches.
 *
 * The card rides the background's `clip-page` command (the ONLY producer —
 * background/clipper-net.ts): the message carries the raw outline and the
 * sensitive verdict; this panel normalizes it through the pure seam
 * (`normalizeClipOutline` → `buildClipMarkdown`), gates the attach through
 * `planClipRun` (gesture + sensitive confirm + caps + the M18 outbound
 * secret policy over `secrets.scanMode`), and inserts into the composer —
 * clipboard fallback when no composer exists, the snippet-panel pattern.
 *
 * The feature is registered (`clipper`, the M6 kill switch
 * `features.clipper`, default on): the runtime message listener is only
 * installed while the feature is enabled — a disabled feature never opens
 * the card, and the background independently refuses the command (the M6
 * wire-gate discipline).
 */
import { t } from '@lingui/core/macro'
import '../i18n'
import { announce, saveFocus } from '@vexel/ui'
import type { SecretFinding } from '@vexel/core'
import { getSettingsSnapshot } from '../settings/store.ts'
import type { FeatureContext } from './host'
import type { NotifyFn } from './notify-queue'
import { UI_FONT_SANS, UI_RADII } from './ui-tokens'
import {
  buildClipMarkdown,
  normalizeClipOutline,
  planClipRun,
  type ClipRawBlock,
  type ClipRawOutline,
  type ClipSensitiveReason,
  type ClipRunPlan,
} from './web-clipper.ts'
import { CLIPPER_MESSAGE_TYPE, type ClipperPresentMessage } from '../background/clipper-net'

const CARD_CSS = `
:host { all: initial; }
.card {
  position: fixed; top: 60px; right: 16px; z-index: 2147483645;
  width: min(470px, calc(100vw - 32px)); max-height: min(74vh, 600px);
  display: flex; flex-direction: column; overflow: hidden;
  background: var(--vx-surface, #fff); color: var(--vx-on-surface, #1f1f1f);
  border: 1px solid var(--vx-border, #dadce0); border-radius: ${UI_RADII.card};
  box-shadow: var(--vx-shadow-floating, 0 12px 32px rgba(15, 23, 42, 0.14));
  font-family: ${UI_FONT_SANS}; font-size: 12.5px;
}
.head { display: flex; align-items: center; justify-content: space-between; padding: 10px 12px 6px; font-weight: 600; }
.close { appearance: none; border: none; background: transparent; color: var(--vx-on-surface-muted, #5f6368); font-size: 15px; cursor: pointer; padding: 2px 6px; border-radius: 999px; }
.close:hover, .close:focus-visible { background: var(--vx-surface-hover, #f1f3f4); }
.close:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--vx-accent-soft, rgba(26, 115, 232, 0.4)); }
.warn { display: flex; align-items: center; gap: 8px; margin: 0 12px 8px; padding: 8px 10px; border: 1px solid #fdd663; background: #fef7e0; border-radius: 10px; color: #7a5c00; font-size: 11.5px; }
.warn button { appearance: none; border: 1px solid #b97508; background: transparent; color: #b97508; font: inherit; font-size: 11px; font-weight: 600; padding: 3px 10px; border-radius: 999px; cursor: pointer; }
.warn button:focus-visible { outline: none; box-shadow: 0 0 0 2px rgba(185, 117, 8, 0.35); }
.src { padding: 0 12px 6px; color: var(--vx-on-surface-muted, #80868b); font-size: 10.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.editor { flex: 1; min-height: 180px; margin: 0 12px 8px; padding: 8px 10px; border: 1px solid var(--vx-border, #dadce0); border-radius: 10px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; line-height: 1.45; resize: vertical; background: var(--vx-surface, #fff); color: var(--vx-on-surface, #1f1f1f); }
.editor:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--vx-accent-soft, rgba(26, 115, 232, 0.4)); }
.actions { display: flex; gap: 6px; padding: 0 12px 12px; align-items: center; }
.actions button { appearance: none; border: 1px solid var(--vx-border, #dadce0); background: var(--vx-surface, #fff); color: var(--vx-accent, #1a73e8); font: inherit; font-size: 11.5px; font-weight: 600; padding: 5px 12px; border-radius: 999px; cursor: pointer; }
.actions button:hover, .actions button:focus-visible { background: var(--vx-surface-hover, #f1f3f4); }
.actions button:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--vx-accent-soft, rgba(26, 115, 232, 0.4)); }
.actions button.attach { border-color: var(--vx-accent, #1a73e8); }
.actions button:disabled { opacity: 0.55; cursor: default; }
.actions .spacer { flex: 1; }
.actions .note { color: var(--vx-on-surface-muted, #80868b); font-size: 10px; }
`

let openPanelHandle: ClipperPanelHandle | null = null

export interface ClipperCardDeps {
  /** The harvested raw outline (background/clipper-net.ts). */
  raw: ClipRawOutline
  sourceUrl: string
  capturedAt: number
  sensitiveReason: ClipSensitiveReason | null
  notify: NotifyFn
  /** The composer insert seam (tests stub it; null → clipboard fallback). */
  insert?: (content: string) => 'inserted' | 'copied'
  /** The clipboard seam (tests stub it; production uses navigator). */
  clipboard?: { writeText(text: string): void | Promise<void> }
  /** The M18 outbound scan mode (`secrets.scanMode`). */
  secretMode?: 'off' | 'warn' | 'redact' | 'block'
  /** The gesture evidence — the card only opens from the command path. */
  gesture?: boolean
}

export interface ClipperPanelHandle {
  close: () => void
  /** The last attach verdict (tests). */
  lastPlan: () => ClipRunPlan | null
}

export function getOpenClipperPanel(): ClipperPanelHandle | null {
  return openPanelHandle
}

export function closeClipperPanel(): void {
  openPanelHandle?.close()
}

const FALLBACK_CLIPBOARD = {
  writeText: (text: string) => navigator.clipboard?.writeText(text),
}

/** The composer insert seam — the same M34 activate path the panel uses. */
export function insertIntoComposer(content: string): 'inserted' | 'copied' {
  const composer = document.querySelector<HTMLElement>('textarea, [contenteditable="true"]')
  if (composer === null) return 'copied'
  if (composer instanceof HTMLTextAreaElement) {
    composer.value = composer.value === '' ? content : composer.value + '\n\n' + content
    composer.dispatchEvent(new Event('input', { bubbles: true }))
  } else {
    composer.focus()
    document.execCommand('insertText', false, content)
  }
  return 'inserted'
}

/** The sensitive reason → the localized warning line. */
function sensitiveWarningLine(reason: ClipSensitiveReason): string {
  if (reason === 'banking') return t`This page looks like a banking or payments site.`
  if (reason === 'webmail') return t`This page looks like an email inbox.`
  return t`This page looks like a health or medical portal.`
}

/**
 * The preview card: normalize → editable preview → attach through the
 * pure run table. Nothing is stored — the capture lives only in this
 * card's memory until the user attaches, copies or dismisses it.
 */
export function openClipperCard(deps: ClipperCardDeps): ClipperPanelHandle {
  closeClipperPanel()
  const restore = saveFocus(document)
  const clipboard = deps.clipboard ?? FALLBACK_CLIPBOARD
  const secretMode = deps.secretMode ?? 'warn'
  const meta = { sourceUrl: deps.sourceUrl, capturedAt: deps.capturedAt }

  const host = document.createElement('vexel-clipper')
  host.setAttribute('data-vexel-ui', 'true')
  const shadow = host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = CARD_CSS
  const card = document.createElement('div')
  card.className = 'card'
  card.setAttribute('role', 'dialog')
  card.setAttribute('aria-label', t`Web clipper`)

  const head = document.createElement('div')
  head.className = 'head'
  const title = document.createElement('span')
  title.textContent = t`Web clipper`
  const closeBtn = document.createElement('button')
  closeBtn.type = 'button'
  closeBtn.className = 'close'
  closeBtn.setAttribute('aria-label', t`Close clip preview`)
  closeBtn.textContent = '×'
  head.append(title, closeBtn)

  // The sensitive warning row — the confirmation gate lives here.
  let confirmedSensitive = deps.sensitiveReason === null
  const warnRow = document.createElement('div')
  warnRow.className = 'warn'
  warnRow.setAttribute('role', 'note')
  const warnText = document.createElement('span')
  const confirmBtn = document.createElement('button')
  confirmBtn.type = 'button'
  confirmBtn.textContent = t`Clip anyway`

  const src = document.createElement('div')
  src.className = 'src'
  src.textContent = deps.sourceUrl

  const editor = document.createElement('textarea')
  editor.className = 'editor'
  editor.setAttribute('aria-label', t`Clip preview — edit before attaching`)
  editor.spellcheck = false

  const renderPreview = (): void => {
    const outline = normalizeClipOutline(deps.raw, meta)
    editor.value = buildClipMarkdown(outline, meta)
  }
  renderPreview()

  const actions = document.createElement('div')
  actions.className = 'actions'
  const attachBtn = document.createElement('button')
  attachBtn.type = 'button'
  attachBtn.className = 'attach'
  attachBtn.textContent = t`Attach to composer`
  const copyBtn = document.createElement('button')
  copyBtn.type = 'button'
  copyBtn.textContent = t`Copy`
  const spacer = document.createElement('span')
  spacer.className = 'spacer'
  const note = document.createElement('span')
  note.className = 'note'
  note.textContent = t`Nothing is stored — the clip lives in this card only.`
  actions.append(attachBtn, copyBtn, spacer, note)

  const syncSensitive = (): void => {
    if (deps.sensitiveReason === null) return
    if (confirmedSensitive) {
      warnRow.remove()
      attachBtn.disabled = false
    } else {
      warnText.textContent = sensitiveWarningLine(deps.sensitiveReason)
      if (warnText.parentElement !== warnRow) warnRow.prepend(warnText)
      if (confirmBtn.parentElement !== warnRow) warnRow.append(confirmBtn)
      attachBtn.disabled = true
    }
  }
  syncSensitive()

  card.append(head)
  if (deps.sensitiveReason !== null) card.append(warnRow)
  card.append(src, editor, actions)
  shadow.append(style, card)
  document.body.append(host)
  announce(t`Page clipped — review before attaching`)

  let closed = false
  let lastPlan: ClipRunPlan | null = null

  const close = (): void => {
    if (closed) return
    closed = true
    host.remove()
    restore()
    openPanelHandle = null
  }
  const handle: ClipperPanelHandle = {
    close,
    lastPlan: () => lastPlan,
  }
  openPanelHandle = handle
  closeBtn.addEventListener('click', close)
  host.addEventListener('keydown', (ev) => {
    if ((ev as KeyboardEvent).key === 'Escape') {
      ev.stopPropagation()
      close()
    }
  })

  confirmBtn.addEventListener('click', () => {
    confirmedSensitive = true
    syncSensitive()
  })

  const notifyFindings = (findings: readonly SecretFinding[]): void => {
    if (findings.length === 0) return
    deps.notify({
      kind: 'warning',
      title:
        t`Secret findings attached (${String(findings.length)})` +
        ' — ' +
        t`review the scan rules before sending.`,
    })
  }

  attachBtn.addEventListener('click', () => {
    const plan = planClipRun({
      gesture: deps.gesture !== false,
      sensitiveReason: deps.sensitiveReason,
      confirmedSensitive,
      markdown: editor.value,
      secretMode,
    })
    lastPlan = plan
    if (!plan.ok) {
      if (plan.reason === 'gesture-required') {
        deps.notify({ kind: 'error', title: t`Clip refused — no user gesture.` })
      } else if (plan.reason === 'sensitive-confirm-required') {
        deps.notify({ kind: 'warning', title: t`Confirm the sensitive-page warning first.` })
      } else if (plan.reason === 'empty') {
        deps.notify({ kind: 'warning', title: t`Nothing to attach — the clip is empty.` })
      } else if (plan.reason === 'over-cap') {
        deps.notify({ kind: 'warning', title: t`The clip is over the size cap — trim it first.` })
      } else {
        deps.notify({
          kind: 'error',
          title: t`Attach blocked — secrets found and the scan mode blocks them.`,
        })
      }
      return
    }
    const text = plan.markdown
    const outcome = deps.insert?.(text) ?? 'copied'
    if (outcome === 'copied') {
      void Promise.resolve(clipboard.writeText(text))
        .then(() => {
          deps.notify({
            kind: plan.redacted ? 'warning' : 'info',
            title: plan.redacted
              ? t`Clip attached with redactions — copied instead.`
              : t`Clip copied — no composer found.`,
          })
          notifyFindings(plan.secretFindings)
        })
        .catch(() => {
          deps.notify({ kind: 'warning', title: t`Clipboard unavailable — copy from the card.` })
        })
      close()
      return
    }
    deps.notify({
      kind: plan.redacted ? 'warning' : 'success',
      title: plan.redacted ? t`Clip attached with redactions.` : t`Clip attached to the composer.`,
    })
    notifyFindings(plan.secretFindings)
    close()
  })

  copyBtn.addEventListener('click', () => {
    void Promise.resolve(clipboard.writeText(editor.value))
      .then(() => deps.notify({ kind: 'success', title: t`Clip copied.` }))
      .catch(() =>
        deps.notify({ kind: 'warning', title: t`Clipboard unavailable — copy from the card.` })
      )
  })

  return handle
}

// ---------------------------------------------------------------------------
// The feature init (the M6 registry entry listens for the wire message)
// ---------------------------------------------------------------------------

/**
 * True when the message is a clipper present message (the shape check the
 * listener runs before anything else).
 */
export function isClipperPresentMessage(message: unknown): message is ClipperPresentMessage {
  return (
    !!message &&
    typeof message === 'object' &&
    (message as { type?: string }).type === CLIPPER_MESSAGE_TYPE &&
    typeof (message as { sourceUrl?: unknown }).sourceUrl === 'string' &&
    Array.isArray((message as { blocks?: unknown }).blocks)
  )
}

/** The registry entry's init: the runtime-message listener + the card. */
export function initClipper(ctx: FeatureContext): () => void {
  const onMessage = (message: unknown): void => {
    // The kill switch is checked live (the M6 dispose contract): a
    // disabled feature answers the message with nothing.
    if (!getSettingsSnapshot().features.clipper) return
    if (!isClipperPresentMessage(message)) return
    const blocks = message.blocks as ClipRawBlock[]
    openClipperCard({
      raw: { title: message.title, blocks },
      sourceUrl: message.sourceUrl,
      capturedAt: message.capturedAt,
      sensitiveReason: (message.sensitiveReason as ClipSensitiveReason | null) ?? null,
      notify: ctx.ui.notify,
      insert: insertIntoComposer,
      secretMode: getSettingsSnapshot().secrets.scanMode,
      gesture: true,
    })
  }
  const chromeApi = (
    globalThis as unknown as {
      chrome?: {
        runtime?: {
          onMessage?: {
            addListener?: (fn: (message: unknown) => void) => void
            removeListener?: (fn: (message: unknown) => void) => void
          }
        }
      }
    }
  ).chrome?.runtime?.onMessage
  chromeApi?.addListener?.(onMessage)
  return () => {
    chromeApi?.removeListener?.(onMessage)
    closeClipperPanel()
  }
}
