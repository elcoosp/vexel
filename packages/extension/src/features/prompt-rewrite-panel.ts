/**
 * prompt-rewrite-panel — the M113 rewrite-assist card + shortcut seam.
 *
 *   M113 (milestones/M113.md): "Offer on-device suggestions to clarify and
 *   structure prompts, shown as a diff the user can accept or reject."
 *   Acceptance criteria pinned in the UI flow:
 *   - "No change applied without explicit accept." — the card reads the
 *     composer draft through the ADAPTER seam (the only DOM authority),
 *     shows the suggestion + M94 LCS diff + rationale, and the composer
 *     text changes ONLY inside the Accept handler
 *     (planRewriteDecision('accept')); Reject discards everything.
 *   - "Rewrites preserve code and attachments verbatim." — the background
 *     discards an AI reply that fails verifyVerbatimSegments; the
 *     deterministic scaffold engine preserves them by construction.
 *   - "Opt-in setting and latency target." — the kill switch IS the
 *     opt-in (`ai.rewriteAssist`, default off); the AI tier deadline is
 *     the 2 s budget, enforced by the pure plan table.
 *
 * The card rides the Alt+Shift+R shortcut (remappable, M37 registry) and
 * reports the explicit verdict to `rewrite.feedback` — finding CODES only,
 * never prompt text — so the local tuner stops offering the checks the
 * user keeps rejecting.
 */
import { t } from '@lingui/core/macro'
import '../i18n'
import { announce, saveFocus } from '@vexel/ui'
import { rpc } from '@vexel/protocol'
import { planRewriteDecision, type RewriteFindingCode } from './prompt-rewrite'
import { getSettingsSnapshot } from '../settings/store'
import { getShortcutCenter } from './shortcut-center'
import type { SiteAdapter } from '../adapters/types'
import type { FeatureContext } from './host'
import type { NotifyFn } from './notify-queue'

export interface PromptRewritePanelDeps {
  adapter?: SiteAdapter
  notify: NotifyFn
}

export interface PromptRewritePanelHandle {
  close: () => void
}

const PANEL_CSS = `
.card {
  position: fixed;
  top: 16px;
  right: 16px;
  z-index: 2147483646;
  width: min(460px, calc(100vw - 32px));
  max-height: min(70vh, 560px);
  display: flex;
  flex-direction: column;
  gap: 6px;
  background: var(--vx-surface, #fff);
  color: var(--vx-on-surface, #1f1f1f);
  border: 1px solid var(--vx-border, #dadce0);
  border-radius: 14px;
  box-shadow: var(--vx-shadow-floating, 0 12px 32px rgba(15, 23, 42, 0.14));
  font-family: var(--vx-font-sans, "Google Sans", -apple-system, sans-serif);
  font-size: 12.5px;
  padding: 10px 12px;
  overflow: hidden;
}
.head { display: flex; align-items: center; justify-content: space-between; font-weight: 600; }
.close { appearance: none; border: none; background: transparent; color: var(--vx-on-surface-muted, #80868b); font: inherit; cursor: pointer; padding: 2px 6px; }
.findings { display: flex; flex-direction: column; gap: 2px; color: var(--vx-on-surface-muted, #80868b); font-size: 11.5px; }
.diff { font-family: var(--vx-font-mono, ui-monospace, monospace); font-size: 11px; line-height: 1.45; max-height: 220px; overflow: auto; border: 1px solid var(--vx-border-subtle, #eceff1); border-radius: 8px; padding: 6px 8px; white-space: pre-wrap; overflow-wrap: anywhere; }
.diff .added { color: var(--vx-success, #188038); }
.diff .removed { color: var(--vx-danger, #d93025); text-decoration: line-through; }
.diff .same { color: var(--vx-on-surface-muted, #80868b); }
.btns { display: flex; gap: 4px; justify-content: flex-end; }
.btns button {
  appearance: none; border: none; background: transparent; color: var(--vx-accent, #1a73e8);
  font: inherit; font-size: 11.5px; font-weight: 600; padding: 3px 8px; border-radius: 999px; cursor: pointer;
}
.btns button.reject { color: var(--vx-on-surface-muted, #80868b); }
.empty { color: var(--vx-on-surface-muted, #80868b); font-size: 11.5px; }
`

let openHandle: PromptRewritePanelHandle | null = null

export function getOpenRewritePanel(): PromptRewritePanelHandle | null {
  return openHandle
}

export function closeRewritePanel(): void {
  openHandle?.close()
}

/** Read the composer draft through the adapter seam (textarea or editable). */
export function readComposerDraft(adapter: SiteAdapter | undefined): string | null {
  const composer = adapter?.composer().value
  if (!composer) return null
  if (composer instanceof HTMLTextAreaElement || composer instanceof HTMLInputElement) {
    return composer.value
  }
  return (composer.innerText ?? composer.textContent ?? '').trim() || null
}

/** The localized rationale line per finding code (the stable slug → copy). */
function rationaleText(code: RewriteFindingCode): string {
  if (code === 'missing-goal') return t`The draft has no explicit ask — state what you want done.`
  if (code === 'missing-constraints')
    return t`No constraints found — add the language, versions, or what must not change.`
  return t`No expected output found — describe the shape of the answer you want.`
}

export function openPromptRewritePanel(deps: PromptRewritePanelDeps): PromptRewritePanelHandle {
  closeRewritePanel()
  const restore = saveFocus(document)

  const host = document.createElement('vexel-prompt-rewrite')
  host.setAttribute('data-vexel-ui', 'true')
  const shadow = host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = PANEL_CSS
  const card = document.createElement('div')
  card.className = 'card'
  card.setAttribute('role', 'dialog')
  card.setAttribute('aria-label', t`Rewrite assist`)

  const head = document.createElement('div')
  head.className = 'head'
  const title = document.createElement('span')
  title.textContent = t`Rewrite assist`
  const closeBtn = document.createElement('button')
  closeBtn.type = 'button'
  closeBtn.className = 'close'
  closeBtn.setAttribute('aria-label', t`Close rewrite assist`)
  closeBtn.textContent = '×'
  head.append(title, closeBtn)

  const body = document.createElement('div')
  card.append(head, body)
  shadow.append(style, card)
  document.body.append(host)

  let closed = false
  const close = (): void => {
    if (closed) return
    closed = true
    host.remove()
    openHandle = null
    restore()
  }
  const handle: PromptRewritePanelHandle = { close }
  openHandle = handle

  closeBtn.addEventListener('click', close)
  const onKeyDown = (ev: Event): void => {
    const kev = ev as KeyboardEvent
    if (kev.key !== 'Escape') return
    host.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  }
  // Escape rides the central keymap for the overlay family (M31 focus seam
  // discipline: one listener on the document, closed here).
  document.addEventListener('keydown', onKeyDown, true)

  const draft = readComposerDraft(deps.adapter)
  if (draft === null || draft.trim() === '') {
    const empty = document.createElement('div')
    empty.className = 'empty'
    empty.textContent = t`Your composer draft is empty — write a prompt first.`
    body.append(empty)
    announce(t`Rewrite assist opened with an empty draft`)
    return handle
  }

  void rpc('rewrite.suggest', { text: draft, locale: undefined }).then((res) => {
    if (closed) return
    if (!res.ok) {
      const empty = document.createElement('div')
      empty.className = 'empty'
      empty.textContent = t`Rewrite assist is unavailable` + ' (' + res.error.code + ').'
      body.append(empty)
      return
    }
    const value = res.value
    if (!value.ok || !value.changed || value.rewritten === undefined) {
      const empty = document.createElement('div')
      empty.className = 'empty'
      empty.textContent = t`No clarity issues found — nothing to rewrite.`
      body.append(empty)
      announce(t`Rewrite assist found nothing to improve`)
      return
    }

    const findings = document.createElement('div')
    findings.className = 'findings'
    for (const code of value.rationale as RewriteFindingCode[]) {
      const line = document.createElement('div')
      line.textContent = '· ' + rationaleText(code)
      findings.append(line)
    }
    body.append(findings)

    const diff = document.createElement('div')
    diff.className = 'diff'
    diff.setAttribute('aria-label', t`Suggested rewrite diff`)
    for (const line of value.diff) {
      const row = document.createElement('div')
      row.className = line.kind === 'added' ? 'added' : line.kind === 'removed' ? 'removed' : 'same'
      row.textContent =
        (line.kind === 'added' ? '+ ' : line.kind === 'removed' ? '- ' : '  ') + line.text
      diff.append(row)
    }
    body.append(diff)

    const btns = document.createElement('div')
    btns.className = 'btns'
    const rejectBtn = document.createElement('button')
    rejectBtn.type = 'button'
    rejectBtn.className = 'reject'
    rejectBtn.textContent = t`Reject`
    const acceptBtn = document.createElement('button')
    acceptBtn.type = 'button'
    acceptBtn.textContent = t`Accept`
    btns.append(rejectBtn, acceptBtn)
    body.append(btns)

    const decide = (action: 'accept' | 'reject'): void => {
      const decision = planRewriteDecision(action, { rewritten: value.rewritten! })
      if (decision.action === 'accept') {
        writeComposerDraft(deps.adapter, decision.text)
        deps.notify({ kind: 'success', title: t`Rewrite applied to your draft.` })
        announce(t`Rewrite applied`)
      } else {
        deps.notify({ kind: 'info', title: t`Rewrite rejected — your draft is unchanged.` })
        announce(t`Rewrite rejected`)
      }
      // The verdict tunes the local style ledger — finding CODES only.
      void rpc('rewrite.feedback', {
        codes: value.findings,
        accepted: action === 'accept',
      }).catch(() => undefined)
      close()
    }
    acceptBtn.addEventListener('click', () => decide('accept'))
    rejectBtn.addEventListener('click', () => decide('reject'))
    announce(t`Rewrite assist suggestion ready`)
  })

  return handle
}

/** Write the accepted rewrite back through the composer element (the seam). */
export function writeComposerDraft(adapter: SiteAdapter | undefined, text: string): void {
  const composer = adapter?.composer().value
  if (!composer) return
  // The input event (bubbles) is what framework listeners on the real
  // composer observe; a plain Event is the shape both textarea and
  // contenteditable composers accept.
  if (composer instanceof HTMLTextAreaElement || composer instanceof HTMLInputElement) {
    composer.value = text
    composer.dispatchEvent(new Event('input', { bubbles: true }))
    return
  }
  composer.textContent = text
  composer.dispatchEvent(new Event('input', { bubbles: true }))
}

export function initPromptRewrite(ctx: FeatureContext): () => void {
  const off = getShortcutCenter().register('rewrite.open', () => {
    // The kill switch IS the opt-in (default off) — the background
    // re-checks it on the wire.
    if (!getSettingsSnapshot().ai.rewriteAssist) {
      ctx.ui.notify({
        kind: 'info',
        title: t`Rewrite assist is off — enable it in settings first.`,
      })
      return
    }
    openPromptRewritePanel({ adapter: ctx.adapter, notify: ctx.ui.notify })
  })
  return () => {
    off()
    closeRewritePanel()
  }
}
