import { adoptVexelTheme } from '@vexel/ui'
import type { VxIconButtonElement, VxTooltipElement } from '@vexel/ui'
import { AI_MODE_ANCHORS as A } from '../adapters/google-ai-mode/selectors.ts'
import type { NotifyFn } from './notify'
import { t } from '@lingui/core/macro'
import '../i18n'
import { animate } from './waapi'
import { withTurnsRestored } from './pruned-turns'
import { getActiveTurnIndex, turnTextAt } from './turn-index'
import { getSharedObserverHub } from './observer-hub'
import { maxBacktickRun } from '@vexel/core'
import { getSettingsSnapshot } from '../settings/store'
import { decideOutboundScan, findingsSummary } from './secrets-scan'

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

/**
 * M59 (milestones/M59.md): "Export/TOC include 100% of turns" — the TOC
 * scans the live DOM on the observer schedule, so a turn whose children
 * are detached (the ≥ 300-turn last resort) would drop its tick entirely.
 * For those turns the preview reads the plain-text index
 * (features/turn-index.ts) instead of restoring the DOM; connected turns
 * keep the live-text read.
 */
function turnPreviewText(el: HTMLElement): string {
  const live = (el.textContent || '').replace(/\s+/g, ' ').trim()
  if (live) return live.slice(0, 72)
  const turnRoot = el.closest<HTMLElement>(A.turnRoot)
  if (!turnRoot || turnRoot.dataset.vexelPruned !== '1') return ''
  const turnRoots = Array.from(document.querySelectorAll<HTMLElement>(A.turnRoot))
  const ordinal = turnRoots.indexOf(turnRoot)
  if (ordinal === -1) return ''
  const text = turnTextAt(getActiveTurnIndex(), ordinal)
  return text ? text.slice(0, 72) : ''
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

export function exportConversationMarkdown(notify: NotifyFn): void {
  const md = buildCleanThreadMarkdown()
  if (!md) {
    notify({ title: t`No conversation turns found`, kind: 'info' })
    return
  }
  // M18 (milestones/M18.md): "Scan also paste-to-file and thread export."
  // The export leaves the device as a file, so it runs the same outbound
  // scan with the `secrets.scanMode` setting: warn proceeds with a note,
  // redact exports the redacted document, block refuses the download.
  const decision = decideOutboundScan(md, getSettingsSnapshot().secrets.scanMode)
  if (!decision.proceed) {
    notify({
      title: t`Export blocked — possible secrets: ${findingsSummary(decision.findings)}`,
      kind: 'error',
    })
    return
  }
  const exported = decision.content
  const timestamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')
  const lines = exported.split('\n')
  const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = 'google-ai-mode-' + timestamp + '.md'
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
  const kb = Math.round(exported.length / 100) / 10
  if (decision.findings.length > 0) {
    notify({ title: t`Export redacted: ${findingsSummary(decision.findings)}`, kind: 'info' })
    return
  }
  notify({ title: t`Conversation exported (${kb} KB)`, kind: 'success' })
}

const TOC_CSS = [
  ':host { all: initial; color-scheme: light; }',
  '.rail { box-sizing: border-box; position: fixed; right: 16px; top: 50%; transform: translateY(-50%); z-index: 2147483640; display: none; flex-direction: column; align-items: center; width: 28px; max-height: min(62vh, 420px); padding: 6px 0; border-radius: 999px; background: rgba(255, 255, 255, 0.88); backdrop-filter: blur(16px); border: 1px solid rgba(0, 0, 0, 0.08); box-shadow: 0 4px 16px rgba(0, 0, 0, 0.06), 0 1px 2px rgba(0, 0, 0, 0.04); font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Inter", sans-serif; transition: width 0.2s cubic-bezier(0.2, 0, 0, 1), background-color 0.2s ease, box-shadow 0.2s ease; }',
  '.rail.overflowing:hover { width: 32px; }',
  '.rail.visible { display: flex; }',
  '.rail:hover { background: rgba(255, 255, 255, 0.98); box-shadow: 0 8px 24px rgba(0, 0, 0, 0.1), 0 1px 3px rgba(0, 0, 0, 0.05); }',
  '.rail-scroll { box-sizing: border-box; position: relative; width: 100%; max-height: calc(min(62vh, 420px) - 12px); overflow-y: auto; overflow-x: visible; overscroll-behavior: contain; scrollbar-width: none; }',
  '.rail-scroll::-webkit-scrollbar { display: none; }',
  '.rail-scroll.overflowing { mask-image: linear-gradient(to bottom, transparent 0%, #000 10px, #000 calc(100% - 10px), transparent 100%); -webkit-mask-image: linear-gradient(to bottom, transparent 0%, #000 10px, #000 calc(100% - 10px), transparent 100%); }',
  '.rail-inner { position: relative; width: 18px; margin: 0 auto; display: flex; flex-direction: column; align-items: center; gap: 2px; }',
  '.active-pill { position: absolute; left: 0; top: 0; width: 18px; height: 18px; border-radius: 999px; background: #e8f0fe; pointer-events: none; will-change: transform; }',
  '.custom-thumb { position: absolute; right: 3px; top: 8px; width: 3px; height: 24px; border-radius: 999px; background: rgba(60, 64, 67, 0.28); opacity: 0; pointer-events: none; transition: opacity 0.18s ease, background-color 0.18s ease; }',
  '.rail.overflowing:hover .custom-thumb { opacity: 1; }',
  // M30: each tick is a real vx-icon-button (focusable, named) wrapped in a
  // vx-tooltip; the surface styles the primitives through their parts.
  '.tick-wrap { position: relative; z-index: 1; width: 18px; height: 18px; flex-shrink: 0; display: flex; align-items: center; justify-content: center; }',
  // M31: the skip link is visually hidden until focused (keyboard bypass).
  '.vx-skip-link { position: absolute; left: 50%; top: 0; transform: translate(-50%, -200%); width: 120px; margin: 0; border: none; background: #1a73e8; color: #ffffff; font-size: 10px; font-weight: 600; padding: 3px 6px; border-radius: 999px; cursor: pointer; opacity: 0; pointer-events: none; }',
  '.vx-skip-link:focus-visible { opacity: 1; pointer-events: auto; transform: translate(-50%, 0); outline: none; box-shadow: 0 0 0 2px rgba(26, 115, 232, 0.4); }',
  'vx-icon-button.rail-tick::part(button) { width: 18px; height: 18px; }',
  'vx-icon-button.rail-tick:hover::part(button) { background: transparent; }',
  '.tick { width: 5px; height: 5px; border-radius: 50%; background: #c4c7c5; transition: background-color 0.18s ease, transform 0.18s ease; display: inline-block; }',
  'vx-icon-button.rail-tick:hover .tick { background: #5f6368; transform: scale(1.25); }',
  '.tick-wrap.current .tick { background: #1a73e8; transform: scale(1.2); }',
  '@media (max-width: 900px) {',
  '  .rail { right: 4px; width: 24px; }',
  '  .rail.overflowing:hover { width: 26px; }',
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
  const railScroll = document.createElement('div')
  railScroll.className = 'rail-scroll'
  const railInner = document.createElement('div')
  railInner.className = 'rail-inner'
  const activePill = document.createElement('div')
  activePill.className = 'active-pill'
  const customThumb = document.createElement('div')
  customThumb.className = 'custom-thumb'
  railScroll.appendChild(railInner)
  rail.append(skipLink, railScroll, customThumb)

  shadow.append(styleEl, rail)
  document.body.appendChild(host)

  let renderedPreviews: string[] = []
  let currentIdx = -1
  let turnEntries: Array<{ wrap: HTMLDivElement; target: HTMLElement }> = []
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
  const moveActivePill = (idx: number, instant = false) => {
    if (idx < 0 || idx >= turnEntries.length) return
    const targetY = turnEntries[idx].wrap.offsetTop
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
  const updateCurrentTurn = (instant = false) => {
    if (turnEntries.length === 0) return
    const mid = window.innerHeight * 0.42
    let lo = 0
    let hi = turnEntries.length - 1
    while (lo < hi) {
      const m = (lo + hi) >> 1
      if (turnEntries[m].target.getBoundingClientRect().top < mid) lo = m + 1
      else hi = m
    }
    let bestIdx = lo
    if (lo > 0) {
      const dPrev = Math.abs(turnEntries[lo - 1].target.getBoundingClientRect().top - mid)
      const dCurr = Math.abs(turnEntries[lo].target.getBoundingClientRect().top - mid)
      if (dPrev < dCurr) bestIdx = lo - 1
    }
    if (bestIdx !== currentIdx || instant) {
      currentIdx = bestIdx
      for (let i = 0; i < turnEntries.length; i++) {
        turnEntries[i].wrap.classList.toggle('current', i === bestIdx)
      }
      moveActivePill(bestIdx, instant)
    }
  }
  const createTickNode = (el: HTMLElement, preview: string, idx: number) => {
    // M30: the tick is a real, named vx-icon-button (keyboard operable) and
    // its hint is a vx-tooltip — the hand-rolled shared-tip flyout, its
    // hover timers and its manual positioning are the primitive's job now.
    const wrap = document.createElement('div')
    wrap.className = 'tick-wrap'
    const tooltip = document.createElement('vx-tooltip') as HTMLElement & VxTooltipElement
    tooltip.setAttribute('label', '#' + String(idx + 1) + ' · ' + preview)
    tooltip.setAttribute('show-delay', '80')
    tooltip.setAttribute('placement', 'left')
    const btn = document.createElement('vx-icon-button') as HTMLElement & VxIconButtonElement
    btn.className = 'rail-tick'
    btn.setAttribute('size', 'sm')
    btn.setAttribute('label', '#' + String(idx + 1) + ' · ' + preview)
    const dot = document.createElement('span')
    dot.className = 'tick'
    dot.setAttribute('aria-hidden', 'true')
    btn.appendChild(dot)
    tooltip.appendChild(btn)
    wrap.appendChild(tooltip)
    const turnRoot = (el.closest(A.turnRootClass) || el) as HTMLElement
    turnEntries.push({ wrap, target: turnRoot })
    wrap.addEventListener('click', () => {
      turnRoot.classList.remove('vexel-virtualized')
      turnRoot.style.contentVisibility = ''
      turnRoot.style.containIntrinsicSize = ''
      turnRoot.style.contain = ''
      turnRoot.inert = false
      turnRoot.scrollIntoView({ behavior: 'smooth', block: 'start' })
    })
    railInner.appendChild(wrap)
  }
  const refreshToc = () => {
    const nextItems: Array<{ el: HTMLElement; preview: string }> = []
    // M59: detached turn roots (children off-DOM) get first-class ticks —
    // the preview reads the plain-text index and the tick targets the
    // root, so "Export/TOC include 100% of turns" holds without restoring
    // anything (the IntersectionObserver re-attaches children on approach).
    // Detached roots are always the older turns, so they precede the
    // connected ones in document order.
    const turnRoots = Array.from(document.querySelectorAll<HTMLElement>(A.turnRoot))
    for (const root of turnRoots) {
      if (root.dataset.vexelPruned !== '1') continue
      const text = turnTextAt(getActiveTurnIndex(), turnRoots.indexOf(root))
      const preview = text ? text.slice(0, 72) : ''
      if (preview) nextItems.push({ el: root, preview })
    }
    const userEls = getUserTurnElements()
    for (let i = 0; i < userEls.length; i++) {
      const el = userEls[i]
      const preview = turnPreviewText(el)
      if (preview) nextItems.push({ el, preview })
    }
    const canAppendIncrementally =
      nextItems.length > renderedPreviews.length &&
      renderedPreviews.length >= 2 &&
      renderedPreviews.every((prev, i) => nextItems[i]?.preview === prev)
    if (canAppendIncrementally) {
      for (let i = renderedPreviews.length; i < nextItems.length; i++) {
        createTickNode(nextItems[i].el, nextItems[i].preview, i)
      }
      renderedPreviews = nextItems.map((x) => x.preview)
      window.requestAnimationFrame(() => {
        if (!rail.classList.contains('visible')) return
        const isOverflow = railScroll.scrollHeight > railScroll.clientHeight
        rail.classList.toggle('overflowing', isOverflow)
        railScroll.classList.toggle('overflowing', isOverflow)
        syncThumb()
        updateCurrentTurn(false)
      })
      return
    }
    if (
      nextItems.length === renderedPreviews.length &&
      nextItems.every((item, i) => item.preview === renderedPreviews[i])
    ) {
      return
    }
    renderedPreviews = nextItems.map((x) => x.preview)
    turnEntries = []
    currentIdx = -1
    railInner.replaceChildren(activePill)
    if (nextItems.length < 1) {
      rail.classList.remove('visible')
      return
    }
    rail.classList.add('visible')
    for (let i = 0; i < nextItems.length; i++) {
      createTickNode(nextItems[i].el, nextItems[i].preview, i)
    }
    window.requestAnimationFrame(() => {
      const isOverflow = railScroll.scrollHeight > railScroll.clientHeight
      rail.classList.toggle('overflowing', isOverflow)
      railScroll.classList.toggle('overflowing', isOverflow)
      syncThumb()
      updateCurrentTurn(true)
    })
  }
  let scrollTicking = false
  const handleTocScroll = () => {
    if (scrollTicking) return
    scrollTicking = true
    window.requestAnimationFrame(() => {
      updateCurrentTurn(false)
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
  // M10 (milestones/M10.md): the TOC refresh rides the observer hub's
  // dirty-root deliveries (user-visible lane) instead of the blind
  // 800/2200 ms refresh timers. The user-interaction bursts (Enter, send
  // click) and the content-visibility accelerators stay — they are
  // user-driven events, not polling.
  const hub = getSharedObserverHub()
  const unsubHub = hub?.subscribe({ priority: 'user-visible', label: 'thread-tools' }, () => {
    refreshToc()
  })
  let tocTimer: number | undefined
  const burstTimers = new Set<number>()
  const scheduleToc = (delay = 180) => {
    if (tocTimer) window.clearTimeout(tocTimer)
    tocTimer = window.setTimeout(() => {
      refreshToc()
    }, delay)
  }
  const scheduleSyncBurst = (delays: number[]) => {
    for (const id of burstTimers) window.clearTimeout(id)
    burstTimers.clear()
    for (const d of delays) {
      const id = window.setTimeout(() => {
        burstTimers.delete(id)
        refreshToc()
      }, d)
      burstTimers.add(id)
    }
  }
  // Instant sync right after sending a message (Enter or Send button click)
  const handleTocKeydown = (ev: KeyboardEvent): void => {
    if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) {
      scheduleSyncBurst(Array(120, 500, 1300, 2600))
    }
  }
  document.addEventListener('keydown', handleTocKeydown, true)
  const handleTocClick = (ev: MouseEvent): void => {
    const target = ev.target as HTMLElement | null
    if (
      // M7 locale-neutral: the send control is found structurally (plate
      // or composer form) — never via localized aria-label text.
      target?.closest(`${A.composerPlate} button, ${A.searchForm} button`)
    ) {
      scheduleSyncBurst(Array(150, 550, 1400, 2700))
    }
  }
  document.addEventListener('click', handleTocClick, true)
  const handleTocCvStateChange = (ev: Event): void => {
    const target = ev.target as HTMLElement | null
    if (target && target.getAttribute('data-scope-id') === 'turn') scheduleToc(120)
  }
  document.addEventListener('contentvisibilityautostatechange', handleTocCvStateChange, true)
  const navTarget = (window as unknown as { navigation?: EventTarget }).navigation
  const handleTocNavigateSuccess = (): void => scheduleToc(250)
  navTarget?.addEventListener('navigatesuccess', handleTocNavigateSuccess)
  const handleTocPopstate = (): void => scheduleToc(200)
  window.addEventListener('popstate', handleTocPopstate)
  const handleTocLoad = (): void => scheduleToc(200)
  window.addEventListener('load', handleTocLoad, { once: true })
  scheduleToc(100)
  // M2 dispose() contract: drop every global toc wiring and timer.
  return () => {
    window.removeEventListener('scroll', handleTocScroll)
    window.removeEventListener('resize', handleTocResize)
    document.removeEventListener('keydown', handleTocKeydown, true)
    document.removeEventListener('click', handleTocClick, true)
    document.removeEventListener('contentvisibilityautostatechange', handleTocCvStateChange, true)
    navTarget?.removeEventListener('navigatesuccess', handleTocNavigateSuccess)
    window.removeEventListener('popstate', handleTocPopstate)
    window.removeEventListener('load', handleTocLoad)
    if (tocTimer) window.clearTimeout(tocTimer)
    for (const id of burstTimers) window.clearTimeout(id)
    unsubHub?.()
    rail.remove()
    // M6 (leak harness): the shadow host itself must leave the document —
    // removing only the inner rail left an empty `#vexel-toc-host` behind.
    host.remove()
  }
}
