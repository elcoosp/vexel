import { adoptVexelTheme } from '@vexel/ui'
import type { VxIconButtonElement, VxTooltipElement } from '@vexel/ui'
import { AI_MODE_ANCHORS as A } from '../adapters/google-ai-mode/selectors.ts'
import { buildResponseModel } from '../adapters/response-model.ts'
import type { AdapterTurn } from '../adapters/types.ts'
import type { NotifyFn } from './notify'
import { t } from '@lingui/core/macro'
import '../i18n'
import { animate } from './waapi'
import { withTurnsRestored } from './pruned-turns'
import { getActiveTurnIndex, turnTextAt } from './turn-index'
import { getSharedObserverHub } from './observer-hub'
import { maxBacktickRun } from '@vexel/core'
import { getShortcutCenter } from './shortcut-center'
import type { ExportTurn } from './export/render'
import {
  buildThreadModel,
  collapseRail,
  nextCodeBlock,
  nextPrompt,
  prevCodeBlock,
  prevPrompt,
  searchThreadItems,
  threadItemById,
  type RailNode,
  type ThreadModel,
  type ThreadTurnInput,
} from './thread-model'

interface ThreadTurn {
  index: number
  element: HTMLElement
  role: 'user' | 'assistant'
  preview: string
}

function getUserTurnElements(): HTMLElement[] {
  const seen = new Set<HTMLElement>()
  const results: HTMLElement[] = []

  const turnBlocks = document.querySelectorAll<HTMLElement>(A.turnRootScan)

  for (let i = 0; i < turnBlocks.length; i++) {
    const block = turnBlocks[i]
    const userEl = block.querySelector<HTMLElement>(A.userPromptExtended) || null
    if (userEl && !seen.has(userEl)) {
      seen.add(userEl)
      results.push(userEl)
    }
  }

  const standalone = document.querySelectorAll<HTMLElement>(A.userPromptStandalone)
  for (let i = 0; i < standalone.length; i++) {
    const el = standalone[i]
    if (seen.has(el)) continue
    let isNested = false
    for (const existing of seen) {
      if (existing.contains(el) || el.contains(existing)) {
        isNested = true
        break
      }
    }
    if (!isNested) {
      seen.add(el)
      results.push(el)
    }
  }

  return results
}

function extractTurns(): ThreadTurn[] {
  const turns: ThreadTurn[] = []
  const turnBlocks = Array.from(document.querySelectorAll<HTMLElement>(A.turnRootFallback))

  if (turnBlocks.length > 0) {
    for (const block of turnBlocks) {
      const userEl = block.querySelector<HTMLElement>(A.userPromptPrimary) || null
      if (userEl) {
        const userText = (userEl.textContent || '').replace(/\s+/g, ' ').trim()
        if (userText) {
          turns.push({
            index: turns.length + 1,
            element: userEl,
            role: 'user',
            preview: userText.slice(0, 72),
          })
        }
      }

      const aiEl = block.querySelector<HTMLElement>(A.answerBody) || null
      if (aiEl) {
        const aiText = (aiEl.textContent || '').replace(/\s+/g, ' ').trim()
        if (aiText) {
          turns.push({
            index: turns.length + 1,
            element: aiEl,
            role: 'assistant',
            preview: aiText.slice(0, 72),
          })
        }
      }
    }
    return turns
  }

  const fallbackUserNodes = getUserTurnElements()
  for (const node of fallbackUserNodes) {
    const clean = (node.textContent || '').replace(/\s+/g, ' ').trim()
    if (clean) {
      turns.push({
        index: turns.length + 1,
        element: node,
        role: 'user',
        preview: clean.slice(0, 72),
      })
    }
  }
  return turns
}

const BT1 = String.fromCharCode(96)

function extractUserAttachments(turnBlock: HTMLElement): string[] {
  const names: string[] = []
  turnBlock.querySelectorAll<HTMLElement>(A.attachmentsList).forEach((item) => {
    const leaf = item.firstElementChild as HTMLElement | null
    const label = (leaf?.textContent || '').trim()
    if (label && label.length < 120 && !names.includes(label)) {
      names.push(label)
    }
  })
  return names
}

function elementToMarkdown(root: HTMLElement, role: 'user' | 'assistant'): string {
  if (role === 'user') {
    const turnContainer = root.closest<HTMLElement>(A.turnRoot)
    const attachments = turnContainer ? extractUserAttachments(turnContainer) : []
    const textEl = root.querySelector<HTMLElement>(A.userText) || root
    const body = (textEl.innerText || textEl.textContent || '').trim()
    if (attachments.length > 0) {
      return '> Attachments: ' + attachments.map((a) => BT1 + a + BT1).join(', ') + '\n\n' + body
    }
    return body
  }

  const mainCol = root.querySelector<HTMLElement>(A.mainCol) || root
  const clone = mainCol.cloneNode(true) as HTMLElement

  // Strip non-content UI using semantic/ARIA attributes only (zero generated class names)
  clone
    .querySelectorAll(
      [
        A.exportIgnore,
        A.exportFeedback,
        '[style*="display: none"]',
        '[style*="display:none"]',
        A.rhsCol,
        '[data-vexel-ui]',
        '[aria-live]',
        '[aria-hidden="true"]',
        '[hidden]',
        '[role="status"]',
        '[role="toolbar"]',
        '[aria-hidden="true"]',
        '[hidden]',
        '[role="status"]',
        '[role="toolbar"]',
        '[role="region"]',
        '[role="dialog"]',
        'button',
        'svg',
        'style',
        'script',
      ].join(', ')
    )
    .forEach((el) => el.remove())

  // 0. Repaired follow-up Shadow DOM cards from code-repair
  clone.querySelectorAll<HTMLElement>('[data-vexel-clean-markdown]').forEach((repairedHost) => {
    const md = (repairedHost.dataset.vexelCleanMarkdown || '').trim()
    repairedHost.replaceWith(document.createTextNode(md ? '\n\n' + md + '\n\n' : ''))
  })

  // 1. Code blocks: anchor strictly on standard <pre><code>
  clone.querySelectorAll('pre').forEach((pre) => {
    const codeEl = pre.querySelector('code')
    const codeText = ((codeEl ? codeEl.textContent : pre.textContent) || '').replace(/\n$/, '')
    const langMatch = (codeEl?.className || '').match(/language-([a-zA-Z0-9_-]+)/)
    let lang = langMatch ? langMatch.slice(1, 2).find(() => true) || '' : ''

    // Find the enclosing code-card wrapper (the ancestor containing this <pre> and its language/footer chrome)
    let card: HTMLElement = pre
    let curr: HTMLElement | null = pre.parentElement
    while (curr && curr !== clone) {
      if (curr.querySelectorAll('pre').length === 1 && curr.hasAttribute(A.codeCardContainerAttr)) {
        card = curr
        break
      }
      curr = curr.parentElement
    }

    if (!lang && card !== pre) {
      const prevSiblingText =
        (pre.parentElement?.previousElementSibling?.textContent || '')
          .trim()
          .split(/\s+/)
          .find(Boolean) || ''
      if (/^[a-zA-Z0-9_+-]{1,15}$/.test(prevSiblingText)) {
        lang = prevSiblingText.toLowerCase()
      }
    }

    // BUG-13 (M0): the fence must outgrow any backtick run inside the code —
    // the fixed 3/4-backtick choice corrupted exports of files that contain
    // longer runs. Same rule as core/pack's collision-safe fence.
    const fence = '`'.repeat(Math.max(3, maxBacktickRun(codeText) + 1))
    card.replaceWith(
      document.createTextNode('\n\n' + fence + lang + '\n' + codeText + '\n' + fence + '\n\n')
    )
  })

  // 2. Inline code tags
  clone.querySelectorAll('code').forEach((code) => {
    if (code.closest('pre')) return
    const txt = (code.textContent || '').trim()
    if (txt) code.replaceWith(document.createTextNode(BT1 + txt + BT1))
  })

  // 3. Bold & italic
  clone.querySelectorAll('strong, b').forEach((el) => {
    const txt = (el.textContent || '').trim()
    if (txt) el.replaceWith(document.createTextNode('**' + txt + '**'))
  })
  clone.querySelectorAll('em, i').forEach((el) => {
    const txt = (el.textContent || '').trim()
    if (txt) el.replaceWith(document.createTextNode('*' + txt + '*'))
  })

  // Strip Google AI disclaimer footer block
  clone.querySelectorAll('a[href*="://google.com"], a[href*="://google.com"]').forEach((a) => {
    a.parentElement?.remove()
  })

  // 4. Links
  clone.querySelectorAll('a[href]').forEach((a) => {
    const href = a.getAttribute('href') || ''
    const txt = (a.textContent || '').trim()
    if (txt && href && !href.startsWith('#')) {
      a.replaceWith(document.createTextNode('[' + txt + '](' + href + ')'))
    }
  })

  // 5. Horizontal rules
  clone.querySelectorAll('hr').forEach((hr) => {
    hr.replaceWith(document.createTextNode('\n\n---\n\n'))
  })

  // 6. Semantic & ARIA headings
  clone.querySelectorAll<HTMLElement>('[role="heading"]').forEach((h) => {
    const level = Number(h.getAttribute('aria-level') || '4')
    const hashes = '#'.repeat(Math.min(6, Math.max(2, level - 1)))
    const txt = (h.textContent || '').trim().replace(/^\*\*|\*\*$/g, '')
    if (txt) h.replaceWith(document.createTextNode('\n\n' + hashes + ' ' + txt + '\n\n'))
  })
  clone.querySelectorAll('h1, h2, h3, h4').forEach((h) => {
    const hashes = '#'.repeat(Number(h.tagName.slice(1)))
    const txt = (h.textContent || '').trim()
    if (txt) h.replaceWith(document.createTextNode('\n\n' + hashes + ' ' + txt + '\n\n'))
  })

  // 7. Follow-up suggestion links ([role="link"])
  clone.querySelectorAll<HTMLElement>('[role="link"]').forEach((chip) => {
    const txt = (chip.textContent || '').trim()
    if (txt) chip.replaceWith(document.createTextNode('\n- ' + txt))
  })

  // 8. Bottom-up list items
  Array.from(clone.querySelectorAll('li'))
    .reverse()
    .forEach((li) => {
      const txt = (li.textContent || '').trim()
      if (!txt) {
        li.remove()
        return
      }
      const isNested = Boolean(li.parentElement?.closest('li'))
      const prefix = isNested ? '  - ' : '- '
      li.replaceWith(document.createTextNode('\n' + prefix + txt))
    })

  // 9. Paragraph blocks
  clone.querySelectorAll(A.exportParagraph).forEach((p) => {
    if (p.querySelector('ul, ol, hr, [role="heading"]')) return
    const txt = (p.textContent || '').trim()
    if (txt) p.replaceWith(document.createTextNode('\n\n' + txt + '\n\n'))
  })

  return (clone.textContent || '')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function buildCleanThreadMarkdown(): string | null {
  // BUG-09 (M0.3): True DOM Pruning detaches old turns' children; extraction
  // must read the full thread, then let the pruner reclaim what it had.
  return withTurnsRestored(() => {
    const turns = extractTurns()
    if (turns.length === 0) return null
    const lines: string[] = [
      '# Google AI Mode Export (' + new Date().toLocaleDateString('en-US') + ')',
      '',
      '> ' + turns.length + ' blocks exported via Vexel',
      '',
    ]
    for (const turn of turns) {
      const mdBody = elementToMarkdown(turn.element, turn.role)
      if (mdBody)
        lines.push('---', '', turn.role === 'user' ? '## User' : '## Assistant', '', mdBody, '')
    }
    return lines.join('\n')
  })
}

export async function copyCleanThread(notify: NotifyFn): Promise<boolean> {
  const md = buildCleanThreadMarkdown()
  if (!md) {
    notify({ title: t`No conversation turns found`, kind: 'info' })
    return false
  }
  try {
    await navigator.clipboard.writeText(md)
    const kb = Math.round(md.length / 100) / 10
    notify({ title: t`Clean thread copied to clipboard (${kb} KB)`, kind: 'success' })
    return true
  } catch {
    notify({ title: t`Clipboard write blocked`, kind: 'error' })
    return false
  }
}

/**
 * M61 (milestones/M61.md) — the export data source: the full thread as
 * plain `ExportTurn` data for the pure render pipeline
 * (features/export/render.ts). BUG-09's restore/re-prune handshake wraps
 * the scan; detached turns (the M59 last resort) contribute their prompt
 * from the plain-text index and no blocks (the 100%-of-turns contract);
 * connected turns build the M49 ResponseModel so the export carries the
 * payload-first blocks with their provenance. The M18 outbound scan does
 * NOT run here — the export dialog runs it over the RENDERED document
 * (the user may exclude code/citations; scanning the post-options doc is
 * the honest pass).
 */
export function collectExportTurns(): ExportTurn[] {
  return withTurnsRestored(() => {
    const roots = Array.from(document.querySelectorAll<HTMLElement>(A.turnRoot))
    const turns: ExportTurn[] = []
    for (let ordinal = 0; ordinal < roots.length; ordinal++) {
      const root = roots[ordinal]!
      const detached = root.dataset.vexelPruned === '1'
      const attachments = extractUserAttachments(root)
      if (detached) {
        const text = turnTextAt(getActiveTurnIndex(), ordinal) ?? ''
        turns.push({
          ordinal,
          prompt: text ? text.slice(0, 140) : null,
          blocks: [],
          attachments,
          complete: true,
        })
        continue
      }
      const user = root.querySelector<HTMLElement>(A.userPromptExtended)
      const answer = root.querySelector<HTMLElement>(A.answerBody)
      const model = buildResponseModel({ root, user, answer, complete: true })
      const prompt = model.userText ?? null
      turns.push({ ordinal, prompt, blocks: [...model.blocks], attachments, complete: true })
    }
    return turns
  })
}

const TOC_CSS = [
  ':host { all: initial; color-scheme: light; }',
  '.rail { box-sizing: border-box; position: fixed; right: 16px; top: 50%; transform: translateY(-50%); z-index: 2147483640; display: none; flex-direction: column; align-items: stretch; width: 28px; max-height: min(62vh, 420px); padding: 6px 0; border-radius: 999px; background: rgba(255, 255, 255, 0.88); backdrop-filter: blur(16px); border: 1px solid rgba(0, 0, 0, 0.08); box-shadow: 0 4px 16px rgba(0, 0, 0, 0.06), 0 1px 2px rgba(0, 0, 0, 0.04); font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Inter", sans-serif; transition: width 0.2s cubic-bezier(0.2, 0, 0, 1), background-color 0.2s ease, box-shadow 0.2s ease, border-radius 0.2s cubic-bezier(0.2, 0, 0, 1); }',
  // M60: the rail expands over the prompt/heading/code labels (hover or
  // keyboard focus inside — the keyboard-only path must see the labels too).
  '.rail.expanded { width: 272px; border-radius: 16px; }',
  '.rail.overflowing:not(.expanded):hover { width: 32px; }',
  '.rail.visible { display: flex; }',
  '.rail:not(.expanded):hover { background: rgba(255, 255, 255, 0.98); box-shadow: 0 8px 24px rgba(0, 0, 0, 0.1), 0 1px 3px rgba(0, 0, 0, 0.05); }',
  '.rail-search { box-sizing: border-box; display: none; margin: 0 8px 4px; height: 24px; padding: 0 8px; border: 1px solid rgba(0, 0, 0, 0.12); border-radius: 999px; background: rgba(255, 255, 255, 0.9); font: 12px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Inter", sans-serif; color: #202124; outline: none; }',
  '.rail-search:focus-visible { border-color: #1a73e8; box-shadow: 0 0 0 2px rgba(26, 115, 232, 0.25); }',
  '.rail.expanded .rail-search { display: block; }',
  '.rail-scroll { box-sizing: border-box; position: relative; width: 100%; max-height: calc(min(62vh, 420px) - 12px); overflow-y: auto; overflow-x: visible; overscroll-behavior: contain; scrollbar-width: none; }',
  '.rail-scroll::-webkit-scrollbar { display: none; }',
  '.rail-scroll.overflowing { mask-image: linear-gradient(to bottom, transparent 0%, #000 10px, #000 calc(100% - 10px), transparent 100%); -webkit-mask-image: linear-gradient(to bottom, transparent 0%, #000 10px, #000 calc(100% - 10px), transparent 100%); }',
  '.rail-inner { position: relative; width: 100%; margin: 0 auto; display: flex; flex-direction: column; align-items: center; gap: 2px; }',
  '.rail.expanded .rail-inner { align-items: stretch; padding: 0 6px; }',
  '.active-pill { position: absolute; left: 0; top: 0; width: 18px; height: 18px; border-radius: 999px; background: #e8f0fe; pointer-events: none; will-change: transform; }',
  '.rail.expanded .active-pill { display: none; }',
  '.custom-thumb { position: absolute; right: 3px; top: 8px; width: 3px; height: 24px; border-radius: 999px; background: rgba(60, 64, 67, 0.28); opacity: 0; pointer-events: none; transition: opacity 0.18s ease, background-color 0.18s ease; }',
  '.rail.overflowing:not(.expanded):hover .custom-thumb { opacity: 1; }',
  // M30: each tick is a real vx-icon-button (focusable, named) wrapped in a
  // vx-tooltip; the surface styles the primitives through their parts.
  '.tick-wrap { position: relative; z-index: 1; width: 18px; height: 18px; flex-shrink: 0; display: flex; align-items: center; justify-content: center; }',
  // M60: expanded rows — the label surfaces next to the tick; a turn with
  // outline children carries the collapse affordance (M60 "collapsible").
  '.rail-row { display: flex; align-items: center; gap: 2px; min-height: 18px; flex-shrink: 0; }',
  '.rail-row .tick-wrap { width: auto; }',
  '.rail-child-row .tick-wrap { padding-left: 14px; }',
  '.rail-label { flex: 1; min-width: 0; font-size: 11px; line-height: 18px; color: #3c4043; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; cursor: pointer; user-select: none; }',
  '.rail-label.is-code { font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace; font-size: 10px; color: #188038; }',
  '.rail-row.current .rail-label { color: #1a73e8; font-weight: 600; }',
  '.group-toggle { display: none; width: 16px; height: 16px; flex-shrink: 0; align-items: center; justify-content: center; border: none; background: transparent; padding: 0; cursor: pointer; color: #5f6368; font-size: 10px; line-height: 1; }',
  '.rail.expanded .group-toggle { display: flex; }',
  '.group-toggle:hover { color: #1a73e8; }',
  '.rail-empty { display: none; padding: 4px 10px; font-size: 11px; color: #5f6368; }',
  '.rail.expanded .rail-empty:not(:empty) { display: block; }',
  // M31: the skip link is visually hidden until focused (keyboard bypass).
  '.vx-skip-link { position: absolute; left: 50%; top: 0; transform: translate(-50%, -200%); width: 120px; margin: 0; border: none; background: #1a73e8; color: #ffffff; font-size: 10px; font-weight: 600; padding: 3px 6px; border-radius: 999px; cursor: pointer; opacity: 0; pointer-events: none; z-index: 2; }',
  '.vx-skip-link:focus-visible { opacity: 1; pointer-events: auto; transform: translate(-50%, 0); outline: none; box-shadow: 0 0 0 2px rgba(26, 115, 232, 0.4); }',
  'vx-icon-button.rail-tick::part(button) { width: 18px; height: 18px; }',
  'vx-icon-button.rail-tick:hover::part(button) { background: transparent; }',
  '.tick { width: 5px; height: 5px; border-radius: 50%; background: #c4c7c5; transition: background-color 0.18s ease, transform 0.18s ease; display: inline-block; }',
  'vx-icon-button.rail-tick:hover .tick { background: #5f6368; transform: scale(1.25); }',
  '.tick-wrap.current .tick { background: #1a73e8; transform: scale(1.2); }',
  '@media (max-width: 900px) {',
  '  .rail { right: 4px; width: 24px; }',
  '  .rail.expanded { width: min(272px, 72vw); }',
  '  .rail.overflowing:not(.expanded):hover { width: 26px; }',
  '}',
].join('\n')

export interface LastExchangeSnapshot {
  prompt: string
  answerMarkdown: string
  turnCount: number
}

export function extractLastExchangeMarkdown(): LastExchangeSnapshot | null {
  // BUG-09 (M0.3): same restore/re-prune handshake as the export path so the
  // preview cache never snapshots a pruned (empty) last exchange.
  return withTurnsRestored(() => {
    const turns = extractTurns()
    if (turns.length === 0) return null
    const lastAssistantIdx = turns.map((t) => t.role).lastIndexOf('assistant')
    if (lastAssistantIdx === -1) return null
    const answerMarkdown = elementToMarkdown(turns[lastAssistantIdx].element, 'assistant')
      .trim()
      .slice(0, 14000)
    if (!answerMarkdown) return null
    let prompt = ''
    for (let i = lastAssistantIdx - 1; i >= 0; i -= 1) {
      if (turns[i].role === 'user') {
        prompt = elementToMarkdown(turns[i].element, 'user').trim().slice(0, 1200)
        break
      }
    }
    return {
      prompt,
      answerMarkdown,
      turnCount: turns.length,
    }
  })
}

/**
 * Collect the per-turn inputs for the thread model (M60). The scan rides
 * the adapter's turn anchor (`A.turnRoot` — the same basis the M59 turn
 * index and dom-booster use, so ordinals align across all three readers):
 * detached turns (the ≥ 300-turn last resort) take their label from the
 * plain-text index and carry no outline children; connected turns build
 * the M49 ResponseModel per turn — blocks WITH their per-block anchors
 * (the M60 `anchors` out-param) so activation scrolls to the exact
 * heading/code node. "Handles pruned/virtualized turns" without restoring
 * anything.
 */
function collectTurnInputs(): {
  inputs: ThreadTurnInput[]
  rootByOrdinal: Map<number, HTMLElement>
} {
  const roots = Array.from(document.querySelectorAll<HTMLElement>(A.turnRoot))
  const inputs: ThreadTurnInput[] = []
  const rootByOrdinal = new Map<number, HTMLElement>()
  for (let ordinal = 0; ordinal < roots.length; ordinal++) {
    const root = roots[ordinal]!
    rootByOrdinal.set(ordinal, root)
    const detached = root.dataset.vexelPruned === '1'
    if (detached) {
      const indexed = turnTextAt(getActiveTurnIndex(), ordinal) ?? ''
      inputs.push({ ordinal, label: indexed, blocks: [], detached: true })
      continue
    }
    const user = root.querySelector<HTMLElement>(A.userPromptExtended)
    const answer = root.querySelector<HTMLElement>(A.answerBody)
    const blocks: (HTMLElement | null)[] = []
    // Completion state is irrelevant for the outline (the M9 adapter owns
    // turn-state decisions; the rail never reads the flag).
    const turn: AdapterTurn = { root, user, answer, complete: true }
    const model = buildResponseModel(turn, blocks)
    const promptText = model.userText ?? indexedFallback(root, ordinal)
    inputs.push({
      ordinal,
      label: promptText,
      blocks: model.blocks,
      blockAnchors: blocks,
      anchor: user,
      detached: false,
    })
  }
  return { inputs, rootByOrdinal }
}

/** A connected turn without a resolvable prompt still surfaces (answer head). */
function indexedFallback(root: HTMLElement, ordinal: number): string {
  const live = (root.textContent ?? '').replace(/\s+/g, ' ').trim()
  if (live) return live.slice(0, 72)
  return turnTextAt(getActiveTurnIndex(), ordinal) ?? ''
}

export function initThreadTools(): (() => void) | undefined {
  if (document.getElementById('vexel-toc-host')) return
  const host = document.createElement('div')
  host.id = 'vexel-toc-host'
  const shadow = host.attachShadow({ mode: 'open' })
  adoptVexelTheme(shadow)
  const styleEl = document.createElement('style')
  styleEl.textContent = TOC_CSS

  const rail = document.createElement('div')
  rail.className = 'rail'
  // M31: a skip link lets keyboard users bypass the whole tick rail and
  // return to the composer (visually hidden until focused).
  const skipLink = document.createElement('button')
  skipLink.type = 'button'
  skipLink.className = 'vx-skip-link'
  skipLink.textContent = t`Skip turn navigation`
  skipLink.addEventListener('click', () => {
    const composer = document.querySelector<HTMLElement>('textarea, [contenteditable="true"]')
    composer?.focus()
  })
  // M60: "search within rail" — a bounded filter over the model's labels
  // and inferred filenames (empty query = no filter, not "no results").
  const search = document.createElement('input')
  search.type = 'text'
  search.className = 'rail-search'
  search.setAttribute('aria-label', t`Filter rail items`)
  search.setAttribute('placeholder', t`Filter rail items`)
  const railScroll = document.createElement('div')
  railScroll.className = 'rail-scroll'
  const railInner = document.createElement('div')
  railInner.className = 'rail-inner'
  // M60: accessible tree semantics — a real tree of treeitems with
  // aria-level (1 = prompt, 2 = heading/code) and aria-expanded prompts.
  railInner.setAttribute('role', 'tree')
  railInner.setAttribute('aria-label', t`Thread navigation`)
  const emptyNote = document.createElement('div')
  emptyNote.className = 'rail-empty'
  const activePill = document.createElement('div')
  activePill.className = 'active-pill'
  const customThumb = document.createElement('div')
  customThumb.className = 'custom-thumb'
  railScroll.appendChild(railInner)
  rail.append(skipLink, search, railScroll, emptyNote, customThumb)

  shadow.append(styleEl, rail)
  document.body.appendChild(host)

  // ---------------------------------------------------------------------
  // State. `model` is the M60 thread model (stable ids per turn/block);
  // `collapsed` keys on stable group ids so collapse state survives
  // refreshes; `currentId` replaces the old render-index tracking (the
  // M59 ticks reset on every rebuild — the stable ids fix that class).
  // ---------------------------------------------------------------------
  let model: ThreadModel = buildThreadModel([])
  let collapsed = new Set<string>()
  let currentId: string | undefined
  let renderedIds: string[] = []
  let searchQuery = ''
  interface RailEntry {
    id: string
    wrap: HTMLDivElement
    target: HTMLElement | null
    depth: number
  }
  let entries: RailEntry[] = []

  const expand = (on: boolean): void => {
    rail.classList.toggle('expanded', on)
  }
  rail.addEventListener('pointerenter', () => expand(true))
  rail.addEventListener('pointerleave', () => {
    if (!shadow.activeElement) expand(false)
  })
  rail.addEventListener('focusin', () => expand(true))
  rail.addEventListener('focusout', () => expand(false))

  const syncThumb = () => {
    const sh = railScroll.scrollHeight
    const ch = railScroll.clientHeight
    if (sh <= ch) return
    const trackH = ch - 4
    const thumbH = Math.max(20, Math.round((ch / sh) * trackH))
    const maxScroll = sh - ch
    const maxTop = trackH - thumbH
    const top = 8 + (maxScroll > 0 ? Math.round((railScroll.scrollTop / maxScroll) * maxTop) : 0)
    customThumb.style.height = thumbH + 'px'
    customThumb.style.top = top + 'px'
  }
  railScroll.addEventListener(
    'scroll',
    () => {
      syncThumb()
    },
    { passive: true }
  )

  /** The element a rail item scrolls to (null for detached turns). */
  const targetFor = (
    node: RailNode,
    rootByOrdinal: Map<number, HTMLElement>
  ): HTMLElement | null => {
    if (node.item.anchor) return node.item.anchor
    return rootByOrdinal.get(node.item.turnOrdinal) ?? null
  }

  const restoreTurn = (target: HTMLElement): void => {
    // The M59 virtualization restore handshake: clear the detach stamps and
    // let the IntersectionObserver re-attach children on approach.
    const turnRoot = (target.closest(A.turnRootClass) || target) as HTMLElement
    turnRoot.classList.remove('vexel-virtualized')
    turnRoot.style.contentVisibility = ''
    turnRoot.style.containIntrinsicSize = ''
    turnRoot.style.contain = ''
    turnRoot.inert = false
    turnRoot.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  const createTickNode = (node: RailNode, rootByOrdinal: Map<number, HTMLElement>): RailEntry => {
    const isPrompt = node.depth === 1
    const wrap = document.createElement('div')
    wrap.className = 'rail-row' + (isPrompt ? '' : ' rail-child-row')
    const tickWrap = document.createElement('div')
    tickWrap.className = 'tick-wrap'
    const preview = node.item.filename ?? node.item.label
    const tooltip = document.createElement('vx-tooltip') as HTMLElement & VxTooltipElement
    tooltip.setAttribute(
      'label',
      (isPrompt ? '#' + String(node.item.turnOrdinal + 1) + ' · ' : '') + preview
    )
    tooltip.setAttribute('show-delay', '80')
    tooltip.setAttribute('placement', 'left')
    const btn = document.createElement('vx-icon-button') as HTMLElement & VxIconButtonElement
    btn.className = 'rail-tick'
    btn.setAttribute('size', 'sm')
    btn.setAttribute('label', preview)
    // M60: accessible tree semantics — flattened tree with aria-level;
    // prompts expose their expand/collapse state.
    btn.setAttribute('role', 'treeitem')
    btn.setAttribute('aria-level', String(node.depth))
    if (isPrompt) {
      btn.setAttribute('aria-expanded', String(!collapsed.has(node.id)))
      btn.dataset.kind = 'prompt'
    } else {
      btn.dataset.kind = node.item.kind
    }
    const dot = document.createElement('span')
    dot.className = 'tick'
    dot.setAttribute('aria-hidden', 'true')
    btn.appendChild(dot)
    tooltip.appendChild(btn)
    tickWrap.appendChild(tooltip)
    wrap.appendChild(tickWrap)
    // The expanded rail surfaces the item text; clicking it activates too.
    const label = document.createElement('span')
    label.className = 'rail-label' + (node.item.kind === 'code' ? ' is-code' : '')
    label.textContent = preview
    label.addEventListener('click', () => activate(node.id))
    wrap.appendChild(label)
    // Collapsible turns (scope: "collapsible"): the chevron toggles the
    // group; the keyboard path uses ArrowLeft/ArrowRight on the tree.
    if (isPrompt && (model.groups[node.item.turnOrdinal]?.children.length ?? 0) > 0) {
      const toggle = document.createElement('button')
      toggle.type = 'button'
      toggle.className = 'group-toggle'
      toggle.setAttribute(
        'aria-label',
        collapsed.has(node.id) ? t`Expand this turn` : t`Collapse this turn`
      )
      toggle.setAttribute('aria-hidden', 'false')
      toggle.textContent = collapsed.has(node.id) ? '▸' : '▾'
      toggle.addEventListener('click', () => toggleCollapse(node.id))
      wrap.appendChild(toggle)
    }
    const target = targetFor(node, rootByOrdinal)
    if (target) {
      btn.addEventListener('click', () => activate(node.id))
    }
    entries.push({ id: node.id, wrap, target, depth: node.depth })
    railInner.appendChild(wrap)
    return { id: node.id, wrap, target, depth: node.depth }
  }

  const toggleCollapse = (id: string): void => {
    if (collapsed.has(id)) collapsed.delete(id)
    else collapsed.add(id)
    rebuildRail(true)
  }

  const activate = (id: string | undefined): void => {
    if (!id) return
    currentId = id
    const entry = entries.find((e) => e.id === id)
    if (entry?.target) restoreTurn(entry.target)
    else {
      // Detached turn: the item has no anchor; target its root (the M59
      // restore handshake + IntersectionObserver re-attach the children).
      const item = threadItemById(model, id)
      if (item) {
        const roots = Array.from(document.querySelectorAll<HTMLElement>(A.turnRoot))
        const root = roots[item.turnOrdinal]
        if (root) restoreTurn(root)
      }
    }
    syncCurrentMark(false)
  }

  const moveActivePill = (idx: number, instant = false) => {
    if (idx < 0 || idx >= entries.length) return
    const targetY = entries[idx].wrap.offsetTop
    if (instant) {
      activePill.style.transform = 'translateY(' + targetY + 'px)'
    } else {
      animate(activePill, { y: targetY }, { preset: 'slide' })
    }
    if (railScroll.scrollHeight > railScroll.clientHeight) {
      const desiredTop = Math.max(0, targetY - railScroll.clientHeight / 2 + 9)
      railScroll.scrollTo({ top: desiredTop, behavior: instant ? 'auto' : 'smooth' })
    }
  }

  const syncCurrentMark = (instant = false) => {
    const promptEntries = entries.filter((e) => e.depth === 1)
    if (promptEntries.length === 0) return
    const mid = window.innerHeight * 0.42
    let lo = 0
    let hi = promptEntries.length - 1
    while (lo < hi) {
      const m = (lo + hi) >> 1
      const top = promptEntries[m].target?.getBoundingClientRect().top ?? Number.POSITIVE_INFINITY
      if (top < mid) lo = m + 1
      else hi = m
    }
    let bestIdx = lo
    if (lo > 0) {
      const dPrev = Math.abs((promptEntries[lo - 1].target?.getBoundingClientRect().top ?? 0) - mid)
      const dCurr = Math.abs((promptEntries[lo].target?.getBoundingClientRect().top ?? 0) - mid)
      if (dPrev < dCurr) bestIdx = lo - 1
    }
    // An explicit activation (keyboard walk, tick click) pins the mark to
    // its item; otherwise the mark follows the reading position.
    const pinned =
      currentId !== undefined && promptEntries.some((e) => e.id === currentId)
        ? currentId
        : undefined
    const bestId = pinned ?? promptEntries[bestIdx].id
    for (const entry of entries) {
      entry.wrap.classList.toggle('current', entry.id === bestId)
    }
    const flat = entries.findIndex((e) => e.id === bestId)
    if (flat >= 0) moveActivePill(flat, instant)
  }

  /**
   * Rebuild the whole rail from the model (collapse + search applied).
   * One DocumentFragment-style pass: entries are cleared, nodes created
   * through `createTickNode` (which appends), then the overflow state syncs.
   */
  const rebuildRail = (instant = false): void => {
    const { inputs, rootByOrdinal } = collectTurnInputs()
    model = buildThreadModel(inputs)
    const query = searchQuery.trim()
    let nodes: readonly RailNode[]
    if (query) {
      const hits = searchThreadItems(model, query, 40)
      nodes = hits.map((item) => ({
        item,
        depth: item.kind === 'prompt' ? 1 : 2,
        id: item.id,
      }))
    } else {
      nodes = collapseRail(model, collapsed)
    }
    entries = []
    currentId = undefined
    railInner.replaceChildren(activePill)
    renderedIds = nodes.map((n) => n.id)
    // The "no rail matches" note only speaks inside the expanded rail with
    // an active filter that hit nothing (`:empty` hides it otherwise).
    emptyNote.textContent = query && nodes.length === 0 ? t`No rail matches` : ''
    if (nodes.length < 1) {
      rail.classList.remove('visible')
      return
    }
    rail.classList.add('visible')
    for (const node of nodes) createTickNode(node, rootByOrdinal)
    window.requestAnimationFrame(() => {
      if (!rail.classList.contains('visible')) return
      const isOverflow = railScroll.scrollHeight > railScroll.clientHeight
      rail.classList.toggle('overflowing', isOverflow)
      railScroll.classList.toggle('overflowing', isOverflow)
      syncThumb()
      syncCurrentMark(instant)
    })
  }

  /**
   * M60 acceptance: "Rail reflects the live thread within one frame of
   * mutations." The refresh rides the observer hub's dirty-root deliveries
   * (user-visible lane — one rAF-coalesced pass). The streaming fast path
   * appends when the rendered id list only GREW at the tail (new turns /
   * new outline blocks at the end) — the common streaming case — and a
   * full rebuild happens for any other change. There are NO timers: every
   * refresh is observer- or user-event-driven.
   */
  const refreshRail = (): void => {
    if (searchQuery.trim()) {
      rebuildRail(false)
      return
    }
    const { inputs, rootByOrdinal } = collectTurnInputs()
    model = buildThreadModel(inputs)
    const nodes = collapseRail(model, collapsed)
    const nextIds = nodes.map((n) => n.id)
    const canAppend =
      nextIds.length > renderedIds.length &&
      renderedIds.length > 0 &&
      renderedIds.every((prev, i) => nextIds[i] === prev)
    if (canAppend) {
      for (let i = renderedIds.length; i < nextIds.length; i++) {
        createTickNode(nodes[i]!, rootByOrdinal)
      }
      renderedIds = nextIds
      window.requestAnimationFrame(() => {
        if (!rail.classList.contains('visible')) return
        const isOverflow = railScroll.scrollHeight > railScroll.clientHeight
        rail.classList.toggle('overflowing', isOverflow)
        railScroll.classList.toggle('overflowing', isOverflow)
        syncThumb()
        syncCurrentMark(false)
      })
      return
    }
    if (nextIds.length === renderedIds.length && nextIds.every((id, i) => id === renderedIds[i])) {
      return
    }
    rebuildRail(false)
  }

  search.addEventListener('input', () => {
    searchQuery = search.value
    rebuildRail(false)
  })
  // M60: standard tree keyboard pattern inside the rail — ArrowLeft/Right
  // collapse/expand the focused prompt; ArrowUp/Down walk the items.
  railInner.addEventListener('keydown', (ev) => {
    const target = ev.target as HTMLElement | null
    if (!target || target.getAttribute('role') !== 'treeitem') return
    if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
      const entry = entries.find((e) => e.wrap.contains(target))
      if (!entry || entry.depth !== 1) return
      ev.preventDefault()
      if (
        (ev.key === 'ArrowLeft' && !collapsed.has(entry.id)) ||
        (ev.key === 'ArrowRight' && collapsed.has(entry.id))
      ) {
        toggleCollapse(entry.id)
        return
      }
    }
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault()
      const idx = entries.findIndex((e) => e.wrap.contains(target))
      const next = entries[idx + (ev.key === 'ArrowDown' ? 1 : -1)]
      next?.wrap.querySelector<HTMLElement>('[role="treeitem"]')?.focus()
    }
  })

  // M60 scope: "Keyboard navigation (next/prev prompt, next/prev code
  // block)" — the remappable thread.* bindings (M37 keymap registry).
  const offShortcuts = [
    getShortcutCenter().register('thread.nextPrompt', () => activate(nextPrompt(model, currentId))),
    getShortcutCenter().register('thread.prevPrompt', () => activate(prevPrompt(model, currentId))),
    getShortcutCenter().register('thread.nextCodeBlock', () =>
      activate(nextCodeBlock(model, currentId))
    ),
    getShortcutCenter().register('thread.prevCodeBlock', () =>
      activate(prevCodeBlock(model, currentId))
    ),
  ]

  let scrollTicking = false
  const handleTocScroll = () => {
    if (scrollTicking) return
    scrollTicking = true
    window.requestAnimationFrame(() => {
      // Scrolling releases any pinned activation mark (position takes over).
      currentId = undefined
      syncCurrentMark(false)
      scrollTicking = false
    })
  }
  window.addEventListener('scroll', handleTocScroll, { passive: true })
  let railResizeRaf = 0
  const handleTocResize = () => {
    if (!rail.classList.contains('visible') || railResizeRaf) return
    railResizeRaf = window.requestAnimationFrame(() => {
      railResizeRaf = 0
      const isOverflow = railScroll.scrollHeight > railScroll.clientHeight
      rail.classList.toggle('overflowing', isOverflow)
      railScroll.classList.toggle('overflowing', isOverflow)
      syncThumb()
    })
  }
  window.addEventListener('resize', handleTocResize, { passive: true })
  // M10: the rail refresh rides the observer hub's dirty-root deliveries
  // (user-visible lane) — observer-driven, zero timers. M60 removes the
  // M0-era fixed-delay refresh bursts (Array(150, 550, 1400, 2700) and the
  // scheduleToc timers): the acceptance criterion "No fixed-delay refresh
  // timers" leaves the hub as the only refresh scheduler, and the
  // user-driven events below are accelerators (hub.hint() / direct
  // refresh), never polling.
  const hub = getSharedObserverHub()
  const unsubHub = hub?.subscribe({ priority: 'user-visible', label: 'thread-tools' }, () => {
    refreshRail()
  })
  // User-interaction accelerators: pull the next hub delivery into the
  // current frame batch (the M10 hint contract) — no delay arrays.
  const handleTocKeydown = (ev: KeyboardEvent): void => {
    if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) hub?.hint()
  }
  document.addEventListener('keydown', handleTocKeydown, true)
  const handleTocClick = (ev: MouseEvent): void => {
    const target = ev.target as HTMLElement | null
    if (
      // M7 locale-neutral: the send control is found structurally (plate
      // or composer form) — never via localized aria-label text.
      target?.closest(`${A.composerPlate} button, ${A.searchForm} button`)
    ) {
      hub?.hint()
    }
  }
  document.addEventListener('click', handleTocClick, true)
  const handleTocCvStateChange = (ev: Event): void => {
    const target = ev.target as HTMLElement | null
    if (target && target.getAttribute('data-scope-id') === 'turn') refreshRail()
  }
  document.addEventListener('contentvisibilityautostatechange', handleTocCvStateChange, true)
  const navTarget = (window as unknown as { navigation?: EventTarget }).navigation
  const handleTocNavigateSuccess = (): void => refreshRail()
  navTarget?.addEventListener('navigatesuccess', handleTocNavigateSuccess)
  const handleTocPopstate = (): void => refreshRail()
  window.addEventListener('popstate', handleTocPopstate)
  const handleTocLoad = (): void => refreshRail()
  window.addEventListener('load', handleTocLoad, { once: true })
  refreshRail()
  // M2 dispose() contract: drop every global wiring and registration.
  return () => {
    window.removeEventListener('scroll', handleTocScroll)
    window.removeEventListener('resize', handleTocResize)
    document.removeEventListener('keydown', handleTocKeydown, true)
    document.removeEventListener('click', handleTocClick, true)
    document.removeEventListener('contentvisibilityautostatechange', handleTocCvStateChange, true)
    navTarget?.removeEventListener('navigatesuccess', handleTocNavigateSuccess)
    window.removeEventListener('popstate', handleTocPopstate)
    window.removeEventListener('load', handleTocLoad)
    for (const off of offShortcuts) off()
    unsubHub?.()
    rail.remove()
    // M6 (leak harness): the shadow host itself must leave the document —
    // removing only the inner rail left an empty `#vexel-toc-host` behind.
    host.remove()
  }
}
