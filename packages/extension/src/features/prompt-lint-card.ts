/**
 * prompt-lint-card — the M114 send-time interception + findings card.
 *
 *   M114 (milestones/M114.md): "Send-time interception through adapter
 *   with non-blocking default." / "Per-rule enable/disable and workspace
 *   profiles." / "Explanations with docs links."
 *   Acceptance criteria pinned in the UI flow:
 *   - "Blocking rules prevent send only when configured." — the send is
 *     cancelled (preventDefault in the capture phase) ONLY when the
 *     decision answers 'blocked' (a rule the user set to block); warn
 *     findings ride a toast and the send proceeds untouched.
 *   - "Quick fixes applied atomically and undoable." — a fix writes the
 *     WHOLE `after` text through the composer seam in ONE write (atomic)
 *     and the card keeps `before`; Undo restores it verbatim.
 *   - Fail-open (M114 risk mitigation): any error in the interception path
 *     logs and lets the send through — the linter never becomes a send
 *     blocker by accident. The 'Send anyway' override makes the block
 *     advisory for that one send.
 *
 * The interception rides the M94 capture seam (submit-button click /
 * composer Enter, the adapter is the only DOM authority) and the per-rule
 * modes ride the `lint.*` settings section — which the M63 profiles carry
 * per workspace (the "workspace profiles" scope task, no new machinery).
 * The M115 PII detector plugs into the same decision through the injected
 * `detectors` seam; the card renders whatever passed.
 */
import { t } from '@lingui/core/macro'
import '../i18n'
import { announce, saveFocus } from '@vexel/ui'
import {
  decidePromptSend,
  planLintFix,
  type LintAttachment,
  type LintConfig,
  type LintFinding,
  type LintFixKind,
  type LintFixResult,
  type LintPiiDetector,
  type PromptSendDecision,
} from './prompt-lint.ts'
import { makeThreadPiiDetector } from './pii-redact.ts'
import { publishPiiRestoreMap } from './pii-restore.ts'
import { readComposerDraft, writeComposerDraft } from './prompt-rewrite-panel.ts'
import { getSettingsSnapshot } from '../settings/store.ts'
import type { VexelSettings } from '../settings/schema.ts'
import type { SiteAdapter } from '../adapters/types'
import type { FeatureContext } from './host'
import type { NotifyFn } from './notify-queue'
import { UI_FONT_SANS, UI_RADII } from './ui-tokens'

// ---------------------------------------------------------------------------
// The settings → config mapping (per-rule enable/disable + blocking)
// ---------------------------------------------------------------------------

/** The `lint.*` settings section IS the pure engine's LintConfig. */
export function lintConfigFromSettings(settings: VexelSettings): LintConfig {
  return {
    modes: {
      secrets: settings.lint.secrets,
      pii: settings.lint.pii,
      oversized: settings.lint.oversized,
      'missing-context': settings.lint.missingContext,
    },
    maxPromptChars: settings.lint.maxPromptChars,
  }
}

/**
 * The composer attachments as the size rule sees them: file-backed chips
 * report their byte size, host chips without a File report 0 (unknown —
 * the rule never guesses a size it cannot read).
 */
export function adapterAttachments(adapter: SiteAdapter | undefined): readonly LintAttachment[] {
  const chips = adapter?.attachments?.() ?? []
  return chips.map((chip, i) => ({
    name: chip.name ?? 'attachment ' + (i + 1),
    chars: chip.file?.size ?? 0,
  }))
}

/** Locale-neutral rule summary for the toast (`rule ×n`, the M18 shape). */
export function lintFindingsSummary(findings: readonly LintFinding[]): string {
  const byRule = new Map<string, number>()
  for (const f of findings) byRule.set(f.ruleId, (byRule.get(f.ruleId) ?? 0) + 1)
  return [...byRule.entries()].map(([rule, n]) => rule + (n > 1 ? ' ×' + n : '')).join(', ')
}

// ---------------------------------------------------------------------------
// The PII detector seam — the M115 engine (pii-redact.ts) IS the plugin:
// initPromptLint installs the thread-stable detector and dispose removes
// it, so the map lives exactly as long as the feature (no storage, no
// logs — "No raw PII in logs.").
// ---------------------------------------------------------------------------

const LINT_PII_DETECTORS: { pii?: LintPiiDetector } = {}

/** Test/wiring seam: install the PII detector the decisions will use. */
export function setPromptLintPiiDetector(detector: LintPiiDetector | null): void {
  if (detector) LINT_PII_DETECTORS.pii = detector
  else delete LINT_PII_DETECTORS.pii
}

function currentDetectors(): { pii?: LintPiiDetector } {
  return LINT_PII_DETECTORS.pii ? { pii: LINT_PII_DETECTORS.pii } : {}
}

// ---------------------------------------------------------------------------
// The findings card
// ---------------------------------------------------------------------------

const CARD_CSS = `
.card {
  position: fixed;
  top: 16px;
  right: 16px;
  z-index: 2147483646;
  width: min(460px, calc(100vw - 32px));
  max-height: min(72vh, 580px);
  display: flex;
  flex-direction: column;
  gap: 6px;
  background: var(--vx-surface, #fff);
  color: var(--vx-on-surface, #1f1f1f);
  border: 1px solid var(--vx-border, #dadce0);
  border-radius: 14px;
  box-shadow: var(--vx-shadow-floating, 0 12px 32px rgba(15, 23, 42, 0.14));
  font-family: ${UI_FONT_SANS};
  font-size: 12.5px;
  padding: 10px 12px;
  overflow: hidden;
}
.head { display: flex; align-items: center; justify-content: space-between; font-weight: 600; }
.head .blocked { color: var(--vx-danger, #d93025); }
.close { appearance: none; border: none; background: transparent; color: var(--vx-on-surface-muted, #80868b); font: inherit; cursor: pointer; padding: 2px 6px; }
.findings { display: flex; flex-direction: column; gap: 4px; overflow: auto; }
.finding { display: flex; gap: 8px; align-items: baseline; padding: 6px 8px; border-radius: ${UI_RADII.row}; background: rgba(234, 179, 8, 0.08); }
.finding.blocked { background: rgba(217, 48, 37, 0.08); }
.rule { font-weight: 650; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; color: #92400e; }
.finding.blocked .rule { color: var(--vx-danger, #d93025); }
.where { color: var(--vx-on-surface-muted, #80868b); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; white-space: nowrap; }
.masked { color: #374151; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; word-break: break-all; }
.hint { color: var(--vx-on-surface-muted, #80868b); font-size: 11px; }
.btns { display: flex; flex-wrap: wrap; gap: 4px; justify-content: flex-end; }
.btns button {
  appearance: none; border: 1px solid rgba(15, 23, 42, 0.12); background: #fff; color: var(--vx-accent, #1a73e8);
  font: inherit; font-size: 11.5px; font-weight: 600; padding: 4px 10px; border-radius: 999px; cursor: pointer;
}
.btns button.warn { color: var(--vx-on-surface-muted, #80868b); }
.btns button:focus-visible, .close:focus-visible { outline: 2px solid var(--vx-accent, #1a73e8); outline-offset: 1px; }
`

export interface PromptLintCardDeps {
  adapter?: SiteAdapter
  notify: NotifyFn
}

export interface PromptLintCardHandle {
  close: () => void
}

let openCardHandle: PromptLintCardHandle | null = null
/** The one-send override: 'Send anyway' lets the NEXT send through. */
let forceNextSend = false

export function getOpenPromptLintCard(): PromptLintCardHandle | null {
  return openCardHandle
}

export function closePromptLintCard(): void {
  openCardHandle?.close()
}

/** Localized explanation per rule (the "Explanations with docs links" task). */
function ruleExplanation(finding: LintFinding): string {
  if (finding.ruleId === 'secrets')
    return t`A credential-shaped value is about to leave the machine.`
  if (finding.ruleId === 'pii') return t`Personal data detected — redact or review before sending.`
  if (finding.ruleId === 'oversized')
    return t`This content is over the size cap — attach it as a file instead.`
  return t`The draft is missing structure — goal, constraints or expected output.`
}

function fixLabel(kind: LintFixKind): string {
  if (kind === 'redact-secrets') return t`Redact secrets`
  if (kind === 'redact-pii') return t`Redact personal data`
  return t`Add structure`
}

/** Localized rule label for the finding badge. */
function ruleLabel(ruleId: LintFinding['ruleId']): string {
  if (ruleId === 'secrets') return t`Secrets`
  if (ruleId === 'pii') return t`Personal data`
  if (ruleId === 'oversized') return t`Oversized`
  return t`Missing context`
}

/**
 * Open the findings card over a decision. `blocked` renders the mandatory
 * choice (fix / send anyway / close); warn renders the same list with a
 * plain close (the send already proceeded — non-blocking default).
 */
export function openPromptLintCard(
  deps: PromptLintCardDeps,
  draft: string,
  decision: PromptSendDecision
): PromptLintCardHandle {
  closePromptLintCard()
  const restore = saveFocus(document)
  const blocked = decision.action === 'blocked'

  const host = document.createElement('vexel-prompt-lint')
  host.setAttribute('data-vexel-ui', 'true')
  const shadow = host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = CARD_CSS
  const card = document.createElement('div')
  card.className = 'card'
  card.setAttribute('role', 'dialog')
  card.setAttribute('aria-label', t`Prompt lint`)

  const head = document.createElement('div')
  head.className = 'head'
  const title = document.createElement('span')
  title.textContent = blocked ? t`Prompt lint — send prevented` : t`Prompt lint`
  if (blocked) title.className = 'blocked'
  const closeBtn = document.createElement('button')
  closeBtn.type = 'button'
  closeBtn.className = 'close'
  closeBtn.setAttribute('aria-label', t`Close prompt lint`)
  closeBtn.textContent = '×'
  head.append(title, closeBtn)

  const findings = document.createElement('div')
  findings.className = 'findings'

  const btns = document.createElement('div')
  btns.className = 'btns'
  card.append(head, findings, btns)
  shadow.append(style, card)
  document.body.append(host)

  let closed = false
  let lastFix: LintFixResult | null = null
  const close = (): void => {
    if (closed) return
    closed = true
    host.remove()
    openCardHandle = null
    restore()
  }
  const handle: PromptLintCardHandle = { close }
  openCardHandle = handle

  closeBtn.addEventListener('click', close)
  const onKeyDown = (ev: Event): void => {
    const kev = ev as KeyboardEvent
    if (kev.key !== 'Escape') return
    host.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  }
  // Escape rides the central keymap for the overlay family (M31 focus seam).
  document.addEventListener('keydown', onKeyDown, true)

  const renderUndo = (): void => {
    btns.querySelector('[data-vexel-undo]')?.remove()
    if (!lastFix) return
    const undo = document.createElement('button')
    undo.type = 'button'
    undo.setAttribute('data-vexel-undo', 'true')
    undo.textContent = t`Undo fix`
    undo.addEventListener('click', () => {
      // "Quick fixes applied atomically and undoable." — restore `before`.
      writeComposerDraft(deps.adapter, lastFix!.before)
      lastFix = null
      renderUndo()
      announce(t`Fix undone`)
    })
    btns.prepend(undo)
  }

  const relint = (text: string): void => {
    const settings = getSettingsSnapshot()
    const next = decidePromptSend(
      text,
      lintConfigFromSettings(settings),
      currentDetectors(),
      adapterAttachments(deps.adapter)
    )
    if (next.findings.length === 0) {
      close()
      deps.notify({ kind: 'success', title: t`Prompt lint clean — draft updated.` })
      announce(t`Prompt lint clean`)
      return
    }
    // Re-render the card over the updated draft (stale findings never stay).
    const again = openPromptLintCard(deps, text, next)
    void again
    close()
  }

  for (const finding of decision.findings) {
    const row = document.createElement('div')
    row.className = 'finding' + (finding.severity === 'block' ? ' blocked' : '')
    const rule = document.createElement('span')
    rule.className = 'rule'
    rule.textContent = ruleLabel(finding.ruleId)
    const where = document.createElement('span')
    where.className = 'where'
    where.textContent = finding.where
    const body = document.createElement('span')
    body.className = 'hint'
    body.textContent = ruleExplanation(finding)
    row.append(rule, where, body)
    if (finding.masked !== '') {
      const masked = document.createElement('span')
      masked.className = 'masked'
      masked.textContent = finding.masked
      row.append(masked)
    }
    if (finding.ruleId === 'pii' && finding.ref) {
      // The M115 per-item override: a checkbox per PII finding.
      const override = document.createElement('input')
      override.type = 'checkbox'
      override.setAttribute('aria-label', t`Redact this finding`)
      override.setAttribute('data-vexel-pii-ref', finding.ref)
      override.checked = true
      row.append(override)
    }
    if (finding.fix) {
      const fixBtn = document.createElement('button')
      fixBtn.type = 'button'
      fixBtn.textContent = fixLabel(finding.fix.kind)
      fixBtn.addEventListener('click', () => {
        const current = readComposerDraft(deps.adapter) ?? draft
        // The per-item override: the checkbox selection rides to the fix.
        const selected = [...findings.querySelectorAll<HTMLInputElement>('[data-vexel-pii-ref]')]
          .filter((box) => box.checked)
          .map((box) => box.getAttribute('data-vexel-pii-ref') ?? '')
          .filter((ref) => ref !== '')
        let fix: LintFixResult | null = null
        try {
          fix = planLintFix(finding.fix!.kind, current, currentDetectors(), selected)
        } catch {
          fix = null
        }
        if (!fix) {
          deps.notify({ kind: 'info', title: t`No fix available for this finding.` })
          return
        }
        // ONE write carries the whole fixed text — atomic by construction.
        writeComposerDraft(deps.adapter, fix.after)
        lastFix = fix
        renderUndo()
        announce(t`Fix applied`)
        relint(fix.after)
      })
      row.append(fixBtn)
    }
    findings.append(row)
  }

  if (blocked) {
    const sendAnyway = document.createElement('button')
    sendAnyway.type = 'button'
    sendAnyway.className = 'warn'
    sendAnyway.textContent = t`Send anyway`
    sendAnyway.addEventListener('click', () => {
      forceNextSend = true
      close()
      announce(t`Send allowed for this draft`)
    })
    btns.append(sendAnyway)
  }
  renderUndo()

  return handle
}

// ---------------------------------------------------------------------------
// The send-time interception (the M94 capture seam)
// ---------------------------------------------------------------------------

/**
 * One interception decision, exported for the tests: reads the draft
 * through the adapter, runs the configured rules, and answers what the
 * caller must do. `null` = clean send, no UI.
 */
export function planPromptInterception(
  adapter: SiteAdapter | undefined,
  settings: VexelSettings
): { draft: string; decision: PromptSendDecision } | null {
  if (!settings.lint.enabled) return null
  const draft = readComposerDraft(adapter)
  if (draft === null || draft.trim() === '') return null
  const decision = decidePromptSend(
    draft,
    lintConfigFromSettings(settings),
    currentDetectors(),
    adapterAttachments(adapter)
  )
  if (decision.findings.length === 0) return null
  return { draft, decision }
}

export function initPromptLint(ctx: FeatureContext): () => void {
  const notify = ctx.ui.notify
  // The M115 detector plugs in here — one thread-stable map per feature
  // instance, disposed with it (no storage key, no logs, no egress). The
  // M116 restore layer observes every fold (publishPiiRestoreMap) so the
  // answer overlay, the copy and the export paths see the same
  // placeholders the composer sent.
  setPromptLintPiiDetector(makeThreadPiiDetector((map) => publishPiiRestoreMap(map)) as never)

  const intercept = (ev: Event): boolean => {
    // Fail-open (M114): any error here logs and lets the send through.
    try {
      if (forceNextSend) {
        forceNextSend = false
        return false
      }
      const plan = planPromptInterception(ctx.adapter, getSettingsSnapshot())
      if (!plan) return false
      if (plan.decision.action === 'blocked') {
        // "Blocking rules prevent send only when configured." — cancel the
        // site's send in the capture phase and demand a card choice.
        ev.preventDefault()
        ev.stopPropagation()
        openPromptLintCard({ adapter: ctx.adapter, notify }, plan.draft, plan.decision)
        return true
      }
      // Non-blocking default: warn findings ride a toast with a Review
      // action; the send proceeds untouched.
      notify({
        kind: 'warning',
        key: 'prompt-lint',
        title: t`Prompt lint: ` + lintFindingsSummary(plan.decision.findings),
        actions: [
          {
            label: t`Review`,
            run: () =>
              openPromptLintCard({ adapter: ctx.adapter, notify }, plan.draft, plan.decision),
          },
        ],
      })
      return false
    } catch {
      ctx.log.warn('prompt-lint', 'interception failed — fail-open send')
      return false
    }
  }

  const onClick = (ev: Event): void => {
    const submit = ctx.adapter?.submitButton().value
    if (!submit) return
    if (!ev.composedPath().includes(submit)) return
    intercept(ev)
  }
  const onKeyDown = (ev: Event): void => {
    const kev = ev as KeyboardEvent
    if (kev.key !== 'Enter' || kev.shiftKey || kev.isComposing) return
    const composer = ctx.adapter?.composer().value
    if (!composer) return
    if (!ev.composedPath().includes(composer)) return
    intercept(ev)
  }
  // Capture phase: Vexel decides BEFORE the host handler runs (the M94 seam).
  document.addEventListener('click', onClick, true)
  document.addEventListener('keydown', onKeyDown, true)
  return () => {
    document.removeEventListener('click', onClick, true)
    document.removeEventListener('keydown', onKeyDown, true)
    setPromptLintPiiDetector(null)
    closePromptLintCard()
  }
}
