/**
 * compare-panel — the M122 compare-two-answers panel (the DOM layer).
 *
 *   M122 (milestones/M122.md): "Compare two answers (regenerations,
 *   branches or threads) with text and code diffs and a merge-to-notes
 *   workflow."
 *   Scope pinned here (quoted verbatim):
 *   - "Pick two turns/threads" — the panel's two native <select> side
 *     pickers list the CURRENT thread's answers (the M60 turn sources over
 *     the adapter's M49 model) or the M108 library threads (`library.query`
 *     summaries + `library.thread` bodies — two fetches, never the whole
 *     library).
 *   - "Code diff with syntax highlighting." — the per-pair line rows
 *     render through the M52 pure tokenizer (`tokenizeCode`, the export
 *     dialog's trusted seam); an unknown language degrades to plain text.
 *   - "Highlight unique points per side." — the summary line carries the
 *     unique counts and every row's badge names its kind (aria-label
 *     included: "Accessible layout.").
 *   - "Export comparison." — the Copy action writes the pure layer's
 *     Markdown export to the clipboard (local, no network).
 *   - "Keyboard navigation." — the pure planCompareNavigation decision
 *     table drives the roving highlight (arrows/j+k rows, n+p changed
 *     rows, c code diffs, e export, Escape closes).
 *
 * The panel is a registered feature (`compare`, the M6 kill switch
 * `features.compare`, default on): the M60 rail header's Compare button
 * dispatches `vexel-compare-open` and the feature listens — a disabled
 * feature has no listener, so the button is an honest no-op. The card is
 * a Shadow-DOM custom element stamped `data-vexel-ui="true"` (AGENTS.md
 * §3B); it stores nothing and fetches nothing.
 */
import { t } from '@lingui/core/macro'
import '../i18n'
import { announce, saveFocus } from '@vexel/ui'
import { rpc } from '@vexel/protocol'
import type { SiteAdapter } from '../adapters/types'
import type { ThreadTurnSource } from './thread-model'
import {
  buildCompareReport,
  exportCompareMarkdown,
  planCompareNavigation,
  uniquePoints,
  type CompareNavTarget,
  type CompareReport,
  type CompareSide,
} from './compare-answers.ts'
import { tokenizeCode, type HighlightTokenKind } from './highlight/tokenizer.ts'
import { getSettingsSnapshot } from '../settings/store.ts'
import type { FeatureContext } from './host'
import type { NotifyFn } from './notify-queue'
import { UI_FONT_SANS, UI_RADII } from './ui-tokens'

// ---------------------------------------------------------------------------
// The side sources (this thread's answers / the M108 library)
// ---------------------------------------------------------------------------

/** Map the adapter's ResponseModel turns into the pure comparison input. */
export function answerTurnSources(adapter: SiteAdapter | undefined): readonly ThreadTurnSource[] {
  const model = adapter?.responseModel?.()
  if (!model) return []
  return model.turns.map((turn, ordinal) => ({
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
  }))
}

/** A side candidate in the pickers (turn or library thread). */
export interface CompareCandidate {
  id: string
  label: string
  kind: 'turn' | 'thread'
}

interface ThreadBody {
  id: string
  title: string
  turns: ReadonlyArray<{
    prompt: string | null
    blocks: ReadonlyArray<{ kind: string; text: string; language?: string | null }>
  }>
}

/** Project one M60 turn source into a CompareSide (paragraphs + code). */
export function sideFromTurn(turn: ThreadTurnSource): CompareSide {
  const paragraphs: string[] = []
  const codeBlocks: Array<{ language: string | null; code: string }> = []
  for (const block of turn.blocks) {
    if (block.kind === 'code') {
      codeBlocks.push({ language: block.language ?? null, code: block.text })
      continue
    }
    if (block.text.trim() !== '') paragraphs.push(block.text)
  }
  const label = t`Answer ${String(turn.ordinal + 1)}`
  return { id: 'turn-' + String(turn.ordinal), label, paragraphs, codeBlocks }
}

/** Project one library thread (the `library.thread` body) into a side. */
export function sideFromThread(thread: ThreadBody): CompareSide {
  const paragraphs: string[] = []
  const codeBlocks: Array<{ language: string | null; code: string }> = []
  for (const turn of thread.turns) {
    const prompt = (turn.prompt ?? '').trim()
    if (prompt !== '') paragraphs.push(prompt)
    for (const block of turn.blocks) {
      if (block.kind === 'code') {
        codeBlocks.push({ language: block.language ?? null, code: block.text })
        continue
      }
      if (block.text.trim() !== '') paragraphs.push(block.text)
    }
  }
  return {
    id: thread.id,
    label: thread.title === '' ? t`Untitled thread` : thread.title,
    paragraphs,
    codeBlocks,
  }
}

interface ThreadSummaryLike {
  id: string
  title: string
  turnCount: number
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
  width: min(680px, calc(100vw - 32px));
  max-height: min(80vh, 660px);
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
  font: inherit; font-size: 11.5px; padding: 4px 6px; max-width: 220px;
  border: 1px solid var(--vx-border, #dadce0); border-radius: 8px;
  background: var(--vx-surface, #fff); color: inherit;
}
.src { display: flex; gap: 2px; }
.src button, .btns button {
  appearance: none; border: 1px solid rgba(15, 23, 42, 0.12); background: #fff; color: var(--vx-accent, #1a73e8);
  font: inherit; font-size: 11.5px; font-weight: 600; padding: 4px 10px; border-radius: 999px; cursor: pointer;
}
.src button[aria-pressed='true'] { border-color: var(--vx-accent, #1a73e8); color: var(--vx-accent, #1a73e8); }
.src button:focus-visible, .btns button:focus-visible, .close:focus-visible {
  outline: 2px solid var(--vx-accent, #1a73e8); outline-offset: 1px;
}
.summary { color: var(--vx-on-surface-muted, #80868b); font-size: 11.5px; }
.summary b { color: var(--vx-on-surface, #1f1f1f); }
.rows { display: flex; flex-direction: column; gap: 6px; overflow: auto; min-height: 0; }
.row { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; border-radius: ${UI_RADII.row}; }
.row[data-kind='changed'] { background: rgba(26, 115, 232, 0.06); }
.row[data-kind='only-a'] { background: rgba(180, 83, 9, 0.08); }
.row[data-kind='only-b'] { background: rgba(180, 83, 9, 0.08); }
.cell {
  padding: 6px 8px; border: 1px solid var(--vx-border-subtle, #eceff1); border-radius: 8px;
  background: var(--vx-surface, #fff); white-space: pre-wrap; word-break: break-word; min-width: 0;
  font-size: 12px; line-height: 1.45;
}
.cell .badge {
  display: inline-block; margin-inline-end: 6px; border-radius: 999px; padding: 0 6px;
  font-size: 9.5px; font-weight: 650; color: var(--vx-on-surface-muted, #80868b);
  border: 1px solid var(--vx-border, #dadce0);
}
.row[data-kind='changed'] .cell .badge { color: var(--vx-accent, #1a73e8); border-color: var(--vx-accent, #1a73e8); }
.row[data-active='true'] .cell { outline: 2px solid var(--vx-accent, #1a73e8); outline-offset: 0; }
.cell.missing { color: var(--vx-on-surface-muted, #80868b); font-style: italic; }
.del { background: rgba(217, 48, 37, 0.10); }
.add { background: rgba(19, 132, 75, 0.12); }
.dline { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; white-space: pre-wrap; border-radius: 3px; padding: 0 2px; }
.codeblock {
  border: 1px solid var(--vx-border-subtle, #eceff1); border-radius: 8px; background: var(--vx-surface, #fff);
  padding: 6px 8px; overflow-x: auto;
}
.codeblock .dline { white-space: pre; }
.codehead { font-size: 10.5px; color: var(--vx-on-surface-muted, #80868b); margin-bottom: 4px; font-weight: 600; }
.empty { color: var(--vx-on-surface-muted, #80868b); }
.kbd-hint { color: var(--vx-on-surface-muted, #80868b); font-size: 10.5px; }
`

/** The subset of the export palette the diff tokens render with. */
const TOKEN_COLOR_BY_KIND = new Map<HighlightTokenKind, string>([
  ['keyword', '#1a73e8'],
  ['string', '#188038'],
  ['number', '#a8480d'],
  ['comment', '#70757a'],
  ['function', '#5b4ea8'],
  ['type', '#007b83'],
  ['decorator', '#007b83'],
])

let openPanelHandle: ComparePanelHandle | null = null

export interface ComparePanelDeps {
  adapter?: SiteAdapter
  notify: NotifyFn
  /** Prebuilt turn candidates (the DOM suite's seam; production derives them from the adapter). */
  turns?: readonly ThreadTurnSource[]
}

export interface ComparePanelHandle {
  close: () => void
}

export function getOpenComparePanel(): ComparePanelHandle | null {
  return openPanelHandle
}

export function closeComparePanel(): void {
  openPanelHandle?.close()
}

type SideSource = 'turns' | 'library'

export function openComparePanel(deps: ComparePanelDeps): ComparePanelHandle {
  closeComparePanel()
  const restore = saveFocus(document)

  const host = document.createElement('vexel-compare')
  host.setAttribute('data-vexel-ui', 'true')
  const shadow = host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = CARD_CSS
  const card = document.createElement('div')
  card.className = 'card'
  card.setAttribute('role', 'dialog')
  card.setAttribute('aria-label', t`Compare answers`)

  const head = document.createElement('div')
  head.className = 'head'
  const title = document.createElement('span')
  title.textContent = t`Compare answers`
  const closeBtn = document.createElement('button')
  closeBtn.type = 'button'
  closeBtn.className = 'close'
  closeBtn.setAttribute('aria-label', t`Close compare panel`)
  closeBtn.textContent = '×'
  head.append(title, closeBtn)

  const pickers = document.createElement('div')
  pickers.className = 'pickers'
  const src = document.createElement('div')
  src.className = 'src'
  src.setAttribute('role', 'group')
  src.setAttribute('aria-label', t`Comparison source`)
  const turnsBtn = document.createElement('button')
  turnsBtn.type = 'button'
  turnsBtn.textContent = t`This thread`
  const libraryBtn = document.createElement('button')
  libraryBtn.type = 'button'
  libraryBtn.textContent = t`Library`
  src.append(turnsBtn, libraryBtn)

  const labelA = document.createElement('label')
  labelA.textContent = t`Side A`
  const selectA = document.createElement('select')
  selectA.setAttribute('aria-label', t`Side A answer`)
  const labelB = document.createElement('label')
  labelB.textContent = t`Side B`
  const selectB = document.createElement('select')
  selectB.setAttribute('aria-label', t`Side B answer`)
  pickers.append(src, labelA, selectA, labelB, selectB)

  const btns = document.createElement('div')
  btns.className = 'btns'
  const copyBtn = document.createElement('button')
  copyBtn.type = 'button'
  copyBtn.textContent = t`Copy comparison as Markdown`
  btns.append(copyBtn)

  const summaryEl = document.createElement('div')
  summaryEl.className = 'summary'
  const rowsEl = document.createElement('div')
  rowsEl.className = 'rows'
  rowsEl.setAttribute('role', 'list')
  rowsEl.setAttribute('aria-label', t`Comparison rows`)
  const kbd = document.createElement('div')
  kbd.className = 'kbd-hint'
  kbd.textContent = t`↑/↓ rows · n/p changed · c code diffs · e copy · Esc closes`

  card.append(head, pickers, btns, summaryEl, rowsEl, kbd)
  shadow.append(style, card)
  document.body.append(host)
  announce(t`Compare answers opened`)

  let closed = false
  let source: SideSource = 'turns'
  let candidates: CompareCandidate[] = []
  // The selection lives in module state — the option's `selected` flag is
  // the single DOM source of truth (the read-back helper below), so the
  // panel never reads a `select.value` a host may not implement.
  let sideAId: string | null = null
  let sideBId: string | null = null
  const threadCache = new Map<string, ThreadBody>()
  let report: CompareReport | null = null
  let active: CompareNavTarget | null = null

  const close = (): void => {
    if (closed) return
    closed = true
    host.remove()
    restore()
    openPanelHandle = null
  }
  const handle: ComparePanelHandle = { close }
  openPanelHandle = handle
  closeBtn.addEventListener('click', close)
  host.addEventListener('keydown', (ev) => {
    if ((ev as KeyboardEvent).key === 'Escape') {
      ev.stopPropagation()
      close()
    }
  })

  const turnCandidates = (): CompareCandidate[] => {
    const turns = deps.turns ?? answerTurnSources(deps.adapter)
    const out: CompareCandidate[] = []
    for (const turn of turns) {
      if (turn.blocks.length === 0) continue
      out.push({
        id: 'turn-' + String(turn.ordinal),
        label: t`Answer ${String(turn.ordinal + 1)}`,
        kind: 'turn',
      })
    }
    return out
  }

  const renderCandidates = (): void => {
    selectA.textContent = ''
    selectB.textContent = ''
    const ids = candidates.map((c) => c.id)
    if (sideAId === null || !ids.includes(sideAId)) sideAId = candidates[0]?.id ?? null
    // Default B to the SECOND candidate — comparing an answer with itself
    // is never what opening the panel means.
    if (sideBId === null || !ids.includes(sideBId)) {
      sideBId = (candidates[1] ?? candidates[0])?.id ?? null
    }
    for (const candidate of candidates) {
      for (const [select, current] of [
        [selectA, sideAId],
        [selectB, sideBId],
      ] as const) {
        const option = document.createElement('option')
        option.setAttribute('value', candidate.id)
        option.textContent = candidate.label
        if (candidate.id === current) (option as { selected: boolean }).selected = true
        select.append(option)
      }
    }
  }

  /** The selected option's value — read from the options, never the select. */
  const selectedIdOf = (select: HTMLSelectElement): string | null => {
    for (const option of Array.from(select.options)) {
      if ((option as { selected?: boolean }).selected === true) {
        return option.getAttribute('value')
      }
    }
    return null
  }

  const setSourceButtons = (): void => {
    turnsBtn.setAttribute('aria-pressed', String(source === 'turns'))
    libraryBtn.setAttribute('aria-pressed', String(source === 'library'))
  }

  const resolveSide = async (candidate: CompareCandidate): Promise<CompareSide | null> => {
    if (candidate.kind === 'turn') {
      const turns = deps.turns ?? answerTurnSources(deps.adapter)
      const ordinal = Number(candidate.id.slice('turn-'.length))
      const turn = turns.find((entry) => entry.ordinal === ordinal)
      return turn ? sideFromTurn(turn) : null
    }
    let thread = threadCache.get(candidate.id)
    if (!thread) {
      const res = await rpc('library.thread', { id: candidate.id })
      if (!res.ok || !res.value.thread) return null
      thread = {
        id: res.value.thread.id,
        title: res.value.thread.title,
        turns: res.value.thread.turns,
      }
      threadCache.set(candidate.id, thread)
    }
    return sideFromThread(thread)
  }

  const tokenSpans = (text: string, language: string | null): Node[] => {
    if (!language) return [document.createTextNode(text)]
    try {
      const lineTokens = tokenizeCode(text, language)
      const lineText = text.split('\n')
      const out: Node[] = []
      for (const { line, tokens } of lineTokens) {
        if (line > 0) out.push(document.createTextNode('\n'))
        const sourceLine = lineTokens.length === 1 ? text : (lineText[line] ?? '')
        for (const token of tokens) {
          const span = document.createElement('span')
          const slice = sourceLine.slice(token.start, token.end)
          if (token.kind) {
            const color = TOKEN_COLOR_BY_KIND.get(token.kind)
            if (color) span.style.color = color
          }
          span.textContent = slice
          out.push(span)
        }
      }
      return out
    } catch {
      // An unknown language degrades to plain text, never a crash.
      return [document.createTextNode(text)]
    }
  }

  const renderSideCell = (text: string | null, kindBadge: string, label: string): HTMLElement => {
    const cell = document.createElement('div')
    cell.className = 'cell' + (text === null ? ' missing' : '')
    const badge = document.createElement('span')
    badge.className = 'badge'
    badge.textContent = kindBadge
    cell.append(badge)
    if (text === null) cell.append(document.createTextNode('—'))
    else cell.append(document.createTextNode(text))
    cell.setAttribute(
      'aria-label',
      label + ' — ' + kindBadge + (text === null ? '' : ': ' + text.slice(0, 120))
    )
    return cell
  }

  const renderCodeRow = (pair: CompareReport['codeDiffs'][number], index: number): HTMLElement => {
    const row = document.createElement('div')
    row.className = 'row'
    row.dataset.kind = 'code'
    row.dataset.code = String(index)
    row.setAttribute('role', 'listitem')
    row.setAttribute('aria-label', t`Code diff ${String(index + 1)}`)
    const block = document.createElement('div')
    block.className = 'codeblock'
    const headEl = document.createElement('div')
    headEl.className = 'codehead'
    const lang = pair.language ?? t`code`
    const sideLabel =
      pair.aIndex !== null && pair.bIndex !== null
        ? t`A${String(pair.aIndex + 1)} vs B${String(pair.bIndex + 1)}`
        : pair.aIndex !== null
          ? t`only in A${String(pair.aIndex + 1)}`
          : t`only in B${String((pair.bIndex ?? 0) + 1)}`
    headEl.textContent =
      lang + ' · ' + sideLabel + ' · +' + String(pair.added) + ' / -' + String(pair.removed)
    block.append(headEl)
    for (const line of pair.rows) {
      const lineEl = document.createElement('div')
      lineEl.className =
        'dline' + (line.kind === 'del' ? ' del' : line.kind === 'add' ? ' add' : '')
      const sign = line.kind === 'del' ? '-' : line.kind === 'add' ? '+' : ' '
      lineEl.append(document.createTextNode(sign + ' '))
      for (const node of tokenSpans(line.text, pair.language)) lineEl.append(node)
      block.append(lineEl)
    }
    row.append(block)
    return row
  }

  const renderReport = (): void => {
    rowsEl.textContent = ''
    summaryEl.textContent = ''
    if (!report) {
      const empty = document.createElement('div')
      empty.className = 'empty'
      empty.textContent =
        candidates.length === 0
          ? t`Nothing to compare yet — pick two answers or threads.`
          : t`Nothing to compare — both sides are empty.`
      rowsEl.append(empty)
      return
    }
    const pct = Math.round(report.similarity * 100)
    const unique = uniquePoints(report)
    const strong = document.createElement('b')
    strong.textContent =
      String(report.sameCount) +
      ' ' +
      t`same` +
      ' · ' +
      String(report.changedCount) +
      ' ' +
      t`changed` +
      ' · ' +
      String(report.onlyACount) +
      ' ' +
      t`only in A` +
      ' · ' +
      String(report.onlyBCount) +
      ' ' +
      t`only in B`
    summaryEl.append(strong, document.createTextNode(' · ' + String(pct) + '% ' + t`identical`))
    if (unique.a.length > 0 || unique.b.length > 0) {
      summaryEl.append(
        document.createTextNode(
          ' · ' + t`unique: ${String(unique.a.length)} in A, ${String(unique.b.length)} in B`
        )
      )
    }
    if (report.rows.length === 0 && report.codeDiffs.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'empty'
      empty.textContent = t`Nothing to compare — both sides are empty.`
      rowsEl.append(empty)
      return
    }
    let rowIndex = 0
    for (const row of report.rows) {
      const rowEl = document.createElement('div')
      rowEl.className = 'row'
      rowEl.dataset.kind = row.kind
      rowEl.dataset.row = String(rowIndex)
      rowEl.setAttribute('role', 'listitem')
      const badgeA =
        row.kind === 'same' ? t`same` : row.kind === 'changed' ? t`changed` : t`only in A`
      const badgeB =
        row.kind === 'same' ? t`same` : row.kind === 'changed' ? t`changed` : t`only in B`
      rowEl.setAttribute(
        'aria-label',
        badgeA +
          (row.aText !== null ? ' — ' + row.aText.slice(0, 120) : '') +
          ' | ' +
          badgeB +
          (row.bText !== null ? ' — ' + row.bText.slice(0, 120) : '')
      )
      rowEl.append(
        renderSideCell(row.aText, badgeA, report.a.label),
        renderSideCell(row.bText, badgeB, report.b.label)
      )
      rowsEl.append(rowEl)
      rowIndex++
    }
    let codeIndex = 0
    for (const pair of report.codeDiffs) {
      rowsEl.append(renderCodeRow(pair, codeIndex))
      codeIndex++
    }
    // Re-apply the roving highlight after a re-render.
    if (active) setActive(active)
  }

  const setActive = (target: CompareNavTarget): void => {
    active = target
    const attr = target.kind === 'row' ? 'data-row' : 'data-code'
    for (const row of rowsEl.querySelectorAll('.row[data-row], .row[data-code]')) {
      const isActive = row.getAttribute(attr) === String(target.index)
      row.setAttribute('data-active', String(isActive))
      if (isActive) {
        row.setAttribute('aria-current', 'true')
        const element = row as HTMLElement
        if (typeof element.scrollIntoView === 'function') {
          element.scrollIntoView({ block: 'nearest' })
        }
      } else {
        row.removeAttribute('aria-current')
      }
    }
  }

  const refresh = async (): Promise<void> => {
    const candidateA = candidates.find((c) => c.id === sideAId)
    const candidateB = candidates.find((c) => c.id === sideBId)
    if (!candidateA || !candidateB) {
      report = null
      renderReport()
      return
    }
    const sideA = await resolveSide(candidateA)
    const sideB = await resolveSide(candidateB)
    if (closed) return
    if (!sideA || !sideB) {
      report = null
      renderReport()
      return
    }
    report = buildCompareReport(sideA, sideB)
    active = null
    renderReport()
  }

  const loadSource = async (): Promise<void> => {
    if (source === 'turns') {
      candidates = turnCandidates()
      renderCandidates()
      await refresh()
      return
    }
    const res = await rpc('library.query', {
      query: '',
      tag: undefined,
      collection: undefined,
      view: 'all',
      siteId: undefined,
      limit: 200,
    })
    if (closed) return
    candidates = res.ok
      ? (res.value.threads as ThreadSummaryLike[]).map((thread) => ({
          id: thread.id,
          label:
            (thread.title === '' ? t`Untitled thread` : thread.title) +
            ' (' +
            String(thread.turnCount) +
            ')',
          kind: 'thread',
        }))
      : []
    renderCandidates()
    await refresh()
  }

  turnsBtn.addEventListener('click', () => {
    source = 'turns'
    setSourceButtons()
    void loadSource()
  })
  libraryBtn.addEventListener('click', () => {
    source = 'library'
    setSourceButtons()
    void loadSource()
  })
  selectA.addEventListener('change', () => {
    sideAId = selectedIdOf(selectA)
    void refresh()
  })
  selectB.addEventListener('change', () => {
    sideBId = selectedIdOf(selectB)
    void refresh()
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
    if (!report) return
    const md = exportCompareMarkdown(report)
    if (md === '') {
      deps.notify({ kind: 'info', title: t`Nothing to compare yet.` })
      return
    }
    void copyText(md, t`Comparison copied as Markdown.`)
  })

  // Keyboard navigation over the pure decision table.
  host.addEventListener('keydown', (ev) => {
    const kev = ev as KeyboardEvent
    if (kev.key === 'Escape' || kev.altKey || kev.ctrlKey || kev.metaKey) return
    if (!report) return
    const commands: Record<string, Parameters<typeof planCompareNavigation>[2]> = {
      ArrowDown: 'next',
      j: 'next',
      ArrowUp: 'prev',
      k: 'prev',
      n: 'next-diff',
      p: 'prev-diff',
      c: 'next-code',
    }
    const command = commands[kev.key]
    if (command) {
      const target = planCompareNavigation(report, active, command)
      if (target) {
        setActive(target)
        kev.preventDefault()
        kev.stopPropagation()
      }
      return
    }
    if (kev.key === 'e') {
      copyBtn.click()
      kev.preventDefault()
    }
  })

  setSourceButtons()
  void loadSource()

  return handle
}

// ---------------------------------------------------------------------------
// The feature init (the M6 registry entry listens for the rail's event)
// ---------------------------------------------------------------------------

/** The rail header dispatches this; the registered feature listens. */
export const COMPARE_OPEN_EVENT = 'vexel-compare-open'

export function initCompare(ctx: FeatureContext): () => void {
  const onOpen = (): void => {
    // The kill switch is checked live (the M6 dispose contract): a
    // disabled feature answers the event with nothing.
    if (!getSettingsSnapshot().features.compare) return
    openComparePanel({ adapter: ctx.adapter, notify: ctx.ui.notify })
  }
  document.addEventListener(COMPARE_OPEN_EVENT, onOpen)
  return () => {
    document.removeEventListener(COMPARE_OPEN_EVENT, onOpen)
    closeComparePanel()
  }
}
