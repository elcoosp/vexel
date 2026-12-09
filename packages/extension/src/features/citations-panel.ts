/**
 * citations-panel — the M121 citations and sources panel (the DOM layer).
 *
 *   M121 (milestones/M121.md): "Extract links and citations from answers
 *   into a panel with dedupe, domain grouping, reader view and
 *   bibliography export."
 *   Acceptance criteria pinned in the pure layer + the suites:
 *   - "All citations in fixtures extracted." — the extraction reads the
 *     adapter's M49 ResponseModel through the M60 ThreadTurnSource seam
 *     (the SAME mapping the M62 copy model feeds).
 *   - "No automatic network fetching." — opening the panel, grouping and
 *     exporting NEVER fetch; only the explicit Read / Check buttons ride
 *     the internal 'citations' net channel (background fetch with the
 *     optional per-origin permission requested on the click).
 *   - "Export formats valid." — the exports are the pure layer's
 *     Markdown/BibTeX formatters, copied verbatim to the clipboard.
 *
 * The panel is a registered feature (`citations`, the M6 kill switch
 * `features.citations`): the M60 rail header's Sources button dispatches
 * `vexel-citations-open` and the feature listens — a disabled feature has
 * no listener, so the button becomes an honest no-op. The card itself is
 * a Shadow-DOM custom element (never a Google class, never a jsname).
 */
import { t } from '@lingui/core/macro'
import '../i18n'
import { sendInternal } from '@vexel/protocol'
import type { SiteAdapter } from '../adapters/types'
import type { ThreadTurnSource } from './thread-model'
import {
  citationsToBibtex,
  citationsToMarkdown,
  collectCitations,
  groupCitationsByDomain,
  planCitationAction,
  qualityHint,
  type SourceCitation,
} from './citations.ts'
import { getSettingsSnapshot } from '../settings/store.ts'
import type { FeatureContext } from './host'
import type { NotifyFn } from './notify-queue'
import { UI_FONT_SANS, UI_RADII } from './ui-tokens'

// ---------------------------------------------------------------------------
// The net port (the internal channel; the unit/DOM suites inject fakes)
// ---------------------------------------------------------------------------

export interface CitationsCheckResult {
  ok: boolean
  status: number | null
}

export interface CitationsReaderResult {
  ok: boolean
  status: number | null
  text?: string
}

export type CitationsNetPort = (
  action: 'check' | 'reader',
  url: string
) => Promise<CitationsCheckResult | CitationsReaderResult>

/** The production port: the internal 'citations' channel (the M2 seam). */
export const citationsNetPort: CitationsNetPort = async (action, url) => {
  const reply = await sendInternal('citations', action, { url }, 20_000)
  if (!reply.ok) return { ok: false, status: null }
  const value = reply.value as CitationsCheckResult | CitationsReaderResult | undefined
  return value ?? { ok: false, status: null }
}

// ---------------------------------------------------------------------------
// The turn source mapping (the M60 seam over the M49 model)
// ---------------------------------------------------------------------------

/** Map the adapter's ResponseModel turns into the pure extraction input. */
export function threadTurnSources(adapter: SiteAdapter | undefined): readonly ThreadTurnSource[] {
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

// ---------------------------------------------------------------------------
// The panel card
// ---------------------------------------------------------------------------

const CARD_CSS = `
.card {
  position: fixed;
  top: 16px;
  right: 16px;
  z-index: 2147483645;
  width: min(520px, calc(100vw - 32px));
  max-height: min(76vh, 640px);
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
.btns { display: flex; flex-wrap: wrap; gap: 4px; justify-content: flex-end; }
.btns button, .row .actions button {
  appearance: none; border: 1px solid rgba(15, 23, 42, 0.12); background: #fff; color: var(--vx-accent, #1a73e8);
  font: inherit; font-size: 11.5px; font-weight: 600; padding: 4px 10px; border-radius: 999px; cursor: pointer;
}
.btns button:focus-visible, .row .actions button:focus-visible, .close:focus-visible {
  outline: 2px solid var(--vx-accent, #1a73e8); outline-offset: 1px;
}
.groups { display: flex; flex-direction: column; gap: 8px; overflow: auto; min-height: 0; }
.group-head { font-weight: 650; color: var(--vx-on-surface-muted, #5f6368); font-size: 11.5px; }
.row { display: flex; flex-direction: column; gap: 2px; padding: 6px 8px; border-radius: ${UI_RADII.row}; background: rgba(15, 23, 42, 0.03); }
.row .title { color: inherit; text-decoration: none; font-weight: 600; word-break: break-word; }
.row .hint { color: var(--vx-on-surface-muted, #80868b); font-size: 11px; }
.row .status { font-size: 11px; font-weight: 650; }
.row .status.bad { color: var(--vx-danger, #d93025); }
.row .actions { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 2px; }
.reader { margin: 4px 0 0; padding: 6px; border-radius: 8px; background: rgba(15, 23, 42, 0.05); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 10.5px; white-space: pre-wrap; word-break: break-word; max-height: 140px; overflow: auto; }
.empty { color: var(--vx-on-surface-muted, #80868b); }
`

export interface CitationsPanelDeps {
  adapter?: SiteAdapter
  notify: NotifyFn
  net?: CitationsNetPort
}

export interface CitationsPanelHandle {
  close: () => void
}

let openPanelHandle: CitationsPanelHandle | null = null

export function getOpenCitationsPanel(): CitationsPanelHandle | null {
  return openPanelHandle
}

export function closeCitationsPanel(): void {
  openPanelHandle?.close()
}

export function openCitationsPanel(deps: CitationsPanelDeps): CitationsPanelHandle {
  closeCitationsPanel()
  const net = deps.net ?? citationsNetPort

  const citations = collectCitations(threadTurnSources(deps.adapter))
  const groups = groupCitationsByDomain(citations)

  const host = document.createElement('vexel-citations')
  host.setAttribute('data-vexel-ui', 'true')
  const shadow = host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = CARD_CSS
  const card = document.createElement('div')
  card.className = 'card'
  card.setAttribute('role', 'dialog')
  card.setAttribute('aria-label', t`Sources`)

  const head = document.createElement('div')
  head.className = 'head'
  const title = document.createElement('span')
  title.textContent = t`Sources`
  const closeBtn = document.createElement('button')
  closeBtn.type = 'button'
  closeBtn.className = 'close'
  closeBtn.setAttribute('aria-label', t`Close sources panel`)
  closeBtn.textContent = '×'
  head.append(title, closeBtn)

  const btns = document.createElement('div')
  btns.className = 'btns'

  const groupsEl = document.createElement('div')
  groupsEl.className = 'groups'
  card.append(head, btns, groupsEl)
  shadow.append(style, card)
  document.body.append(host)

  let closed = false
  const onKeyDown = (ev: Event): void => {
    const kev = ev as KeyboardEvent
    if (kev.key !== 'Escape') return
    host.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  }
  document.addEventListener('keydown', onKeyDown, true)
  const close = (): void => {
    if (closed) return
    closed = true
    document.removeEventListener('keydown', onKeyDown, true)
    host.remove()
    openPanelHandle = null
  }
  const handle: CitationsPanelHandle = { close }
  openPanelHandle = handle
  closeBtn.addEventListener('click', close)

  if (citations.length === 0) {
    const empty = document.createElement('div')
    empty.className = 'empty'
    empty.textContent = t`No citations found in this thread yet.`
    groupsEl.append(empty)
  }

  const button = (label: string, onClick: () => void): HTMLButtonElement => {
    const b = document.createElement('button')
    b.type = 'button'
    b.textContent = label
    b.addEventListener('click', onClick)
    return b
  }

  const copyText = async (text: string, label: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text)
      deps.notify({ kind: 'success', title: label })
    } catch {
      deps.notify({ kind: 'warning', title: t`Clipboard unavailable — select and copy instead.` })
    }
  }

  // The export actions ("Export as Markdown/BibTeX") — pure, no network.
  btns.append(
    button(t`Copy Markdown`, () => {
      void copyText(citationsToMarkdown(citations), t`Sources copied as Markdown.`)
    }),
    button(t`Copy BibTeX`, () => {
      void copyText(citationsToBibtex(citations), t`Sources copied as BibTeX.`)
    })
  )

  for (const group of groups) {
    const groupHead = document.createElement('div')
    groupHead.className = 'group-head'
    groupHead.textContent = group.domain + ' (' + String(group.citations.length) + ')'
    groupsEl.append(groupHead)
    for (const citation of group.citations) {
      groupsEl.append(citationRow(net, citation, copyText))
    }
  }

  return handle
}

/**
 * The guarded net dispatch: the pure decision table is consulted BEFORE
 * the port — only the two explicit on-demand actions may reach the
 * network, so the guard is structural, not disciplinary.
 */
function guardedNet(
  net: CitationsNetPort,
  action: 'check' | 'reader',
  url: string
): Promise<CitationsCheckResult | CitationsReaderResult> {
  const plan = action === 'check' ? planCitationAction('dead-link') : planCitationAction('reader')
  if (!plan.network) return Promise.resolve({ ok: false, status: null })
  return net(action, url)
}

function citationRow(
  net: CitationsNetPort,
  citation: SourceCitation,
  copyText: (text: string, okLabel: string) => Promise<void>
): HTMLDivElement {
  const row = document.createElement('div')
  row.className = 'row'

  const link = document.createElement('a')
  link.className = 'title'
  link.href = citation.url
  link.target = '_blank'
  link.rel = 'noopener noreferrer'
  link.textContent = citation.title === '' ? citation.url : citation.title

  const hint = document.createElement('span')
  hint.className = 'hint'
  hint.textContent = qualityHint(citation)

  const status = document.createElement('span')
  status.className = 'status'

  const reader = document.createElement('pre')
  reader.className = 'reader'
  reader.hidden = true

  const actions = document.createElement('div')
  actions.className = 'actions'

  const setStatus = (text: string, bad: boolean): void => {
    status.textContent = text
    status.classList.toggle('bad', bad)
  }

  const button = (label: string, onClick: () => void): HTMLButtonElement => {
    const b = document.createElement('button')
    b.type = 'button'
    b.textContent = label
    b.addEventListener('click', onClick)
    return b
  }

  // Open + copy are local by construction (the plan's decision table).
  actions.append(
    button(t`Copy link`, () => {
      void copyText(citation.url, t`Link copied.`)
    })
  )

  // The ON-DEMAND actions: each performs a network request ONLY here, on
  // the click — and rides the guarded dispatch (the decision table is the
  // ONLY thing that lets a request through).
  actions.append(
    button(t`Check link`, () => {
      setStatus(t`Checking…`, false)
      void guardedNet(net, 'check', citation.url).then((res) => {
        if (!res.ok && res.status === null) {
          setStatus(t`Permission or network unavailable — no check performed.`, true)
          return
        }
        const line = res.status !== null ? 'HTTP ' + String(res.status) : t`Unreachable`
        setStatus(res.ok ? '✓ ' + line : '✗ ' + line, !res.ok)
      })
    }),
    button(t`Reader view`, () => {
      reader.hidden = false
      reader.textContent = t`Fetching…`
      void guardedNet(net, 'reader', citation.url).then((res) => {
        const r = res as CitationsReaderResult
        if (!r.ok || typeof r.text !== 'string') {
          reader.textContent = t`Permission or network unavailable — no fetch performed.`
          return
        }
        reader.textContent = r.text.slice(0, 2000)
      })
    })
  )

  row.append(link, hint, status, actions, reader)
  return row
}

// ---------------------------------------------------------------------------
// The feature init (the M6 registry entry listens for the rail's event)
// ---------------------------------------------------------------------------

/** The rail header dispatches this; the registered feature listens. */
export const CITATIONS_OPEN_EVENT = 'vexel-citations-open'

export function initCitations(ctx: FeatureContext): () => void {
  const onOpen = (): void => {
    // The kill switch is checked live (the M6 dispose contract): a
    // disabled feature answers the event with nothing.
    if (!getSettingsSnapshot().features.citations) return
    openCitationsPanel({ adapter: ctx.adapter, notify: ctx.ui.notify })
  }
  document.addEventListener(CITATIONS_OPEN_EVENT, onOpen)
  return () => {
    document.removeEventListener(CITATIONS_OPEN_EVENT, onOpen)
    closeCitationsPanel()
  }
}
