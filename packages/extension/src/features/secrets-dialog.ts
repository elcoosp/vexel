import { t } from '@lingui/core/macro'
import '../i18n'
import type { SecretFinding } from '@vexel/core'
import { UI_COLORS, UI_FONT_SANS, UI_RADII, UI_SHADOWS } from './ui-tokens'
import { createLucideIcon } from './icons'

/**
 * M18 (milestones/M18.md) — the findings dialog before attach:
 *
 *   "UI: findings list in a dialog before attach, one-click redact
 *    (`<REDACTED:aws-key>`), 'never for this file'."
 *
 * Shown when a bridge-served workspace document (file / pack / git diff)
 * arrives with a masked findings report. The dialog never receives the
 * secret itself — only the masked previews the bridge computed — and it
 * resolves to one of four choices:
 * - `attach`       → attach the document as-is (the user acknowledged),
 * - `redact`       → one-click redact: the caller attaches the document
 *                    redacted client-side with the same rule ids,
 * - `allow-attach` → "never for this file": a justified, expiring
 *                    allowlist entry was written to the bridge policy,
 * - `cancel`       → nothing is attached.
 *
 * All Vexel UI lives in a shadow root stamped `data-vexel-ui="true"` so
 * the page's MutationObservers and native buttons ignore it (AGENTS §3B).
 */

export interface SecretsDialogChoice {
  readonly action: 'attach' | 'redact' | 'allow-attach' | 'cancel'
}

export interface SecretsDialogOptions {
  /** Workspace-relative path shown in the dialog heading. */
  readonly relPath: string
  /** Masked findings from the bridge report (never raw secrets). */
  readonly findings: readonly SecretFinding[]
  /**
   * "Never for this file": persists a justified, expiring allowlist entry
   * for these rule ids; the dialog stays open when it fails.
   */
  readonly onAllowlist: (rules: readonly string[]) => Promise<boolean>
}

const DIALOG_CSS = [
  ':host { all: initial; color-scheme: light; }',
  '.overlay { position: fixed; inset: 0; z-index: 2147483645; background: rgba(15, 23, 42, 0.32); display: flex; align-items: center; justify-content: center; font-family: ' +
    UI_FONT_SANS +
    '; }',
  '.panel { background: #ffffff; color: #1f2937; width: min(420px, calc(100vw - 32px)); max-height: min(70vh, 520px); display: flex; flex-direction: column; border-radius: ' +
    UI_RADII.card +
    '; box-shadow: ' +
    UI_SHADOWS.popover +
    '; border: 1px solid rgba(15, 23, 42, 0.08); overflow: hidden; }',
  '.head { display: flex; align-items: flex-start; gap: 10px; padding: 14px 16px 10px; }',
  '.head-icon { flex: none; width: 28px; height: 28px; border-radius: 999px; display: flex; align-items: center; justify-content: center; background: rgba(234, 179, 8, 0.14); color: #a16207; }',
  '.title { font-size: 14px; font-weight: 650; color: #111827; margin: 0; }',
  '.subtitle { font-size: 12px; color: #6b7280; margin: 3px 0 0; word-break: break-all; }',
  '.list { margin: 0; padding: 4px 16px 8px; overflow-y: auto; list-style: none; }',
  '.finding { display: flex; gap: 10px; align-items: baseline; padding: 7px 10px; margin: 4px 0; border-radius: ' +
    UI_RADII.row +
    '; background: rgba(234, 179, 8, 0.08); font-size: 12px; }',
  '.rule { font-weight: 650; color: #92400e; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }',
  '.where { color: #6b7280; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; white-space: nowrap; }',
  '.preview { color: #374151; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; word-break: break-all; }',
  '.actions { display: flex; flex-wrap: wrap; gap: 8px; padding: 10px 16px 14px; border-top: 1px solid rgba(15, 23, 42, 0.06); }',
  '.btn { appearance: none; border: 1px solid rgba(15, 23, 42, 0.12); background: #ffffff; color: #111827; font: inherit; font-size: 12.5px; font-weight: 600; padding: 7px 12px; border-radius: ' +
    UI_RADII.row +
    '; cursor: pointer; }',
  '.btn:hover { background: ' + UI_COLORS.surfaceHover + '; }',
  '.btn.primary { background: #1d4ed8; border-color: #1d4ed8; color: #ffffff; }',
  '.btn.primary:hover { background: #1e40af; }',
  '.btn:focus-visible, .close-btn:focus-visible { outline: 2px solid #1d4ed8; outline-offset: 1px; }',
].join('\n')

/** Open the findings dialog and resolve with the user's choice. */
export function showSecretsDialog(opts: SecretsDialogOptions): Promise<SecretsDialogChoice> {
  return new Promise((resolve) => {
    const host = document.createElement('div')
    host.setAttribute('data-vexel-ui', 'true')
    const shadow = host.attachShadow({ mode: 'open' })
    const style = document.createElement('style')
    style.textContent = DIALOG_CSS
    const overlay = document.createElement('div')
    overlay.className = 'overlay'

    const panel = document.createElement('div')
    panel.className = 'panel'
    panel.setAttribute('role', 'dialog')
    panel.setAttribute('aria-modal', 'true')

    const head = document.createElement('div')
    head.className = 'head'
    const headIcon = document.createElement('span')
    headIcon.className = 'head-icon'
    headIcon.setAttribute('aria-hidden', 'true')
    headIcon.appendChild(createLucideIcon('alert-circle', 16))
    const heading = document.createElement('div')
    const title = document.createElement('p')
    title.className = 'title'
    title.textContent = t`Possible secrets detected`
    const subtitle = document.createElement('p')
    subtitle.className = 'subtitle'
    subtitle.textContent = opts.relPath
    heading.appendChild(title)
    heading.appendChild(subtitle)
    head.appendChild(headIcon)
    head.appendChild(heading)

    const list = document.createElement('ul')
    list.className = 'list'
    for (const finding of opts.findings) {
      const item = document.createElement('li')
      item.className = 'finding'
      const rule = document.createElement('span')
      rule.className = 'rule'
      rule.textContent = finding.ruleId
      const where = document.createElement('span')
      where.className = 'where'
      where.textContent = t`line ${finding.line}:${finding.col}`
      const preview = document.createElement('span')
      preview.className = 'preview'
      preview.textContent = finding.preview
      item.appendChild(rule)
      item.appendChild(where)
      item.appendChild(preview)
      list.appendChild(item)
    }

    const actions = document.createElement('div')
    actions.className = 'actions'
    const finish = (choice: SecretsDialogChoice): void => {
      teardown()
      resolve(choice)
    }
    const mkBtn = (label: string, cls: string, onClick: () => void): HTMLButtonElement => {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = cls
      btn.textContent = label
      btn.addEventListener('click', onClick)
      actions.appendChild(btn)
      return btn
    }
    // One-click redact (M18): the caller re-attaches the redacted document.
    mkBtn(t`Attach redacted`, 'btn primary', () => finish({ action: 'redact' }))
    mkBtn(t`Attach anyway`, 'btn', () => finish({ action: 'attach' }))
    const allowBtn = mkBtn(t`Never for this file`, 'btn', () => {
      const rules = [...new Set(opts.findings.map((f) => f.ruleId))]
      allowBtn.disabled = true
      void opts
        .onAllowlist(rules)
        .then((ok) => {
          if (ok) finish({ action: 'allow-attach' })
          else allowBtn.disabled = false
        })
        .catch(() => {
          allowBtn.disabled = false
        })
    })
    mkBtn(t`Cancel`, 'btn', () => finish({ action: 'cancel' }))

    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') finish({ action: 'cancel' })
    }
    const onOverlayClick = (e: Event): void => {
      if (e.target === overlay) finish({ action: 'cancel' })
    }
    function teardown(): void {
      document.removeEventListener('keydown', onKey, true)
      host.remove()
    }
    overlay.addEventListener('click', onOverlayClick)
    document.addEventListener('keydown', onKey, true)

    panel.appendChild(head)
    panel.appendChild(list)
    panel.appendChild(actions)
    overlay.appendChild(panel)
    shadow.appendChild(style)
    shadow.appendChild(overlay)
    document.body.appendChild(host)
  })
}
