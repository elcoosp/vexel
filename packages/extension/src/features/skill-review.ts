import { adoptVexelTheme } from '@vexel/ui'
import { t } from '@lingui/core/macro'
import '../i18n'
import type { SkillWarning } from '@vexel/core'
import { createLucideIcon } from './icons'

/**
 * M23 (milestones/M23.md) — the skills trust review dialog.
 *
 *   "Review dialog: rendered SKILL.md, file tree, diff on update, warnings
 *    (imperative instructions to exfiltrate, URLs, shell commands) from a
 *    rule list." + "Installing a skill requires an explicit review action."
 *
 * The bridge withholds an unreviewed skill's content behind the quarantine
 * verdict (see `@vexel/core` skill-trust); this dialog is the ONLY surface
 * where the trust verdict is made: it renders the fetched SKILL.md, the file
 * list, the warning rule hits and — on update — the pinned-vs-latest diff,
 * and resolves to an explicit choice. Rejecting trashes the skill (undoable
 * until pruned); trusting stamps `reviewedAt` and makes it injectable.
 *
 * All Vexel UI lives in a shadow root stamped `data-vexel-ui="true"` so the
 * page's MutationObservers and native buttons ignore it (AGENTS §3B).
 */

export interface SkillReviewModel {
  readonly id: string
  readonly name: string
  readonly repo: string
  readonly commit: string
  readonly quarantined: boolean
  readonly files: readonly string[]
  readonly mainContent: string
  readonly warnings: readonly SkillWarning[]
}

export type SkillReviewChoice = 'trust' | 'reject' | 'cancel'

export interface SkillReviewOptions {
  readonly model: SkillReviewModel
  /**
   * "Update flow: show diff between pinned and latest; never auto-update."
   * Returns the unified diff (empty string when up to date) — the caller
   * owns the explicit apply step afterwards.
   */
  readonly onUpdateCheck: () => Promise<{ diff: string; upToDate: boolean }>
  /** Explicit apply after the diff was shown; re-quarantines the skill. */
  readonly onApplyUpdate: () => Promise<boolean>
}

const CRITICAL_COLOR = '#b91c1c'
const WARN_COLOR = '#a16207'
const INFO_COLOR = '#475569'

const DIALOG_CSS = [
  ':host { all: initial; color-scheme: light; }',
  '.overlay { position: fixed; inset: 0; z-index: 2147483645; background: rgba(15, 23, 42, 0.32); display: flex; align-items: center; justify-content: center; font-family: ' +
    'var(--vx-font-sans)' +
    '; }',
  '.panel { background: #ffffff; color: #1f2937; width: min(560px, calc(100vw - 32px)); max-height: min(78vh, 640px); display: flex; flex-direction: column; border-radius: ' +
    'var(--vx-radius-card)' +
    '; box-shadow: ' +
    'var(--vx-shadow-popover)' +
    '; border: 1px solid rgba(15, 23, 42, 0.08); overflow: hidden; }',
  '.head { display: flex; align-items: flex-start; gap: 10px; padding: 14px 16px 10px; }',
  '.head-icon { flex: none; width: 28px; height: 28px; border-radius: 999px; display: flex; align-items: center; justify-content: center; background: rgba(59, 130, 246, 0.12); color: #1d4ed8; }',
  '.title { font-size: 14px; font-weight: 650; color: #111827; margin: 0; }',
  '.subtitle { font-size: 12px; color: #6b7280; margin: 3px 0 0; word-break: break-all; font-family: ' +
    'var(--vx-font-mono)' +
    '; }',
  '.banner { margin: 0 16px 8px; padding: 8px 12px; border-radius: ' +
    'var(--vx-radius-row)' +
    '; font-size: 12px; line-height: 1.45; background: rgba(234, 179, 8, 0.10); color: #92400e; }',
  '.banner.trusted { background: rgba(22, 163, 74, 0.10); color: #166534; }',
  '.body { margin: 0; padding: 4px 16px 8px; overflow-y: auto; }',
  '.section-title { font-size: 11px; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; color: #6b7280; margin: 10px 0 6px; }',
  '.warnings { margin: 0; padding: 0; list-style: none; }',
  '.warning { display: flex; gap: 8px; align-items: baseline; padding: 6px 10px; margin: 3px 0; border-radius: ' +
    'var(--vx-radius-row)' +
    '; font-size: 12px; background: rgba(15, 23, 42, 0.03); }',
  '.warning.critical { background: rgba(185, 28, 28, 0.08); }',
  '.warning.warn { background: rgba(234, 179, 8, 0.08); }',
  '.sev { font-weight: 700; font-family: ' + 'var(--vx-font-mono)' + '; white-space: nowrap; }',
  '.wrule { font-family: ' + 'var(--vx-font-mono)' + '; color: #334155; }',
  '.wwhere { color: #6b7280; font-family: ' + 'var(--vx-font-mono)' + '; white-space: nowrap; }',
  '.wexcerpt { color: #374151; font-family: ' +
    'var(--vx-font-mono)' +
    '; word-break: break-all; }',
  '.files { margin: 0; padding: 0; list-style: none; font-family: ' +
    'var(--vx-font-mono)' +
    '; font-size: 12px; color: #334155; }',
  '.files li { padding: 2px 0; }',
  '.content { margin: 0; padding: 10px 12px; background: #f8fafc; border: 1px solid rgba(15, 23, 42, 0.08); border-radius: ' +
    'var(--vx-radius-row)' +
    '; font-family: ' +
    'var(--vx-font-mono)' +
    '; font-size: 11.5px; line-height: 1.5; color: #1e293b; white-space: pre-wrap; word-break: break-word; max-height: 220px; overflow-y: auto; }',
  '.diff { margin: 6px 0 0; display: none; }',
  '.diff pre { margin: 0; padding: 10px 12px; background: #0f172a; color: #e2e8f0; border-radius: ' +
    'var(--vx-radius-row)' +
    '; font-family: ' +
    'var(--vx-font-mono)' +
    '; font-size: 11px; line-height: 1.5; white-space: pre-wrap; word-break: break-word; max-height: 200px; overflow-y: auto; }',
  '.actions { display: flex; flex-wrap: wrap; gap: 8px; padding: 10px 16px 14px; border-top: 1px solid rgba(15, 23, 42, 0.06); }',
  '.btn { appearance: none; border: 1px solid rgba(15, 23, 42, 0.12); background: #ffffff; color: #111827; font: inherit; font-size: 12.5px; font-weight: 600; padding: 7px 12px; border-radius: ' +
    'var(--vx-radius-row)' +
    '; cursor: pointer; }',
  '.btn:hover { background: ' + 'var(--vx-surface-hover)' + '; }',
  '.btn:disabled { opacity: 0.55; cursor: default; }',
  '.btn.primary { background: #1d4ed8; border-color: #1d4ed8; color: #ffffff; }',
  '.btn.danger { background: #ffffff; border-color: #fca5a5; color: #b91c1c; }',
  '.btn.danger:hover { background: rgba(185, 28, 28, 0.06); }',
  '.btn:focus-visible { outline: 2px solid #1d4ed8; outline-offset: 1px; }',
].join('\n')

/**
 * Pure model builder (unit-tested): normalizes the wire payload the install
 * route / skills.list return into the dialog's model, with a stable
 * warning sort (critical first) so the reviewer sees the worst hit on top.
 */
export function buildReviewModel(input: {
  id: string
  name?: string
  repo?: string
  commit?: string
  quarantined?: boolean
  files?: readonly string[]
  mainContent?: string
  warnings?: readonly SkillWarning[]
}): SkillReviewModel {
  const severityRank: Record<string, number> = { critical: 0, warn: 1, info: 2 }
  const warnings = [...(input.warnings ?? [])].sort(
    (a, b) => (severityRank[a.severity] ?? 3) - (severityRank[b.severity] ?? 3)
  )
  return {
    id: input.id,
    name: input.name ?? input.id,
    repo: input.repo ?? '',
    commit: input.commit ?? '',
    quarantined: input.quarantined ?? true,
    files: [...(input.files ?? [])],
    mainContent: input.mainContent ?? '',
    warnings,
  }
}

/** Severity color used by the warning chips (kept for the palette badge). */
export function warningColor(severity: SkillWarning['severity']): string {
  if (severity === 'critical') return CRITICAL_COLOR
  if (severity === 'warn') return WARN_COLOR
  return INFO_COLOR
}

/** Open the review dialog and resolve with the explicit verdict. */
export function showSkillReviewDialog(opts: SkillReviewOptions): Promise<SkillReviewChoice> {
  return new Promise((resolve) => {
    const model = opts.model
    const host = document.createElement('div')
    host.setAttribute('data-vexel-ui', 'true')
    const shadow = host.attachShadow({ mode: 'open' })
    adoptVexelTheme(shadow)
    const style = document.createElement('style')
    style.textContent = DIALOG_CSS
    const overlay = document.createElement('div')
    overlay.className = 'overlay'

    const panel = document.createElement('div')
    panel.className = 'panel'
    panel.setAttribute('role', 'dialog')
    panel.setAttribute('aria-modal', 'true')
    panel.setAttribute('aria-label', model.name)

    const head = document.createElement('div')
    head.className = 'head'
    const headIcon = document.createElement('span')
    headIcon.className = 'head-icon'
    headIcon.setAttribute('aria-hidden', 'true')
    headIcon.appendChild(createLucideIcon('alert-circle', 16))
    const heading = document.createElement('div')
    const title = document.createElement('p')
    title.className = 'title'
    title.textContent = model.quarantined ? t`Review skill "${model.name}"` : model.name
    const subtitle = document.createElement('p')
    subtitle.className = 'subtitle'
    subtitle.textContent =
      (model.repo ? model.repo + ' @ ' : '') + (model.commit ? model.commit.slice(0, 12) : '')
    heading.appendChild(title)
    heading.appendChild(subtitle)
    head.appendChild(headIcon)
    head.appendChild(heading)

    const body = document.createElement('div')
    body.className = 'body'

    const banner = document.createElement('div')
    banner.className = 'banner' + (model.quarantined ? '' : ' trusted')
    banner.textContent = model.quarantined
      ? t`Quarantined — this skill cannot be injected into prompts until you review it.`
      : t`Trusted — reviewed by you on this device.`
    body.appendChild(banner)

    const criticals = model.warnings.filter((w) => w.severity === 'critical').length
    if (model.warnings.length > 0) {
      const warnTitle = document.createElement('p')
      warnTitle.className = 'section-title'
      warnTitle.textContent =
        criticals > 0
          ? t`Warnings (${model.warnings.length}, ${criticals} critical)`
          : t`Warnings (${model.warnings.length})`
      body.appendChild(warnTitle)
      const list = document.createElement('ul')
      list.className = 'warnings'
      for (const warning of model.warnings) {
        const item = document.createElement('li')
        item.className = 'warning ' + warning.severity
        const sev = document.createElement('span')
        sev.className = 'sev'
        sev.style.color = warningColor(warning.severity)
        sev.textContent =
          warning.severity === 'critical' ? '!' : warning.severity === 'warn' ? '⚠' : 'i'
        const where = document.createElement('span')
        where.className = 'wwhere'
        where.textContent = warning.path + ':' + warning.line
        const excerpt = document.createElement('span')
        excerpt.className = 'wexcerpt'
        excerpt.textContent = warning.excerpt
        item.appendChild(sev)
        item.appendChild(where)
        item.appendChild(excerpt)
        list.appendChild(item)
      }
      body.appendChild(list)
    }

    if (model.files.length > 0) {
      const filesTitle = document.createElement('p')
      filesTitle.className = 'section-title'
      filesTitle.textContent = t`Files (${model.files.length})`
      body.appendChild(filesTitle)
      const files = document.createElement('ul')
      files.className = 'files'
      for (const file of model.files) {
        const li = document.createElement('li')
        li.textContent = file
        files.appendChild(li)
      }
      body.appendChild(files)
    }

    if (model.mainContent) {
      const contentTitle = document.createElement('p')
      contentTitle.className = 'section-title'
      contentTitle.textContent = 'SKILL.md'
      body.appendChild(contentTitle)
      const content = document.createElement('pre')
      content.className = 'content'
      content.textContent = model.mainContent
      body.appendChild(content)
    }

    const diffWrap = document.createElement('div')
    diffWrap.className = 'diff'
    const diffTitle = document.createElement('p')
    diffTitle.className = 'section-title'
    diffTitle.textContent = t`Update diff (pinned → latest)`
    const diffPre = document.createElement('pre')
    diffWrap.appendChild(diffTitle)
    diffWrap.appendChild(diffPre)
    body.appendChild(diffWrap)

    const actions = document.createElement('div')
    actions.className = 'actions'
    const finish = (choice: SkillReviewChoice): void => {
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

    const applyBtn = mkBtn(t`Apply update`, 'btn danger', () => {
      applyBtn.disabled = true
      void opts
        .onApplyUpdate()
        .then((ok) => {
          if (ok) finish('trust') // updated = re-quarantined; close the loop
          else applyBtn.disabled = false
        })
        .catch(() => {
          applyBtn.disabled = false
        })
    })
    applyBtn.style.display = 'none'

    const checkBtn = mkBtn(t`Check for updates`, 'btn', () => {
      checkBtn.disabled = true
      void opts
        .onUpdateCheck()
        .then(({ diff, upToDate }) => {
          checkBtn.disabled = false
          if (upToDate) {
            diffTitle.textContent = t`Already up to date.`
            diffPre.textContent = ''
            diffWrap.style.display = 'block'
            applyBtn.style.display = 'none'
            return
          }
          diffTitle.textContent = t`Update diff (pinned → latest)`
          diffPre.textContent = diff || ' '
          diffWrap.style.display = 'block'
          applyBtn.style.display = ''
        })
        .catch(() => {
          checkBtn.disabled = false
        })
    })

    mkBtn(t`Trust & enable`, 'btn primary', () => finish('trust'))
    mkBtn(t`Reject & remove`, 'btn danger', () => finish('reject'))
    mkBtn(t`Close`, 'btn', () => finish('cancel'))

    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') finish('cancel')
    }
    const onOverlayClick = (e: Event): void => {
      if (e.target === overlay) finish('cancel')
    }
    function teardown(): void {
      document.removeEventListener('keydown', onKey, true)
      host.remove()
    }
    overlay.addEventListener('click', onOverlayClick)
    document.addEventListener('keydown', onKey, true)

    panel.appendChild(head)
    panel.appendChild(body)
    panel.appendChild(actions)
    overlay.appendChild(panel)
    shadow.appendChild(style)
    shadow.appendChild(overlay)
    document.body.appendChild(host)
  })
}
