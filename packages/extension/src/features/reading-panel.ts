/**
 * reading-panel — the M137 reading card (the DOM layer).
 *
 *   M137 (milestones/M137.md): "Offer one-click TL;DR, outline and
 *   extraction of TODOs/commands/links from long answers using on-device
 *   models with heuristics fallback."
 *
 * Scope pinned here (quoted verbatim):
 *   - "Action bar per answer with local summarization." — the card's
 *     TL;DR tab rides the M105 `ai.run` seam (the on-device tier) and the
 *     bundled M105 extractive engine is the heuristic fallback; the
 *     verdict is ALWAYS labeled "generated" with its engine line
 *     (acceptance criterion: "Summaries labeled as generated.").
 *   - "Outline generation from headings/semantic." — the outline tab
 *     renders the pure layer's entries as jump rows over the M49 block
 *     anchors (the risk mitigation's "source jump links"); detached
 *     turns jump nowhere and say so honestly.
 *   - "Extractors for TODOs, commands (display only), links." — the
 *     extract tab lists the pure layer's items; commands carry the
 *     display-only note (Vexel never executes an extracted command).
 *   - "Copy/insert results." — the Copy action writes the pure digest to
 *     the clipboard (local, no network).
 *
 * The card drives from ONE keyboard decision table (the pure
 * planReadingAction — acceptance criterion: "Actions work offline."
 * holds for the whole card: outline and extraction are pure-local, and
 * the TL;DR tab degrades to the bundled engine whenever the AI tier is
 * off or unreachable).
 *
 * The panel is a registered feature (`reading`, the M6 kill switch
 * `features.reading`, default on): the M60 rail header's Read button
 * dispatches `vexel-reading-open` and the feature listens — a disabled
 * feature has no listener, so the button is an honest no-op. The card is
 * a Shadow-DOM custom element stamped `data-vexel-ui="true"` (AGENTS.md
 * §3B); it stores nothing and fetches nothing (the only route is the
 * on-device ai.run).
 */
import { t } from '@lingui/core/macro'
import '../i18n'
import { announce, saveFocus } from '@vexel/ui'
import { rpc } from '@vexel/protocol'
import type { ResponseTurnModel, ResponseModel } from '../adapters/response-model'
import type { SiteAdapter } from '../adapters/types'
import type { ThreadTurnSource } from './thread-model'
import {
  exportReadingMarkdown,
  buildReadingOutline,
  extractReadingItems,
  heuristicTldr,
  planReadingAction,
  planTldr,
  sanitizeTldrReply,
  type ReadingAction,
  type ReadingOutline,
  type ReadingTab,
  type TldrVerdict,
} from './reading-mode.ts'
import { getSettingsSnapshot } from '../settings/store.ts'
import type { FeatureContext } from './host'
import type { NotifyFn } from './notify-queue'
import { UI_FONT_SANS, UI_RADII } from './ui-tokens'

// ---------------------------------------------------------------------------
// The answer sources (this thread's answers over the M49 model)
// ---------------------------------------------------------------------------

/** One pickable answer: the pure source plus its jump anchors. */
export interface ReadingAnswer {
  ordinal: number
  prompt: string | null
  source: ThreadTurnSource
  model: ResponseTurnModel | null
}

/** Map the adapter's ResponseModel into the reading card's inputs. */
export function readingAnswers(adapter: SiteAdapter | undefined): ReadingAnswer[] {
  let model: ResponseModel | undefined
  try {
    model = adapter?.responseModel?.()
  } catch {
    model = undefined
  }
  if (!model) return []
  return model.turns.map((turn, ordinal) => ({
    ordinal,
    prompt: turn.userText,
    model: turn,
    source: {
      ordinal,
      detached: false,
      prompt: turn.userText,
      blocks: turn.blocks.map((block) => ({
        kind: block.kind,
        text: block.text,
        level: block.level,
        language: block.language,
        href: block.href ?? null,
      })),
    },
  }))
}

// ---------------------------------------------------------------------------
// The panel card
// ---------------------------------------------------------------------------

const CARD_CSS = `
.card {
  position: fixed;
  top: 16px;
  right: 16px;
  z-index: 2147483645;
  width: min(640px, calc(100vw - 32px));
  max-height: min(80vh, 640px);
  display: flex;
  flex-direction: column;
  gap: 8px;
  background: var(--vx-surface, #fff);
  color: var(--vx-on-surface, #1f1f1f);
  border: 1px solid var(--vx-border, #dadce0);
  border-radius: 14px;
  box-shadow: var(--vx-shadow-floating, 0 12px 32px rgba(15, 23, 42, 0.14));
  font-family: ${UI_FONT_SANS};
  font-size: 12.5px;
  padding: 12px;
  overflow: hidden;
}
.head { display: flex; align-items: center; justify-content: space-between; font-weight: 650; }
.close { appearance: none; border: none; background: transparent; color: var(--vx-on-surface-muted, #80868b); font: inherit; cursor: pointer; padding: 2px 6px; }
.pickers { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.pickers label { color: var(--vx-on-surface-muted, #80868b); font-size: 11px; font-weight: 600; }
.pickers select {
  font: inherit; font-size: 11.5px; padding: 4px 6px; max-width: 260px;
  border: 1px solid var(--vx-border, #dadce0); border-radius: 8px;
  background: var(--vx-surface, #fff); color: inherit;
}
.tabs { display: flex; gap: 2px; }
.tabs button, .btns button {
  appearance: none; border: 1px solid rgba(15, 23, 42, 0.12); background: #fff; color: var(--vx-accent, #1a73e8);
  font: inherit; font-size: 11.5px; font-weight: 600; padding: 4px 10px; border-radius: 999px; cursor: pointer;
}
.tabs button[aria-selected='true'] { border-color: var(--vx-accent, #1a73e8); color: var(--vx-accent, #1a73e8); background: rgba(26, 115, 232, 0.06); }
.tabs button:focus-visible, .btns button:focus-visible, .close:focus-visible, .row-item:focus-visible {
  outline: 2px solid var(--vx-accent, #1a73e8); outline-offset: 1px;
}
.body { display: flex; flex-direction: column; gap: 6px; overflow: auto; min-height: 120px; }
.tldr { padding: 8px 10px; border: 1px solid var(--vx-border-subtle, #eceff1); border-radius: 8px; white-space: pre-wrap; line-height: 1.5; }
.label { font-size: 10.5px; color: var(--vx-on-surface-muted, #80868b); font-style: italic; }
.row-item {
  display: flex; gap: 6px; align-items: baseline; text-align: left;
  appearance: none; border: 1px solid var(--vx-border-subtle, #eceff1); border-radius: ${UI_RADII.row};
  background: var(--vx-surface, #fff); color: inherit; font: inherit; font-size: 12px;
  padding: 6px 8px; cursor: pointer; width: 100%;
}
.row-item[data-active='true'] { outline: 2px solid var(--vx-accent, #1a73e8); outline-offset: 0; }
.badge {
  flex: none; display: inline-block; border-radius: 999px; padding: 0 6px;
  font-size: 9.5px; font-weight: 650; color: var(--vx-on-surface-muted, #80868b);
  border: 1px solid var(--vx-border, #dadce0);
}
.badge[data-kind='todo'] { color: #b46009; border-color: #b46009; }
.badge[data-kind='command'] { color: #188038; border-color: #188038; }
.badge[data-kind='link'] { color: var(--vx-accent, #1a73e8); border-color: var(--vx-accent, #1a73e8); }
.badge[data-kind='heading'] { color: var(--vx-accent, #1a73e8); border-color: var(--vx-accent, #1a73e8); }
.badge[data-kind='code'] { color: #5b4ea8; border-color: #5b4ea8; }
.badge[data-kind='list'] { color: var(--vx-on-surface-muted, #80868b); border-color: var(--vx-border, #dadce0); }
.cmd { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; }
.empty { color: var(--vx-on-surface-muted, #80868b); }
.kbd-hint { color: var(--vx-on-surface-muted, #80868b); font-size: 10.5px; }
`

let openPanelHandle: ReadingPanelHandle | null = null

export interface ReadingPanelDeps {
  adapter?: SiteAdapter
  notify: NotifyFn
  /** Prebuilt answers (the DOM suite's seam; production derives them from the adapter). */
  answers?: readonly ReadingAnswer[]
}

export interface ReadingPanelHandle {
  close: () => void
}

export function getOpenReadingPanel(): ReadingPanelHandle | null {
  return openPanelHandle
}

export function closeReadingPanel(): void {
  openPanelHandle?.close()
}

export function openReadingPanel(deps: ReadingPanelDeps): ReadingPanelHandle {
  const restore = saveFocus(document)

  const host = document.createElement('vexel-reading')
  host.setAttribute('data-vexel-ui', 'true')
  const shadow = host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = CARD_CSS
  const card = document.createElement('div')
  card.className = 'card'
  card.setAttribute('role', 'dialog')
  card.setAttribute('aria-label', t`Reading mode`)

  const head = document.createElement('div')
  head.className = 'head'
  const title = document.createElement('span')
  title.textContent = t`Reading mode`
  const closeBtn = document.createElement('button')
  closeBtn.type = 'button'
  closeBtn.className = 'close'
  closeBtn.setAttribute('aria-label', t`Close reading panel`)
  closeBtn.textContent = '×'
  head.append(title, closeBtn)

  const pickers = document.createElement('div')
  pickers.className = 'pickers'
  const labelEl = document.createElement('label')
  labelEl.textContent = t`Answer`
  const select = document.createElement('select')
  select.setAttribute('aria-label', t`Answer to read`)
  pickers.append(labelEl, select)

  const tabs = document.createElement('div')
  tabs.className = 'tabs'
  tabs.setAttribute('role', 'tablist')
  tabs.setAttribute('aria-label', t`Reading actions`)
  const tabButtons = new Map<ReadingTab, HTMLButtonElement>()
  for (const [tab, label] of [
    ['tldr', t`TL;DR`],
    ['outline', t`Outline`],
    ['extract', t`Extract`],
  ] as const) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.setAttribute('role', 'tab')
    btn.textContent = label
    btn.addEventListener('click', () => {
      state.tab = tab
      render()
    })
    tabButtons.set(tab, btn)
    tabs.append(btn)
  }

  const btns = document.createElement('div')
  btns.className = 'btns'
  const copyBtn = document.createElement('button')
  copyBtn.type = 'button'
  copyBtn.textContent = t`Copy digest as Markdown`
  const refreshBtn = document.createElement('button')
  refreshBtn.type = 'button'
  refreshBtn.textContent = t`Summarize again`
  btns.append(copyBtn, refreshBtn)

  const body = document.createElement('div')
  body.className = 'body'
  const kbd = document.createElement('div')
  kbd.className = 'kbd-hint'
  kbd.textContent = t`←/→ tabs · ↑/↓ items · t/o/e tab · c copy · Esc closes`

  card.append(head, pickers, tabs, btns, body, kbd)
  shadow.append(style, card)
  document.body.append(host)
  announce(t`Reading mode opened`)

  const answers = deps.answers ?? readingAnswers(deps.adapter)
  const outlineCache = new Map<number, ReadingOutline>()
  const itemsCache = new Map<number, ReturnType<typeof extractReadingItems>>()
  const tldrCache = new Map<number, TldrVerdict>()
  let closed = false
  let currentOrdinal = answers[answers.length - 1]?.ordinal ?? -1
  const state = { tab: 'tldr' as ReadingTab, itemAt: 0, itemCount: 0 }

  const close = (): void => {
    if (closed) return
    closed = true
    host.remove()
    restore()
    openPanelHandle = null
  }
  const handle: ReadingPanelHandle = { close }
  openPanelHandle = handle
  closeBtn.addEventListener('click', close)
  host.addEventListener('keydown', (ev) => {
    if ((ev as KeyboardEvent).key === 'Escape') {
      ev.stopPropagation()
      close()
    }
  })

  const answer = (): ReadingAnswer | null =>
    answers.find((a) => a.ordinal === currentOrdinal) ?? null

  const selectedIdOf = (): number | null => {
    for (const option of Array.from(select.options)) {
      if ((option as { selected?: boolean }).selected === true) {
        return Number(option.getAttribute('value'))
      }
    }
    return null
  }

  const renderCandidates = (): void => {
    select.textContent = ''
    for (const candidate of answers) {
      const option = document.createElement('option')
      option.setAttribute('value', String(candidate.ordinal))
      option.textContent =
        candidate.prompt === null || candidate.prompt.trim() === ''
          ? t`Answer ${String(candidate.ordinal + 1)}`
          : candidate.prompt.slice(0, 64)
      if (candidate.ordinal === currentOrdinal) (option as { selected: boolean }).selected = true
      select.append(option)
    }
  }

  const outlineOf = (entry: ReadingAnswer): ReadingOutline => {
    let outline = outlineCache.get(entry.ordinal)
    if (!outline) {
      outline = buildReadingOutline([entry.source])
      outlineCache.set(entry.ordinal, outline)
    }
    return outline
  }

  const itemsOf = (entry: ReadingAnswer): ReturnType<typeof extractReadingItems> => {
    let items = itemsCache.get(entry.ordinal)
    if (!items) {
      items = extractReadingItems([entry.source])
      itemsCache.set(entry.ordinal, items)
    }
    return items
  }

  /** The AI tier run with the honest, always-labeled heuristic fallback. */
  const runTldr = async (entry: ReadingAnswer): Promise<TldrVerdict> => {
    const settings = getSettingsSnapshot()
    const plan = planTldr(entry.source, { aiEnabled: settings.ai.enabled, governorOk: true })
    if (plan.kind === 'empty') {
      deps.notify({ kind: 'info', title: t`Nothing to summarize — this answer has no prose.` })
      return { text: '', engine: 'heuristic', generated: true, turnOrdinal: entry.ordinal }
    }
    if (plan.kind === 'ai') {
      try {
        const res = await rpc('ai.run', {
          task: 'summarize',
          input: plan.input,
          streaming: undefined,
          timeoutMs: plan.timeoutMs,
        })
        if (res.ok && res.value.outcome === 'done' && res.value.text) {
          const clean = sanitizeTldrReply(res.value.text, plan.maxSentences)
          if (clean !== null) {
            return { text: clean, engine: 'native', generated: true, turnOrdinal: entry.ordinal }
          }
        }
      } catch {
        // The tier is unreachable — the heuristic fallback answers (AC 1).
      }
    }
    const heuristicPlan =
      plan.kind === 'heuristic'
        ? plan
        : {
            kind: 'heuristic' as const,
            input: plan.input,
            maxSentences: plan.maxSentences,
            turnOrdinal: plan.turnOrdinal,
          }
    return heuristicTldr(heuristicPlan)
  }

  const ensureTldr = (entry: ReadingAnswer): TldrVerdict | null => {
    const cached = tldrCache.get(entry.ordinal)
    if (cached) return cached
    void (async () => {
      const verdict = await runTldr(entry)
      if (closed || entry.ordinal !== currentOrdinal) return
      tldrCache.set(entry.ordinal, verdict)
      if (state.tab === 'tldr') render()
    })()
    return null
  }

  /** The jump: the M49 anchor for the block, the turn root as the fallback. */
  const jumpToBlock = (entry: ReadingAnswer, blockIndex: number): void => {
    const anchor = entry.model?.anchors?.[blockIndex] ?? null
    const target = anchor && anchor.isConnected ? anchor : (entry.model?.root ?? null)
    if (!target || entry.model === null || !target.isConnected) {
      if (entry.source.detached) {
        deps.notify({
          kind: 'info',
          title: t`Restored turn — the outline works, but there is nothing to jump to.`,
        })
      }
      return
    }
    if (typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ block: 'start' })
    }
  }

  const render = (): void => {
    // Clamp against the PREVIOUS count (state carries it across renders),
    // then re-render and refresh the count.
    state.itemAt = Math.min(state.itemAt, Math.max(0, state.itemCount - 1))
    for (const [tab, btn] of tabButtons) {
      btn.setAttribute('aria-selected', String(state.tab === tab))
    }
    body.textContent = ''
    const entry = answer()
    if (!entry) {
      const empty = document.createElement('div')
      empty.className = 'empty'
      empty.textContent = t`No answers yet — ask something first.`
      body.append(empty)
      state.itemCount = 0
      return
    }
    state.itemCount = 0
    if (state.tab === 'tldr') {
      const verdict = ensureTldr(entry)
      if (verdict === null) {
        const pending = document.createElement('div')
        pending.className = 'empty'
        pending.setAttribute('role', 'status')
        pending.textContent = t`Summarizing on-device…`
        body.append(pending)
        return
      }
      if (verdict.text === '') {
        const empty = document.createElement('div')
        empty.className = 'empty'
        empty.textContent = t`Nothing to summarize — this answer has no prose.`
        body.append(empty)
        return
      }
      const box = document.createElement('div')
      box.className = 'tldr'
      box.setAttribute('tabindex', '0')
      box.textContent = verdict.text
      const label = document.createElement('div')
      label.className = 'label'
      const engineLabel =
        verdict.engine === 'native' ? t`on-device model` : t`bundled heuristic engine`
      label.textContent = t`Generated summary — ${engineLabel}, verify against the answer.`
      body.append(box, label)
      state.itemCount = 1
      return
    }
    if (state.tab === 'outline') {
      const outline = outlineOf(entry)
      if (outline.entries.length === 0) {
        const empty = document.createElement('div')
        empty.className = 'empty'
        empty.textContent = t`No outline — this answer has no headings, lists or code.`
        body.append(empty)
        return
      }
      for (let i = 0; i < outline.entries.length; i++) {
        const item = outline.entries[i]
        if (!item) continue
        const rowBtn = document.createElement('button')
        rowBtn.type = 'button'
        rowBtn.className = 'row-item'
        rowBtn.dataset.item = String(i)
        rowBtn.setAttribute('data-active', String(state.itemAt === i))
        const badge = document.createElement('span')
        badge.className = 'badge'
        badge.dataset.kind = item.kind
        badge.textContent =
          item.kind === 'heading'
            ? 'h' + String(item.level ?? 2)
            : item.kind === 'code'
              ? 'code'
              : 'list'
        const text = document.createElement('span')
        text.textContent = item.label + (item.detached ? t` (restored turn)` : '')
        rowBtn.append(badge, text)
        rowBtn.addEventListener('click', () => {
          if (!item.detached) jumpToBlock(entry, item.blockIndex)
          else
            deps.notify({
              kind: 'info',
              title: t`Restored turn — the outline works, but there is nothing to jump to.`,
            })
        })
        body.append(rowBtn)
      }
      if (outline.truncated) {
        const note = document.createElement('div')
        note.className = 'label'
        note.textContent = t`Outline truncated at ${String(outline.entries.length)} entries.`
        body.append(note)
      }
      state.itemCount = outline.entries.length
      return
    }
    const items = itemsOf(entry)
    if (items.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'empty'
      empty.textContent = t`Nothing extracted — no TODOs, commands or links in this answer.`
      body.append(empty)
      return
    }
    for (let i = 0; i < items.length; i++) {
      const item = items[i]
      if (!item) continue
      const rowBtn = document.createElement('button')
      rowBtn.type = 'button'
      rowBtn.className = 'row-item'
      rowBtn.dataset.item = String(i)
      rowBtn.setAttribute('data-active', String(state.itemAt === i))
      rowBtn.setAttribute(
        'aria-label',
        (item.kind === 'todo' ? t`TODO` : item.kind === 'command' ? t`Command` : t`Link`) +
          ': ' +
          item.text.slice(0, 120)
      )
      const badge = document.createElement('span')
      badge.className = 'badge'
      badge.dataset.kind = item.kind
      badge.textContent =
        item.kind === 'todo' ? t`TODO` : item.kind === 'command' ? t`Command` : t`Link`
      const text = document.createElement('span')
      text.className = item.kind === 'command' ? 'cmd' : ''
      text.textContent = item.text
      rowBtn.append(badge, text)
      rowBtn.addEventListener('click', () => {
        if (item.kind === 'link' && item.detail) {
          jumpToBlock(entry, item.blockIndex)
          return
        }
        jumpToBlock(entry, item.blockIndex)
      })
      body.append(rowBtn)
    }
    const note = document.createElement('div')
    note.className = 'label'
    note.textContent = t`Commands are display only — Vexel never executes them.`
    body.append(note)
    state.itemCount = items.length
  }

  select.addEventListener('change', () => {
    const id = selectedIdOf()
    if (id !== null && Number.isFinite(id)) {
      currentOrdinal = id
      state.itemAt = 0
      render()
    }
  })

  const copyText = async (text: string, okLabel: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text)
      deps.notify({ kind: 'success', title: okLabel })
    } catch {
      deps.notify({ kind: 'warning', title: t`Clipboard unavailable — select and copy instead.` })
    }
  }

  copyBtn.addEventListener('click', () => {
    const entry = answer()
    if (!entry) return
    const md = exportReadingMarkdown({
      turnOrdinal: entry.ordinal,
      tldr: tldrCache.get(entry.ordinal) ?? null,
      outline: outlineOf(entry),
      items: itemsOf(entry),
    })
    void copyText(md, t`Reading digest copied as Markdown.`)
  })

  refreshBtn.addEventListener('click', () => {
    const entry = answer()
    if (!entry) return
    tldrCache.delete(entry.ordinal)
    if (state.tab !== 'tldr') state.tab = 'tldr'
    render()
  })

  // The keyboard table — the pointer and the keyboard share one path.
  host.addEventListener('keydown', (ev) => {
    const kev = ev as KeyboardEvent
    if (kev.altKey || kev.ctrlKey || kev.metaKey) return
    const action: ReadingAction = planReadingAction(state, kev.key)
    if (action.kind === 'none') return
    if (action.kind === 'close') {
      kev.stopPropagation()
      close()
      kev.preventDefault()
      return
    }
    if (action.kind === 'tab') {
      state.tab = action.to
      state.itemAt = 0
      render()
      kev.preventDefault()
      return
    }
    if (action.kind === 'item') {
      state.itemAt = action.to
      render()
      const row = body.querySelector<HTMLElement>(
        '.row-item[data-item="' + String(action.to) + '"]'
      )
      row?.focus()
      kev.preventDefault()
      return
    }
    copyBtn.click()
    kev.preventDefault()
  })

  renderCandidates()
  render()

  return handle
}

// ---------------------------------------------------------------------------
// The feature init (the M6 registry entry listens for the rail's event)
// ---------------------------------------------------------------------------

/** The rail header dispatches this; the registered feature listens. */
export const READING_OPEN_EVENT = 'vexel-reading-open'

export function initReading(ctx: FeatureContext): () => void {
  const onOpen = (): void => {
    // The kill switch is checked live (the M6 dispose contract): a
    // disabled feature answers the event with nothing.
    if (!getSettingsSnapshot().features.reading) return
    openReadingPanel({ adapter: ctx.adapter, notify: ctx.ui.notify })
  }
  document.addEventListener(READING_OPEN_EVENT, onOpen)
  return () => {
    document.removeEventListener(READING_OPEN_EVENT, onOpen)
    closeReadingPanel()
  }
}
