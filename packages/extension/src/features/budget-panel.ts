/**
 * budget-panel — the M124 context-budget panel (the DOM layer).
 *
 *   M124 (milestones/M124.md): "Show an approximate view of how much of
 *   the conversation the model likely retains, warn on long threads and
 *   propose summarize-and-continue."
 *
 * Scope lines pinned here (quoted verbatim):
 *   - "Visualization with thresholds configurable per assumed context size."
 *     — the gauge measures against `budget.assumedContextTokens` (the M4
 *     schema section this milestone adds); the 50/70/90% bands render as
 *     markers on the gauge.
 *   - "Warnings with actions: summarize, start new thread with carry-over,
 *     remove large attachments." — summarize rides the M105 `ai.run`
 *     seam (the bundled extractive engine is the local fallback); carry-
 *     over builds the compact prompt through the pure layer, copies it and
 *     opens a fresh `udm=50` thread (the M124 URL seam); trim opens the
 *     M41 attachment manager (removal and undo stay in the manager that
 *     owns the ledger — no duplicated write path).
 *   - "Explain uncertainty." — every number carries the M42 ±p95 range and
 *     the "estimate" label; the footer says what the band means.
 *   Acceptance criteria pinned here:
 *   - "Warnings non-intrusive and dismissible." → the dismissal set lives
 *     per panel session; a dismissed warning disappears immediately and a
 *     quieter state never re-fires it (the pure table owns the rule).
 *   - "Actions work end-to-end." → each action runs its real seam; a
 *     missing seam degrades to an honest notification, never a silent
 *     no-op.
 *
 * The panel is a registered feature (`context-budget`, the M6 kill switch
 * `features.budget`, default on): the M60 rail header's Budget button
 * dispatches `vexel-budget-open` and the feature listens — a disabled
 * feature has no listener, so the button is an honest no-op. The card is
 * a Shadow-DOM custom element stamped `data-vexel-ui="true"` (AGENTS.md
 * §3B); it stores nothing.
 */
import { t } from '@lingui/core/macro'
import '../i18n'
import { announce, saveFocus } from '@vexel/ui'
import { rpc } from '@vexel/protocol'
import type { SiteAdapter } from '../adapters/types'
import { getSettingsSnapshot } from '../settings/store.ts'
import type { FeatureContext } from './host'
import type { NotifyFn } from './notify-queue'
import { UI_FONT_SANS, UI_RADII } from './ui-tokens'
import { runExtractiveEngine } from './ai-engine.ts'
import { newAiModeThreadUrl } from './ai-mode-url.ts'
import { openAttachmentPanel } from './attachment-panel.ts'
import {
  buildBudgetModel,
  budgetBarFractions,
  buildCarryOverText,
  planBudgetActions,
  planBudgetWarnings,
  type BudgetActionId,
  type BudgetTurnInput,
  type BudgetWarning,
} from './context-budget.ts'

const CARD_CSS = `
:host { all: initial; }
.card {
  position: fixed; top: 60px; right: 16px; z-index: 2147483645;
  width: min(400px, calc(100vw - 32px)); max-height: min(72vh, 560px);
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
.body { overflow-y: auto; padding: 0 12px 12px; display: flex; flex-direction: column; gap: 10px; }
.gauge-label { font-size: 11px; color: var(--vx-on-surface-muted, #80868b); }
.gauge { position: relative; height: 14px; border-radius: 999px; background: var(--vx-surface-subtle, #f1f3f4); border: 1px solid var(--vx-border-subtle, #eceff1); overflow: hidden; }
.gauge-fill { position: absolute; inset: 0 auto 0 0; width: 0%; background: var(--vx-accent, #1a73e8); border-radius: 999px; transition: width 0.2s ease; }
.gauge-fill.warn { background: var(--vx-warning, #b45309); }
.gauge-fill.high { background: var(--vx-danger, #d93025); }
.gauge-mark { position: absolute; top: -2px; bottom: -2px; width: 1px; background: var(--vx-on-surface-muted, #bdc1c6); }
.range { font-variant-numeric: tabular-nums; color: var(--vx-on-surface-muted, #80868b); font-size: 11.5px; }
.warning { border: 1px solid var(--vx-border-subtle, #eceff1); border-inline-start-width: 3px; border-radius: 10px; padding: 8px 10px; display: flex; flex-direction: column; gap: 6px; }
.warning[data-severity='info'] { border-inline-start-color: var(--vx-accent, #1a73e8); }
.warning[data-severity='warn'] { border-inline-start-color: var(--vx-warning, #b45309); }
.warning[data-severity='critical'] { border-inline-start-color: var(--vx-danger, #d93025); }
.warning .wtitle { font-weight: 600; }
.warning .wtext { color: var(--vx-on-surface-muted, #80868b); font-size: 11.5px; }
.wactions { display: flex; flex-wrap: wrap; gap: 4px; }
.wactions button {
  appearance: none; border: 1px solid var(--vx-border, #dadce0); background: var(--vx-surface, #fff);
  color: var(--vx-accent, #1a73e8); font: inherit; font-size: 11px; font-weight: 600;
  padding: 3px 8px; border-radius: 999px; cursor: pointer;
}
.wactions button:hover, .wactions button:focus-visible { background: var(--vx-surface-hover, #f1f3f4); }
.wactions button[data-act='dismiss'] { color: var(--vx-on-surface-muted, #5f6368); }
.wactions button:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--vx-accent-soft, rgba(26, 115, 232, 0.4)); }
.turns { display: flex; flex-direction: column; gap: 3px; }
.turnrow { display: flex; align-items: center; gap: 8px; font-size: 11.5px; font-variant-numeric: tabular-nums; }
.turnrow .tlabel { width: 52px; flex: none; color: var(--vx-on-surface-muted, #80868b); }
.turnrow .tbar { flex: 1; height: 6px; border-radius: 999px; background: var(--vx-surface-subtle, #f1f3f4); overflow: hidden; }
.turnrow .tbar > i { display: block; height: 100%; background: var(--vx-accent, #1a73e8); border-radius: 999px; }
.turnrow .tval { width: 64px; flex: none; text-align: right; color: var(--vx-on-surface-muted, #80868b); }
.summary { border: 1px dashed var(--vx-border, #dadce0); border-radius: 10px; padding: 8px 10px; font-size: 11.5px; white-space: pre-wrap; max-height: 120px; overflow-y: auto; }
.foot { color: var(--vx-on-surface-muted, #80868b); font-size: 10.5px; }
.empty { color: var(--vx-on-surface-muted, #80868b); }
`

let openPanelHandle: BudgetPanelHandle | null = null

export interface BudgetPanelDeps {
  adapter?: SiteAdapter
  notify: NotifyFn
  /** Prebuilt turn inputs (the DOM suite's seam; production derives them). */
  turns?: readonly BudgetTurnInput[]
  /** The composer's pending attachment tokens (the M41 ledger read). */
  pendingAttachmentTokens?: () => number
  /** The M41 manager opener (the trim action's seam). */
  openAttachments?: () => void
}

export interface BudgetPanelHandle {
  close: () => void
}

export function getOpenBudgetPanel(): BudgetPanelHandle | null {
  return openPanelHandle
}

export function closeBudgetPanel(): void {
  openPanelHandle?.close()
}

/** Map the adapter's M49 response model into the pure budget inputs. */
export function budgetTurnInputs(adapter: SiteAdapter | undefined): BudgetTurnInput[] {
  const model = adapter?.responseModel?.()
  if (!model) return []
  return model.turns.map((turn, ordinal) => ({
    ordinal,
    prompt: turn.userText ?? '',
    text: turn.blocks.map((block) => block.text).join('\n\n'),
    attachmentTokens: 0,
  }))
}

export function openBudgetPanel(deps: BudgetPanelDeps): BudgetPanelHandle {
  closeBudgetPanel()
  const restore = saveFocus(document)

  const host = document.createElement('vexel-budget')
  host.setAttribute('data-vexel-ui', 'true')
  const shadow = host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = CARD_CSS
  const card = document.createElement('div')
  card.className = 'card'
  card.setAttribute('role', 'dialog')
  card.setAttribute('aria-label', t`Context budget`)

  const head = document.createElement('div')
  head.className = 'head'
  const title = document.createElement('span')
  title.textContent = t`Context budget`
  const closeBtn = document.createElement('button')
  closeBtn.type = 'button'
  closeBtn.className = 'close'
  closeBtn.setAttribute('aria-label', t`Close context budget panel`)
  closeBtn.textContent = '×'
  head.append(title, closeBtn)

  const body = document.createElement('div')
  body.className = 'body'
  const gaugeLabel = document.createElement('div')
  gaugeLabel.className = 'gauge-label'
  const gauge = document.createElement('div')
  gauge.className = 'gauge'
  const gaugeFill = document.createElement('div')
  gaugeFill.className = 'gauge-fill'
  gauge.appendChild(gaugeFill)
  const rangeLabel = document.createElement('div')
  rangeLabel.className = 'range'
  const warningsEl = document.createElement('div')
  warningsEl.className = 'warnings'
  const summaryEl = document.createElement('div')
  summaryEl.className = 'summary'
  summaryEl.hidden = true
  const turnsEl = document.createElement('div')
  turnsEl.className = 'turns'
  turnsEl.setAttribute('role', 'list')
  turnsEl.setAttribute('aria-label', t`Per-turn cost`)
  const foot = document.createElement('div')
  foot.className = 'foot'
  foot.textContent = t`Estimates ride the on-device M42 token counter (+/-20% p95 calibration). Nothing leaves the device.`
  body.append(gaugeLabel, gauge, rangeLabel, warningsEl, summaryEl, turnsEl, foot)

  card.append(head, body)
  shadow.append(style, card)
  document.body.append(host)
  announce(t`Context budget opened`)

  let closed = false
  const dismissed = new Set<string>()
  let summary: string | null = null

  const close = (): void => {
    if (closed) return
    closed = true
    host.remove()
    restore()
    openPanelHandle = null
  }
  const handle: BudgetPanelHandle = { close }
  openPanelHandle = handle
  closeBtn.addEventListener('click', close)
  host.addEventListener('keydown', (ev) => {
    if ((ev as KeyboardEvent).key === 'Escape') {
      ev.stopPropagation()
      close()
    }
  })

  const inputs = (): readonly BudgetTurnInput[] => deps.turns ?? budgetTurnInputs(deps.adapter)

  const threadText = (turns: readonly BudgetTurnInput[]): string =>
    turns
      .map((turn) => (turn.prompt === '' ? '' : turn.prompt + '\n\n') + turn.text)
      .join('\n\n')
      .slice(0, 200_000)

  const extractiveFallback = (turns: readonly BudgetTurnInput[]): string => {
    const reply = runExtractiveEngine({ task: 'summarize', input: threadText(turns) })
    return reply.ok ? (reply.text ?? '') : ''
  }

  const doSummarize = async (turns: readonly BudgetTurnInput[]): Promise<void> => {
    if (summary !== null) {
      summaryEl.hidden = false
      return
    }
    const res = await rpc('ai.run', {
      task: 'summarize',
      input: threadText(turns),
      streaming: undefined,
      timeoutMs: 30_000,
    })
    if (closed) return
    if (res.ok && res.value.outcome === 'done' && res.value.text) {
      summary = res.value.text
    } else {
      summary = extractiveFallback(turns)
    }
    if (summary === '') {
      deps.notify({ kind: 'info', title: t`Nothing to summarize yet — the thread is empty.` })
      return
    }
    summaryEl.textContent = summary
    summaryEl.hidden = false
  }

  const doCarryOver = async (turns: readonly BudgetTurnInput[]): Promise<void> => {
    if (summary === null) summary = extractiveFallback(turns)
    const payload = buildCarryOverText(summary ?? '', turns.length)
    try {
      await navigator.clipboard.writeText(payload)
      window.open(newAiModeThreadUrl(), '_blank')
      deps.notify({ kind: 'success', title: t`Carry-over copied — paste it in the new thread.` })
    } catch {
      deps.notify({ kind: 'warning', title: t`Clipboard unavailable — select and copy instead.` })
    }
  }

  const runAction = (
    action: BudgetActionId,
    warning: BudgetWarning,
    turns: readonly BudgetTurnInput[]
  ): void => {
    if (action === 'dismiss') {
      dismissed.add(warning.id)
      render()
      return
    }
    if (action === 'summarize') {
      void doSummarize(turns)
      return
    }
    if (action === 'carry-over') {
      void doCarryOver(turns)
      return
    }
    if (action === 'trim-attachments') {
      if (deps.openAttachments) {
        deps.openAttachments()
        return
      }
      deps.notify({
        kind: 'info',
        title: t`Open the attachment manager to remove large attachments.`,
      })
    }
  }

  const actionLabel = (action: BudgetActionId): string => {
    if (action === 'summarize') return t`Summarize`
    if (action === 'carry-over') return t`New thread with carry-over`
    if (action === 'trim-attachments') return t`Remove large attachments`
    return t`Dismiss`
  }

  const render = (): void => {
    const turns = inputs()
    const snapshot = getSettingsSnapshot()
    // The model keeps the per-turn attachment tokens (the trim action's
    // evidence and part of the turn cost); the composer's PENDING
    // attachments are not past-turn cost and project separately.
    const model = buildBudgetModel(turns, {
      assumedContextTokens: snapshot.budget.assumedContextTokens,
    })
    // The composer's pending attachments project into the NEXT turn.
    const pending = deps.pendingAttachmentTokens?.() ?? 0
    const projected = model.projectFraction(pending)
    const warnings = planBudgetWarnings(model, { warn: 0.7, high: 0.9 }, dismissed)
    const bars = budgetBarFractions(model)
    const pct = Math.round(model.fraction * 100)

    gaugeLabel.textContent =
      t`~ ${String(model.totalTokens)} tokens of ${String(model.assumedContextTokens)} (${String(pct)}%)` +
      (pending > 0 ? ' · ' + t`+${String(pending)} pending attachments` : '')
    gaugeFill.style.width = (projected * 100).toFixed(1) + '%'
    gaugeFill.classList.toggle('warn', projected >= 0.7 && projected < 0.9)
    gaugeFill.classList.toggle('high', projected >= 0.9)
    gauge.querySelectorAll('.gauge-mark').forEach((el) => el.remove())
    for (const mark of [0.5, 0.7, 0.9]) {
      const el = document.createElement('span')
      el.className = 'gauge-mark'
      el.setAttribute('aria-hidden', 'true')
      el.style.left = (mark * 100).toFixed(0) + '%'
      gauge.appendChild(el)
    }
    const range =
      model.totalTokens > 0
        ? t`range ${String(Math.round(model.totalTokens * 0.8))}–${String(Math.round(model.totalTokens * 1.2))} tokens (assumed window)`
        : ''
    rangeLabel.textContent = range

    warningsEl.replaceChildren()
    if (warnings.length === 0 && turns.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'empty'
      empty.textContent = t`No conversation turns yet — the meter fills as the thread grows.`
      warningsEl.append(empty)
    }
    for (const warning of warnings) {
      const cardEl = document.createElement('div')
      cardEl.className = 'warning'
      cardEl.dataset.severity = warning.severity
      const wtitle = document.createElement('div')
      wtitle.className = 'wtitle'
      wtitle.textContent =
        warning.kind === 'threshold-high'
          ? t`Context window nearly full`
          : warning.kind === 'threshold-warn'
            ? t`Long thread — the model may drop earlier details`
            : t`Half the assumed context window used`
      const wtext = document.createElement('div')
      wtext.className = 'wtext'
      wtext.textContent =
        t`~ ${String(warning.tokens)} tokens` +
        ' · ' +
        t`range ${String(warning.range.lo)}–${String(warning.range.hi)}` +
        ' · ' +
        t`estimated, never measured`
      const actions = document.createElement('div')
      actions.className = 'wactions'
      for (const action of planBudgetActions(model, warning.kind)) {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.dataset.act = action
        btn.textContent = actionLabel(action)
        btn.addEventListener('click', () => runAction(action, warning, turns))
        actions.append(btn)
      }
      cardEl.append(wtitle, wtext, actions)
      warningsEl.append(cardEl)
    }

    summaryEl.hidden = summary === null
    if (summary !== null) summaryEl.textContent = summary

    turnsEl.replaceChildren()
    turns.forEach((turn, index) => {
      const row = document.createElement('div')
      row.className = 'turnrow'
      row.setAttribute('role', 'listitem')
      row.setAttribute(
        'aria-label',
        t`Turn ${String(turn.ordinal + 1)}: ~ ${String(model.turns[index]?.tokens ?? 0)} tokens`
      )
      const label = document.createElement('span')
      label.className = 'tlabel'
      label.textContent = '#' + String(turn.ordinal + 1)
      const bar = document.createElement('span')
      bar.className = 'tbar'
      const fill = document.createElement('i')
      fill.style.width = ((bars[index] ?? 0) * 100).toFixed(1) + '%'
      bar.appendChild(fill)
      const val = document.createElement('span')
      val.className = 'tval'
      val.textContent = '~' + String(model.turns[index]?.tokens ?? 0)
      row.append(label, bar, val)
      turnsEl.append(row)
    })
  }

  render()

  return handle
}

// ---------------------------------------------------------------------------
// The feature init (the M6 registry entry listens for the rail's event)
// ---------------------------------------------------------------------------

/** The rail header dispatches this; the registered feature listens. */
export const BUDGET_OPEN_EVENT = 'vexel-budget-open'

export function initContextBudget(ctx: FeatureContext): () => void {
  const onOpen = (): void => {
    // The kill switch is checked live (the M6 dispose contract): a
    // disabled feature answers the event with nothing.
    if (!getSettingsSnapshot().features.budget) return
    openBudgetPanel({
      adapter: ctx.adapter,
      notify: ctx.ui.notify,
      openAttachments: () => {
        // The M41 manager owns the ledger and the removal/undo path — the
        // budget panel never mutates attachments itself (the same deps the
        // manager's dock button assembles).
        const composer = ctx.adapter?.composer().value
        if (!composer) {
          ctx.ui.notify({ kind: 'info', title: t`No composer found — nothing is attached.` })
          return
        }
        const snapshot = ctx.settings.snapshot()
        openAttachmentPanel({
          composer,
          adapter: ctx.adapter,
          notify: ctx.ui.notify,
          tokenBudget: snapshot.context.tokenBudget,
          scanMode: snapshot.secrets.scanMode,
          warnRatio: snapshot.context.warnPercent / 100,
          calibrationFactor: snapshot.context.calibrationPercent / 100,
        })
      },
    })
  }
  document.addEventListener(BUDGET_OPEN_EVENT, onOpen)
  return () => {
    document.removeEventListener(BUDGET_OPEN_EVENT, onOpen)
    closeBudgetPanel()
  }
}
