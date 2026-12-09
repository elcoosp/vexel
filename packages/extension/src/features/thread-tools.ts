import { AI_MODE_ANCHORS as A } from '../adapters/google-ai-mode/selectors.ts'
import { buildResponseModel } from '../adapters/response-model.ts'
import type { FeatureContext } from './host'
import type { NotifyFn } from './notify'
import { t } from '@lingui/core/macro'
import '../i18n'
import { withTurnsRestored } from './pruned-turns'
import { maxBacktickRun } from '@vexel/core'
import { getSettingsSnapshot } from '../settings/store'
import { decideOutboundScan, findingsSummary } from './secrets-scan'
import { initThreadRail } from './thread-rail'
import { getActiveTurnIndex, turnTextAt } from './turn-index'
import { applyCurrentPiiRestorePolicy } from './pii-restore'
import type { ExportTurn } from './export/render'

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
 * M61 (milestones/M61.md) — the export dialog's turn source: the full
 * thread as `ExportTurn`s, detached (pruned) turns riding the M59 index so
 * "100% of turns navigable regardless of virtualization" holds for the
 * export listing too. Live turns go through the adapter layer's
 * `buildResponseModel` (the M49 block walk — no site knowledge below that
 * seam); the BUG-09 restore/re-prune handshake wraps the whole walk so a
 * pruned thread still exports completely.
 */
export function collectExportTurns(): ExportTurn[] {
  return withTurnsRestored(() => {
    const roots = Array.from(document.querySelectorAll<HTMLElement>(A.turnRoot))
    const index = getActiveTurnIndex()
    const turns: ExportTurn[] = roots.map((root, ordinal) => {
      if (root.dataset.vexelPruned === '1') {
        const text = turnTextAt(index, ordinal) ?? ''
        return {
          ordinal,
          prompt: null,
          blocks: text ? [{ kind: 'text', provenance: 'reconstructed' as const, text }] : [],
          attachments: [],
          complete: false,
        }
      }
      const user = root.querySelector<HTMLElement>(A.userPromptPrimary)
      const answer = root.querySelector<HTMLElement>(A.answerBody)
      const model = buildResponseModel({
        root,
        user,
        answer,
        complete: root.dataset.complete !== 'false',
      })
      return {
        ordinal,
        prompt: model.userText,
        blocks: model.blocks,
        attachments: extractUserAttachments(root),
        complete: model.complete,
      }
    })
    // M116 ("Copy/export honor the chosen mode."): the export collector is
    // the ONE text source every export format renders, so the policy rides
    // HERE — 'keep-placeholders' (the default) exports the redacted form
    // verbatim, 'restore-values' re-substitutes the originals. A no-op
    // while the feature is disabled (every pre-M116 export identical).
    return turns.map((turn) => ({
      ...turn,
      prompt: turn.prompt === null ? null : applyCurrentPiiRestorePolicy(turn.prompt),
      blocks: turn.blocks.map((block) => ({
        ...block,
        text: applyCurrentPiiRestorePolicy(block.text),
      })),
    }))
  })
}

/**
 * M60 (milestones/M60.md): the thread rail v2 replaces the pre-M60 dot TOC —
 * this init now delegates to features/thread-rail.ts (the outline rides the
 * pure thread-model seam over the adapter's M49 response model, the refresh
 * rides the M10 observer hub, and the fixed-delay refresh timers are gone).
 */
export function initThreadTools(ctx?: FeatureContext): (() => void) | undefined {
  return initThreadRail(ctx?.adapter, ctx?.ui?.notify)
}
