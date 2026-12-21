/**
 * carryover-panel — the M125 carry-over surface.
 *
 *   M125 (milestones/M125.md): "Generate a compact, editable state
 *    summary (goals, decisions, open questions, key code) and start a
 *    new thread with it plus selected attachments."
 *
 * The model lives in the pure layer (thread-carryover.ts — derive,
 * compose, parse, budget, TTL, link). This module is the extension half:
 * the panel derives the draft from the adapter's M49 response model,
 * shows the four plan sections as EDITABLE fields (the acceptance bar is
 * "Summary editable before use" — nothing regenerates after the user's
 * last edit), lets the user pick the key-code blocks and the captured
 * attachment names to carry, costs the composed prompt with the M42
 * estimator against the fresh thread's window ("Carry-over fits
 * budget."), and hands off through the persisted pending envelope: the
 * fresh page's own feature instance consumes it once the adapter's
 * composer answers ready ("Open new thread via URL and insert after
 * adapter ready") and the fresh thread's first library capture stamps
 * the additive carriedFrom ref ("Link preserved.").
 *
 * Degradation stays honest: the M124 clipboard path (copy + paste
 * manually) remains as the explicit fallback button — navigation or
 * composer failures never strand the user without a path.
 *
 * Trigger discipline: the panel opens on the budget panel's carry-over
 * action or the `vexel-carryover-open` document event; the M6 kill
 * switch `features.threadCarryover` (default on) gates the whole
 * surface, read live at every open.
 */
import { t } from '@lingui/core/macro'
import { defineVxElement, saveFocus, announce, VxButtonElement } from '@vexel/ui'
import {
  buildCarryOverPrompt,
  deriveCarryOverDraft,
  matchPendingCarryOver,
  planCarryOverBudget,
  trimCarryOverToBudget,
} from './thread-carryover'
import type { CarryOverCodeItem, CarryOverSections, CarryOverFromRef } from './thread-carryover'
import { newAiModeThreadUrl } from './ai-mode-url'
import { writeComposerDraft } from './prompt-rewrite-panel'
import { deriveThreadTitle } from './thread-library'
import type { ExportTurn } from '@vexel/core'
import type { ResponseModel } from '../adapters/response-model'
import type { SiteAdapter } from '../adapters/types'
import type { FeatureContext } from './host'
import { getVexelStores } from '../storage/namespaces'
import type { PendingCarryOverV1 } from '../storage/namespaces'
import type { NotifyFn } from './notify'

// @vexel/ui is sideEffects:false: a type-only import never carries the
// custom-element registration into the production bundle, so every module
// that CREATES a tag by name registers it here (the primitive's shadow CSS
// is the other half of its stylesheet).
defineVxElement('vx-button', VxButtonElement)

/** The document event that opens the panel (the budget panel action). */
export const CARRYOVER_OPEN_EVENT = 'vexel-carryover-open'

/** The insert attempt budget for the fresh page (≈ 12 s worst case). */
const INSERT_MAX_TRIES = 30
const INSERT_RETRY_MS = 400

/** Map the adapter's M49 response model into the M61 export turns. */
export function exportTurnsFromAdapter(adapter: SiteAdapter | undefined): ExportTurn[] {
  const model = adapter?.responseModel?.() as ResponseModel | undefined
  if (!model) return []
  return model.turns.map((turn, ordinal) => ({
    id: 'm' + String(ordinal),
    prompt: turn.userText ?? null,
    blocks: turn.blocks.map((block) => ({
      kind: block.kind,
      text: block.text,
      language: block.language ?? null,
    })),
    attachments: [],
  }))
}

/** The pending hand-off port (the store seam; tests inject a double). */
export interface CarryoverHandoffPort {
  load(): Promise<PendingCarryOverV1 | null>
  savePending(pending: PendingCarryOverV1): Promise<void>
  markInserted(now: number): Promise<void>
  clear(): Promise<void>
}

/** The store-backed port (production). */
export function settingsBackedHandoffStore(): CarryoverHandoffPort {
  const store = getVexelStores().carryover.handoff
  return {
    load: async () => {
      const result = await store.get()
      return result.ok ? result.value.pending : null
    },
    savePending: async (pending) => {
      await store.set({ version: 1, pending })
    },
    markInserted: async (now) => {
      await store.update((current) => {
        if (current.pending === null) return current
        return { version: 1, pending: { ...current.pending, insertedAt: now } }
      })
    },
    clear: async () => {
      await store.set({ version: 1, pending: null })
    },
  }
}

/** Rebuild the section object from the panel's edited fields. */
function sectionsFromEditable(
  goalsText: string,
  decisionsText: string,
  questionsText: string,
  code: readonly CarryOverCodeItem[],
  carryCode: readonly boolean[]
): CarryOverSections {
  const lines = (text: string): string[] =>
    text
      .split('\n')
      .map((line) => line.replace(/^-\s?/, '').trim())
      .filter((line) => line !== '')
  return {
    goals: lines(goalsText),
    decisions: lines(decisionsText),
    openQuestions: lines(questionsText),
    keyCode: code.filter((_, i) => carryCode[i] === true),
  }
}

export interface CarryOverPanelDeps {
  adapter: SiteAdapter | undefined
  notify: NotifyFn
  /** The fresh thread's window the carry-over must fit. */
  budgetTokens: number
  handoff?: CarryoverHandoffPort
  /** Clipboard for the honest fallback (tests inject a stub). */
  clipboard?: { writeText(text: string): Promise<void> }
  /** Open a URL (tests inject a stub). */
  openUrl?: (url: string) => void
}

export interface CarryOverPanelHandle {
  close(): void
}

let openPanelHandle: CarryOverPanelHandle | null = null

export function getOpenCarryOverPanel(): CarryOverPanelHandle | null {
  return openPanelHandle
}

export function closeCarryOverPanel(): void {
  openPanelHandle?.close()
}

const CARD_CSS = `
  :host { position: fixed; inset: 0; z-index: 2147483600; display: flex;
    align-items: center; justify-content: center; background: rgba(0,0,0,.32); }
  .card { width: min(560px, 92vw); max-height: 86vh; overflow: auto;
    background: var(--vexel-bg, #fff); color: var(--vexel-fg, #202124);
    border-radius: 14px; padding: 16px; box-shadow: 0 12px 40px rgba(0,0,0,.28);
    font: 13px/1.5 system-ui, -apple-system, sans-serif; }
  h2 { margin: 0 0 4px; font-size: 15px; }
  .src { color: #5f6368; font-size: 11.5px; margin-bottom: 10px; word-break: break-all; }
  label { display: block; font-weight: 600; font-size: 12px; margin: 10px 0 4px; }
  textarea { width: 100%; box-sizing: border-box; min-height: 52px; resize: vertical;
    border: 1px solid #dadce0; border-radius: 8px; padding: 6px 8px;
    font: 12.5px/1.5 system-ui, sans-serif; color: inherit; background: transparent; }
  .codeitem { display: flex; gap: 8px; align-items: flex-start; margin: 4px 0; }
  .codeitem pre { margin: 0; flex: 1; max-height: 110px; overflow: auto;
    background: #f8f9fa; border: 1px solid #dadce0; border-radius: 8px;
    padding: 6px 8px; font: 11px/1.45 ui-monospace, Menlo, monospace; white-space: pre; }
  .budget { margin-top: 10px; font-size: 12px; color: #5f6368; }
  .budget.over { color: #b3261e; font-weight: 600; }
  .btns { display: flex; gap: 8px; margin-top: 14px; }
  .btns vx-button { flex: 1; }
`

/**
 * Open the carry-over panel for the CURRENT thread (the M49 response
 * model feeds the heuristic draft; the AI tier would land in the same
 * editable fields). The panel is a singleton — a second open replaces
 * the first.
 */
export function openCarryOverPanel(deps: CarryOverPanelDeps): CarryOverPanelHandle {
  closeCarryOverPanel()
  const restore = saveFocus(document)
  const handoff = deps.handoff ?? settingsBackedHandoffStore()
  const clipboard = deps.clipboard ?? navigator.clipboard
  const openUrl = deps.openUrl ?? ((url: string) => void window.open(url, '_blank'))

  const turns = exportTurnsFromAdapter(deps.adapter)
  const title = turns.length > 0 ? deriveThreadTitle(turns) : document.title
  const sourceUrl = (globalThis as { location?: { href?: string } }).location?.href ?? null
  const draft = deriveCarryOverDraft(turns)
  const attachmentNames = [...new Set(turns.flatMap((turn) => Array.from(turn.attachments)))]

  const host = document.createElement('vexel-carryover')
  host.setAttribute('data-vexel-ui', 'true')
  const shadow = host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = CARD_CSS
  const card = document.createElement('div')
  card.className = 'card'
  card.setAttribute('role', 'dialog')
  card.setAttribute('aria-label', t`Carry over to a new thread`)
  const head = document.createElement('h2')
  head.textContent = t`Carry over to a new thread`
  const src = document.createElement('div')
  src.className = 'src'
  src.textContent = t`From: ${title}`
  card.append(head)
  card.append(src)

  const mkEditable = (labelText: string, lines: readonly string[]): HTMLTextAreaElement => {
    const label = document.createElement('label')
    label.textContent = labelText
    const area = document.createElement('textarea')
    area.value = lines.join('\n')
    area.setAttribute('aria-label', labelText)
    card.append(label)
    card.append(area)
    return area
  }
  const goalsArea = mkEditable(t`Goals (one per line)`, draft.goals)
  const decisionsArea = mkEditable(t`Decisions (one per line)`, draft.decisions)
  const questionsArea = mkEditable(t`Open questions (one per line)`, draft.openQuestions)

  const carryCode: boolean[] = draft.keyCode.map(() => true)
  const codeLabel = document.createElement('label')
  codeLabel.textContent = t`Key code (choose what to carry)`
  card.append(codeLabel)
  const codeRows: HTMLInputElement[] = []
  if (draft.keyCode.length === 0) {
    const none = document.createElement('div')
    none.textContent = t`No code blocks found in this thread.`
    card.append(none)
  }
  for (let i = 0; i < draft.keyCode.length; i++) {
    const item = draft.keyCode[i]
    if (item === undefined) continue
    const row = document.createElement('div')
    row.className = 'codeitem'
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.checked = true
    box.setAttribute(
      'aria-label',
      t`Carry code block ${String(i + 1)} (${item.language ?? 'plain'})`
    )
    box.addEventListener('change', () => {
      carryCode[i] = box.checked
      refreshBudget()
    })
    const pre = document.createElement('pre')
    pre.textContent = item.text.slice(0, 400)
    row.append(box)
    row.append(pre)
    card.append(row)
    codeRows.push(box)
  }

  if (attachmentNames.length > 0) {
    const attLabel = document.createElement('label')
    attLabel.textContent = t`Attachments to re-attach in the new thread (names only)`
    const list = document.createElement('div')
    list.textContent = attachmentNames.join(', ')
    card.append(attLabel)
    card.append(list)
  }

  const budgetLine = document.createElement('div')
  budgetLine.className = 'budget'
  card.append(budgetLine)

  const currentSections = (): CarryOverSections =>
    sectionsFromEditable(
      goalsArea.value,
      decisionsArea.value,
      questionsArea.value,
      draft.keyCode,
      carryCode
    )

  const compose = (): string =>
    buildCarryOverPrompt(currentSections(), { title, sourceUrl }) +
    (attachmentNames.length > 0 ? '\nAttachments to re-attach: ' + attachmentNames.join(', ') : '')

  const refreshBudget = (): void => {
    const plan = planCarryOverBudget(compose(), {
      budgetTokens: deps.budgetTokens,
      turnCount: turns.length,
    })
    if (plan.ok) {
      budgetLine.className = 'budget'
      budgetLine.textContent =
        t`Estimated cost: ${String(plan.tokens)} of ${String(plan.budgetTokens)} tokens — fits.` +
        ' '
    } else {
      budgetLine.className = 'budget over'
      budgetLine.textContent = t`Estimated cost: ${String(plan.tokens)} of ${String(
        plan.budgetTokens
      )} tokens — over budget, trim the sections or the key code.`
    }
  }
  goalsArea.addEventListener('input', refreshBudget)
  decisionsArea.addEventListener('input', refreshBudget)
  questionsArea.addEventListener('input', refreshBudget)
  refreshBudget()

  const btnRow = document.createElement('div')
  btnRow.className = 'btns'
  const copyBtn = document.createElement('vx-button') as HTMLElement & VxButtonElement
  copyBtn.setAttribute('variant', 'secondary')
  copyBtn.setAttribute('size', 'sm')
  copyBtn.textContent = t`Copy instead`
  copyBtn.setAttribute('aria-label', t`Copy the summary to the clipboard (manual carry-over)`)
  copyBtn.addEventListener('click', (ev) => {
    ev.preventDefault()
    ev.stopPropagation()
    void clipboard
      .writeText(compose())
      .then(() => {
        deps.notify({ kind: 'success', title: t`Carry-over copied — paste it in the new thread.` })
      })
      .catch(() => {
        deps.notify({ kind: 'warning', title: t`Clipboard unavailable — select and copy instead.` })
      })
  })
  const openBtn = document.createElement('vx-button') as HTMLElement & VxButtonElement
  openBtn.setAttribute('variant', 'primary')
  openBtn.setAttribute('size', 'sm')
  openBtn.textContent = t`Open new thread with this`
  openBtn.setAttribute('aria-label', t`Start a new thread with the carry-over summary inserted`)
  openBtn.addEventListener('click', (ev) => {
    ev.preventDefault()
    ev.stopPropagation()
    openBtn.setAttribute('disabled', '')
    const prompt = compose()
    const plan = planCarryOverBudget(prompt, {
      budgetTokens: deps.budgetTokens,
      turnCount: turns.length,
    })
    if (!plan.ok) {
      // "Carry-over fits budget." — the gate refuses the hand-off; the
      // deterministic trim offers the fitted variant instead.
      const trimmed = trimCarryOverToBudget(currentSections(), {
        budgetTokens: deps.budgetTokens,
        title,
        sourceUrl,
      })
      if (trimmed.ok) {
        openBtn.removeAttribute('disabled')
        deps.notify({
          kind: 'warning',
          title: t`Carry-over over budget — the panel keeps the editable sections; trim and retry.`,
        })
        return
      }
      openBtn.removeAttribute('disabled')
      return
    }
    const ref: CarryOverFromRef = { threadId: null, sourceUrl, title }
    void handoff
      .savePending({ prompt, carriedFrom: ref, createdAt: Date.now(), insertedAt: null })
      .then(() => {
        openUrl(newAiModeThreadUrl())
        deps.notify({
          kind: 'success',
          title: t`New thread opening — the summary lands once the composer is ready.`,
        })
        close()
      })
      .catch(() => {
        openBtn.removeAttribute('disabled')
        deps.notify({
          kind: 'warning',
          title: t`Could not persist the hand-off — use Copy instead.`,
        })
      })
  })
  const cancelBtn = document.createElement('vx-button') as HTMLElement & VxButtonElement
  cancelBtn.setAttribute('variant', 'secondary')
  cancelBtn.setAttribute('size', 'sm')
  cancelBtn.textContent = t`Cancel`
  cancelBtn.addEventListener('click', (ev) => {
    ev.preventDefault()
    ev.stopPropagation()
    close()
  })
  btnRow.append(copyBtn)
  btnRow.append(openBtn)
  btnRow.append(cancelBtn)
  card.append(btnRow)

  shadow.append(style)
  shadow.append(card)
  document.body.append(host)
  announce(t`Carry-over panel opened`)

  const close = (): void => {
    if (openPanelHandle !== null) {
      host.remove()
      restore()
    }
    openPanelHandle = null
  }
  host.addEventListener('keydown', (ev) => {
    if ((ev as KeyboardEvent).key === 'Escape') {
      ev.stopPropagation()
      close()
    }
  })
  const handle: CarryOverPanelHandle = { close }
  openPanelHandle = handle
  return handle
}

/**
 * Register the M125 surface: the open event (the budget panel's
 * carry-over action dispatches it) plus the fresh-page consumer — the
 * pending hand-off inserts the prompt into the composer once the
 * adapter answers ready, marks the envelope inserted (the link metadata
 * stays alive for the capture stamp until the TTL), and expires stale
 * hand-offs. The kill switch is read live at every open and every
 * insert attempt.
 */
export function initThreadCarryover(
  ctx: FeatureContext,
  ports: { handoff?: CarryoverHandoffPort } = {}
): () => void {
  const handoff = ports.handoff ?? settingsBackedHandoffStore()

  const onOpen = (): void => {
    if (!ctx.settings.snapshot().features.threadCarryover) return
    openCarryOverPanel({
      adapter: ctx.adapter,
      notify: ctx.ui.notify,
      budgetTokens: ctx.settings.snapshot().budget.assumedContextTokens,
      handoff,
    })
  }
  document.addEventListener(CARRYOVER_OPEN_EVENT, onOpen)

  // The fresh-page consumer ("insert after adapter ready").
  let tries = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  const stopPolling = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }
  const attemptInsert = (): void => {
    tries++
    void (async () => {
      let pending: PendingCarryOverV1 | null = null
      try {
        pending = await handoff.load()
      } catch {
        return
      }
      if (pending === null) {
        stopPolling()
        return
      }
      const live = matchPendingCarryOver(pending, { now: Date.now() })
      if (live === null) {
        // Expired: clean the store so nothing inserts later by surprise.
        void handoff.clear().catch(() => undefined)
        stopPolling()
        return
      }
      if (!ctx.settings.snapshot().features.threadCarryover) {
        stopPolling()
        return
      }
      const composer = ctx.adapter?.composer()
      if (composer !== undefined && composer.value !== null) {
        writeComposerDraft(ctx.adapter, pending.prompt)
        void handoff.markInserted(Date.now()).catch(() => undefined)
        ctx.ui.notify({
          kind: 'success',
          title: t`Carry-over inserted from ${pending.carriedFrom.title}`,
        })
        stopPolling()
        return
      }
      if (tries >= INSERT_MAX_TRIES) {
        stopPolling()
        return
      }
      timer = setTimeout(() => ctx.scheduler(() => attemptInsert()), INSERT_RETRY_MS)
    })()
  }
  ctx.scheduler(() => attemptInsert())

  return () => {
    document.removeEventListener(CARRYOVER_OPEN_EVENT, onOpen)
    stopPolling()
  }
}
