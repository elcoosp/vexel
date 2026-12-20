import { adoptVexelTheme } from '@vexel/ui'
import { AI_MODE_ANCHORS as A } from '../adapters/google-ai-mode/selectors.ts'
import { getActiveAdapter } from '../adapters/google-ai-mode/index.ts'
import { readPayloadCarrier } from '../adapters/response-model.ts'
// M51 (milestones/M51.md): the validity oracle — parser-backed (bridge)
// with the heuristic fallback; the verified-syntax badge reads its verdict.
import { createBridgeRepairOracle, type RepairVerification } from './repair/verify'
import {
  clearErrorLineHighlight,
  highlightErrorLinesInCodeBlock,
  reconstructStructuralIndentation,
  renderHighlightedTail,
} from './code-highlight'
// M52 (milestones/M52.md): long finalized blocks render through the
// virtualized view over the shared highlight service (worker tokenization,
// one window of DOM at any offset, exact-copy source on the card).
import { countLines, mountVirtualCodeView, VIRTUALIZE_LINE_THRESHOLD } from './highlight/virtual'
import { getSharedHighlightService } from './highlight/service'
// M53 (milestones/M53.md): the unified, accessible code block toolbar.
import { attachCodeToolbar } from './code-toolbar/toolbar'
import { getVexelStores } from '../storage/namespaces'
import type { CodeToolbarPrefsV1 } from '../storage/namespaces'
// M50 (milestones/M50.md): the repair pipeline split into pure stages —
// detect → assemble → validate live in ./repair/pure (no DOM), the
// transactional renderer in ./repair/transaction. This module keeps the
// DOM walker and the commit/rollback wiring. The classifiers the unit
// invariants suite pins are re-exported below for API compatibility.
import {
  buildLocalRepairDiagnostics,
  countBraces,
  createRescanBudget,
  detectTruncation,
  escapeHtml,
  hasUnclosedCodeDelimiter,
  looksLikeCodeFragment,
  planRepair,
  repairSignature,
  type BridgeFormatDiagnostic,
  type BridgeFormatStatus,
  type RepairCandidate,
  type RepairPlan,
  type RepairProvenance,
} from './repair/pure'
import {
  captureRemovals,
  replaceElementTransactionally,
  rollbackRemovals,
} from './repair/transaction'
import { commitRemovalsWithScrollStability, documentScrollStabilityPorts } from './stream-stability'
import type { NotifyFn } from './notify'
import { t } from '@lingui/core/macro'
import '../i18n'
import { rpc } from '@vexel/protocol'
import { detectNotebookRuntime } from '@vexel/core'
import { getSettingsSnapshot } from '../settings/store'
import { createLucideIcon } from './icons'
import { getSharedObserverHub } from './observer-hub'

// Public classifier surface (the unit invariants suite imports these from
// this module; the implementations now live in ./repair/pure).
export {
  buildLocalRepairDiagnostics,
  countBraces,
  hasUnclosedBlockComment,
  hasUnclosedCodeDelimiter,
  hasOpenStringOrCommentDelimiter,
  isNaturalLanguageProseBlock,
  looksLikeCodeFragment,
} from './repair/pure'

/**
 * M9 (milestones/M9.md): the per-turn streaming decision lives in
 * `adapter.turnState(turn)` (completion anchors → adaptive quiescence →
 * composer affordance). The M0.3 page-level tracker was deleted with the
 * 900 ms interval by M10 — `initCodeRepair` subscribes to the observer hub
 * instead of polling.
 */

const BT1 = String.fromCharCode(96)

// M50: the bridge format status/diagnostic types live in ./repair/pure
// (the validate stage and the local-diagnostic builder use them); this
// module re-exports the surface its callers already import.
export type { BridgeFormatStatus, BridgeFormatDiagnostic } from './repair/pure'

export interface BridgeFormatPayload {
  formatted: string
  engine: string
  status: BridgeFormatStatus
  diagnostic?: BridgeFormatDiagnostic
  diagnostics?: BridgeFormatDiagnostic[]
}

export interface RepairedCodeRecord {
  code: string
  engine: string
  lang: string
  durationMs: number
  status: BridgeFormatStatus
  diagnostic?: BridgeFormatDiagnostic
  diagnostics?: BridgeFormatDiagnostic[]
  /**
   * M50: which pipeline produced the code — `authoritative` (the page's
   * own payload carrier supplied the full source) or `reconstructed` (the
   * sibling absorption heuristics rebuilt it). Observability for the
   * differential corpus and the canary.
   */
  provenance: RepairProvenance
  /**
   * M51: the validity oracle's verdict over `code` (set asynchronously
   * after the repair; the pill's verified-syntax badge reads it).
   */
  verification?: RepairVerification
  /**
   * M50 debug bundle v2: metadata + code text ONLY, captured per repair.
   * The outerHTML snapshots are gone — `downloadRepairDebugBundle` reads
   * the live DOM at click time (on demand, no retained HTML strings).
   */
  debug?: {
    headCode: string
    combinedTailRaw: string
    finalized: boolean
    capturedAt: number
    path: RepairProvenance
  }
}

const repairedCodeByContainer = new WeakMap<HTMLElement, RepairedCodeRecord>()
const inFlightCards = new WeakSet<Element>()
interface CardTopology {
  pre: HTMLPreElement
  codeEl: HTMLElement
  anchorBlock: Element
  turnRoot: Element
}
const scannedCardSignatures = new WeakMap<Element, string>()
const cardTopologyCache = new WeakMap<Element, CardTopology>()

/**
 * M50 loop guard (scope task 4): "max 3 re-scans per card per stream."
 * Keyed by the card element itself; reset whenever a repair made real
 * progress (content absorbed / payload path ran) or the card's code grew
 * (the stream advanced). No-progress passes count against the budget.
 */
const rescanBudget = createRescanBudget<Element>()
const lastSeenCodeLen = new WeakMap<Element, number>()

/**
 * M51: the shared validity oracle (bridge route, heuristic fallback). The
 * verification is async and non-blocking: the pill mounts immediately, the
 * `verified-syntax` badge appears when the verdict comes back positive.
 */
const repairOracle = createBridgeRepairOracle()

/**
 * M51 scope task 5: "Badge on pill (`verified-syntax`) when parse passes."
 * Verify the repaired code through the oracle and, on a positive verdict,
 * stamp the badge chip onto the pill's shadow root (idempotent — the pill
 * re-mounts during streaming) and record it on the repair record. A failed
 * or abstained verification leaves the pill untouched: zero false
 * positives.
 */
async function verifyAndStampVerifiedBadge(
  codeCard: Element,
  record: RepairedCodeRecord
): Promise<void> {
  let verdict: RepairVerification
  try {
    verdict = await repairOracle.verify(record.code, record.lang)
  } catch {
    return
  }
  record.verification = verdict
  if (!verdict.verified) return
  const host = codeCard.querySelector<HTMLElement>('[data-vexel-format-badge="true"]')
  const shadow = host?.shadowRoot
  if (!shadow || !host?.isConnected) return
  if (shadow.querySelector('[data-vexel-verified-badge="true"]')) return
  const badge = document.createElement('span')
  badge.setAttribute('data-vexel-ui', 'true')
  badge.setAttribute('data-vexel-verified-badge', 'true')
  badge.title = t({ message: 'Syntax verified by parser' })
  Object.assign(badge.style, {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    height: '22px',
    width: '20px',
    marginLeft: '4px',
    borderRadius: 'var(--vx-radius-pill)',
    backgroundColor: 'var(--vx-success-soft)',
    border: '1px solid ' + 'var(--vx-success-border)',
    color: 'var(--vx-success)',
    flexShrink: '0',
    userSelect: 'none',
  })
  badge.append(createLucideIcon('badge-check', 12, 'currentColor'))
  shadow.appendChild(badge)
}

/**
 * M50 loop guard gate for scan-driven repairs: a card whose budget is
 * exhausted AND whose code has not grown since the last pass is skipped
 * (a churn loop — signature changes without new content). Growth always
 * re-arms the guard: real streaming waves are never blocked.
 */
function repairLoopGuardBlocks(card: Element, codeText: string): boolean {
  if (codeText.length > (lastSeenCodeLen.get(card) ?? -1)) return false
  return !rescanBudget.shouldRescan(card)
}

/**
 * M50 diagnostics seam: read one card's re-scan counter (the doctor and
 * the debug report surface it; tests pin the budget). `blocked` is true
 * once MAX_RESCANS_PER_CARD no-progress re-scans have been scheduled.
 */
export function peekRepairLoopGuard(codeCard: Element): { rescans: number; blocked: boolean } {
  return {
    rescans: rescanBudget.used(codeCard),
    blocked: !rescanBudget.shouldRescan(codeCard),
  }
}

function markCardFinal(codeCard: Element, pre?: Element | null): void {
  codeCard.setAttribute('data-vexel-repaired-final', '1')
  const preEl = pre || codeCard.querySelector('pre')
  if (preEl) preEl.setAttribute('data-vexel-final-pre', '1')
}

/**
 * Count non-Vexel sibling text following `anchorBlock` up to (but not including)
 * `turnRoot`. Walks each ancestor's `nextElementSibling` chain, skipping elements
 * stamped with `data-vexel-ui`. Returns the count of such siblings, their total
 * text length and the concatenated text — the M50 loop guard hashes the text
 * (content signature), not just the lengths.
 */
function countFollowingSiblingText(
  anchorBlock: Element,
  turnRoot: Element
): { count: number; chars: number; text: string } {
  let count = 0
  let chars = 0
  let text = ''
  let walk: Element | null = anchorBlock
  while (walk && walk !== turnRoot) {
    for (let s = walk.nextElementSibling; s; s = s.nextElementSibling) {
      if (s.hasAttribute('data-vexel-ui')) continue
      count += 1
      const sibText = s.textContent || ''
      chars += sibText.length
      text += sibText
    }
    walk = walk.parentElement
  }
  return { count, chars, text }
}

export function getRepairedCodeForContainer(
  container: HTMLElement
): RepairedCodeRecord | undefined {
  return repairedCodeByContainer.get(container)
}

/**
 * Build a self-contained HTML debug report for a repaired card and trigger a
 * 1-click download. M50 debug bundle v2: the report is assembled ON DEMAND
 * from the record's metadata + code text and the LIVE DOM (the current card
 * outerHTML is read at click time) — no pre/post outerHTML is retained in
 * memory per repaired card any more. This lets any unhandled repair case be
 * reproduced and inspected offline without re-running the conversation.
 *
 * Wired to the debug button on the format-status pill (see mountFormatStatusPill).
 */
export function downloadRepairDebugBundle(
  container: HTMLElement,
  record: RepairedCodeRecord
): void {
  const dbg = record.debug
  const brace = countBraces(record.code)
  const diagJson = JSON.stringify(
    record.diagnostics && record.diagnostics.length > 0
      ? record.diagnostics
      : record.diagnostic
        ? [record.diagnostic]
        : [],
    null,
    2
  )
  // M50 v2: the post-repair DOM is captured at click time (on demand); the
  // pre-repair outerHTML is no longer retained — the head/tail CODE text in
  // the record reproduces the assembled input instead.
  const liveCardHtml = container.isConnected ? container.outerHTML : ''
  const meta = {
    capturedAt: dbg ? new Date(dbg.capturedAt).toISOString() : null,
    engine: record.engine,
    status: record.status,
    durationMs: record.durationMs,
    lang: record.lang,
    path: record.provenance,
    finalized: dbg ? dbg.finalized : null,
    repairedCodeLineCount: record.code.split('\n').length,
    repairedCodeBraceBalance: brace,
    diagnostics: diagJson,
  }
  const html = [
    '<!doctype html>',
    '<html><head><meta charset="utf-8">',
    '<title>Vexel repair debug — ' + escapeHtml(record.lang || 'code') + '</title>',
    '<style>',
    'body{font-family:ui-sans-serif,system-ui,-apple-system,sans-serif;max-width:1100px;margin:0 auto;padding:24px;color:#222;background:#fff}',
    'h1{font-size:20px}h2{font-size:16px;margin-top:28px;border-bottom:1px solid #eee;padding-bottom:4px}',
    'table{border-collapse:collapse;font-size:13px}td,th{border:1px solid #ddd;padding:4px 8px;text-align:left}th{background:#f6f6f6}',
    'pre{background:#f6f8fa;border:1px solid #e1e4e8;border-radius:6px;padding:12px;overflow:auto;font-size:12px;line-height:1.5;white-space:pre-wrap;word-break:break-word}',
    '.badge{display:inline-block;padding:2px 8px;border-radius:12px;font-size:11px;font-weight:600;background:#eef}',
    '.warn{background:#fef7e0}',
    '</style></head><body>',
    '<h1>Vexel code-repair debug report</h1>',
    '<table><tbody>',
    '<tr><th>capturedAt</th><td>' + escapeHtml(String(meta.capturedAt)) + '</td></tr>',
    '<tr><th>engine</th><td>' + escapeHtml(meta.engine || '') + '</td></tr>',
    '<tr><th>path</th><td>' + escapeHtml(meta.path || '') + '</td></tr>',
    '<tr><th>status</th><td><span class="badge' +
      (meta.status === 'syntax_error' ? ' warn' : '') +
      '">' +
      escapeHtml(meta.status) +
      '</span></td></tr>',
    '<tr><th>durationMs</th><td>' + String(meta.durationMs) + '</td></tr>',
    '<tr><th>lang</th><td>' + escapeHtml(meta.lang || '') + '</td></tr>',
    '<tr><th>finalized</th><td>' + escapeHtml(String(meta.finalized)) + '</td></tr>',
    '<tr><th>repairedCodeLineCount</th><td>' + String(meta.repairedCodeLineCount) + '</td></tr>',
    '<tr><th>repairedCodeBraceBalance</th><td>{ = ' +
      String(brace.open) +
      ', } = ' +
      String(brace.close) +
      ', delta = ' +
      String(brace.open - brace.close) +
      '</td></tr>',
    '</tbody></table>',
    '<h2>Diagnostics</h2><pre>' + escapeHtml(diagJson) + '</pre>',
    '<h2>Repaired code (record.code)</h2><pre>' + escapeHtml(record.code) + '</pre>',
    dbg
      ? '<h2>Head code (extracted from card before repair)</h2><pre>' +
        escapeHtml(dbg.headCode) +
        '</pre>'
      : '',
    dbg
      ? '<h2>Assembled tail (combinedTailRaw)</h2><pre>' +
        escapeHtml(dbg.combinedTailRaw) +
        '</pre>'
      : '',
    '<h2>Live card outerHTML (captured at click time — M50 v2 does not retain HTML)</h2><pre>' +
      escapeHtml(liveCardHtml) +
      '</pre>',
    '</body></html>',
  ].join('\n')
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  const stamp = dbg ? new Date(dbg.capturedAt).toISOString().replace(/[:.]/g, '-') : 'unknown'
  a.href = url
  a.download = 'vexel-repair-debug-' + escapeHtml(record.lang || 'code') + '-' + stamp + '.html'
  a.style.display = 'none'
  document.body.appendChild(a)
  a.click()
  a.remove()
  // Revoke on the next tick so the click has time to start the download.
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function detectSemanticLang(codeEl: HTMLElement, headerEl: HTMLElement | null): string {
  const m = (codeEl.className || '').match(/language-([a-zA-Z0-9_-]+)/i)
  const g1 = m ? m.slice(1, 2).find(Boolean) : undefined
  if (g1) return g1.toLowerCase()
  if (!headerEl) return ''
  let raw = ''
  for (let n = headerEl.firstChild; n; n = n.nextSibling) {
    if (n.nodeType === 3) raw += n.textContent || ''
    else if (
      n.nodeType === 1 &&
      !(n as Element).hasAttribute('data-vexel-ui') &&
      (n as Element).tagName !== 'BUTTON'
    ) {
      raw += n.textContent || ''
    }
  }
  const token = raw.trim().split(/\s+/).find(Boolean)?.toLowerCase() || ''
  return /^[a-z0-9_+-]{1,16}$/i.test(token) ? token : ''
}

const NON_CODE_ELEMENT_TAGS = new Set([
  'STYLE',
  'SCRIPT',
  'NOSCRIPT',
  'TEMPLATE',
  'LINK',
  'META',
  'SVG',
])

function extractCleanSiblingCode(el: HTMLElement, lang = ''): string {
  if (NON_CODE_ELEMENT_TAGS.has(el.tagName.toUpperCase())) return ''
  const clone = el.cloneNode(true) as HTMLElement
  clone
    .querySelectorAll(
      `button, ${A.amicBlock}, [data-vexel-ui], svg, style, script, [aria-hidden="true"]`
    )
    .forEach((node) => node.remove())
  clone.querySelectorAll('br').forEach((br) => br.replaceWith(document.createTextNode('\n')))
  if (lang === 'python' || lang === 'py') {
    for (const strongNode of Array.from(clone.querySelectorAll('strong, b'))) {
      const inner = (strongNode.textContent || '').trim()
      if (/^[a-zA-Z0-9_]+$/.test(inner)) {
        strongNode.replaceWith(document.createTextNode('__' + inner + '__'))
      }
    }
  }
  for (const codeNode of Array.from(clone.querySelectorAll('code'))) {
    const inner = codeNode.textContent || ''
    codeNode.replaceWith(document.createTextNode(BT1 + inner + BT1))
  }
  const tagUpper = el.tagName.toUpperCase()
  if (tagUpper === 'UL' || tagUpper === 'OL') {
    const items = Array.from(clone.querySelectorAll(':scope > li'))
      .map((li) => (li.textContent || '').replace(/\u00a0/g, ' ').trim())
      .filter(Boolean)
    if (items.length > 0) {
      return items.map((item) => (item.startsWith('*') ? item : ' * ' + item)).join('\n')
    }
  }
  let finalCode = (clone.textContent || '').replace(/\u00a0/g, ' ').trim()
  if (lang === 'sql') {
    finalCode = finalCode.replace(/^[\u2013\u2014]\s*/gm, '-- ')
  }
  return finalCode
}

function isPoisonedMarkdownCodeBlock(card: Element): boolean {
  const pre = card.querySelector('pre')
  const code = pre?.querySelector('code')
  if (!pre || !code) return false
  if (
    (code.textContent || '').includes(String.fromCharCode(60) + 'FollowUp>') ||
    Boolean(code.querySelector('followup'))
  )
    return true
  const hasHeader = Boolean(
    pre.parentElement && pre.parentElement !== card && pre.parentElement.previousElementSibling
  )
  if (hasHeader) return false
  const txt = (code.textContent || '').trim()
  if (!txt) return false
  if (txt.includes('<FollowUp>') && txt.includes('</FollowUp>')) {
    const stripped = txt.split('<FollowUp>').join(' ').split('</FollowUp>').join(' ').trim()
    if (!stripped || !looksLikeCodeFragment(stripped)) return true
  }
  return false
}

export const reconstructIndentation = reconstructStructuralIndentation

function isSemanticHeadingElement(el: HTMLElement): boolean {
  return el.getAttribute('role') === 'heading' || /^H[1-6]$/.test(el.tagName)
}

function isGoogleLegalFooterNode(el: HTMLElement): boolean {
  // BUG-31 (M0.3): detection is structural/English-default only — the old
  // French-text regex ("Les réponses de l'IA…") was a locale literal and
  // duplicated what the adapter's legal-footer href check
  // already catches in every locale.
  if (el.querySelector(A.legalFooterLinks)) return true
  const txt = (el.textContent || '').trim()
  return /^AI responses may include mistakes/i.test(txt)
}

/**
 * M11 (milestones/M11.md): "Replace `franc-min` (language-ID for prose
 * detection in repair) with a targeted heuristic or lazy-load it only when
 * the ambiguity branch is reached." The walker calls this synchronously on
 * the streaming hot path, so the targeted heuristic wins: the ambiguity
 * branch only ever answers "does this candidate read as written language or
 * as symbol soup", and two statistics decide that without a 40 kB trigram
 * table:
 * - any non-Latin script letter (Greek, Cyrillic, Hebrew, Arabic, Indic,
 *   Thai, CJK, Hangul, Kana...) is written language — no script ships code
 *   in that corpus;
 * - Latin candidates are judged by their vowel share, which sits around
 *   30–50% for EVERY Latin-script language and collapses for identifiers,
 *   hashes and base64 blobs. The band is deliberately wide so accented
 *   prose (FR/PT/DE...) and vowel-poor but real prose still pass.
 * Locale-independent by construction — no EN/FR literal anywhere (the M0
 * BUG class this replaces).
 */
function formatWithBridge(
  code: string,
  lang: string,
  filenameHint?: string
): Promise<BridgeFormatPayload> {
  return new Promise((resolve) => {
    let settled = false
    const fallbackResult: BridgeFormatPayload = {
      formatted: code,
      engine: 'fallback',
      status: 'unavailable',
    }
    const done = (val: BridgeFormatPayload) => {
      if (settled) return
      settled = true
      resolve(val)
    }
    // M2: typed rpc with the plan's 9 s budget; TIMEOUT keeps its status.
    void rpc('format.code', { code, lang, filename: filenameHint }, { timeoutMs: 9000 }).then(
      (res) => {
        if (settled) return
        if (!res.ok) {
          done(
            res.error.code === 'TIMEOUT'
              ? { formatted: code, engine: 'fallback', status: 'timeout' }
              : fallbackResult
          )
          return
        }
        const payload = res.value
        if (typeof payload.formatted === 'string') {
          const engine = String(payload.engine || 'bridge')
          const status: BridgeFormatStatus =
            (payload.status as BridgeFormatStatus | undefined) ||
            (engine === 'fallback' ? 'unavailable' : 'formatted')
          done({
            formatted: payload.formatted,
            engine,
            status,
            diagnostic: payload.diagnostic,
          })
        } else {
          done(fallbackResult)
        }
      }
    )
  })
}

function scrollCodeBlockToLine(preEl: HTMLElement, lineNumber: number): void {
  const codeEl = preEl.querySelector('code') || preEl
  const totalLines = Math.max(1, (codeEl.textContent || '').split('\n').length)
  const clampedLine = Math.max(1, Math.min(totalLines, lineNumber))
  const computed = window.getComputedStyle(preEl)
  const parsedLineHeight = parseFloat(computed.lineHeight)
  const lineHeight =
    Number.isFinite(parsedLineHeight) && parsedLineHeight > 0 ? parsedLineHeight : 20
  const targetOffset = Math.max(0, (clampedLine - 3) * lineHeight)
  if (preEl.scrollHeight > preEl.clientHeight + 4) {
    preEl.scrollTo({ top: targetOffset, behavior: 'smooth' })
  } else {
    const rect = preEl.getBoundingClientRect()
    const absTop = window.scrollY + rect.top + targetOffset - 120
    if (typeof window.scrollTo === 'function') {
      window.scrollTo({ top: Math.max(0, absTop), behavior: 'smooth' })
    }
  }
}

function mountFormatStatusPill(
  codeCard: Element,
  preEl: HTMLElement,
  headerEl: HTMLElement | null,
  record: RepairedCodeRecord,
  isFinalized: boolean
): void {
  const effectiveStatus: BridgeFormatStatus =
    record.status === 'syntax_error' && !isFinalized ? 'unavailable' : record.status
  const diagList: BridgeFormatDiagnostic[] =
    record.diagnostics && record.diagnostics.length > 0
      ? record.diagnostics
      : record.diagnostic
        ? [record.diagnostic]
        : []
  let activeDiagIdx = 0
  const primaryDiag = diagList[0]
  const engineLabel = !record.engine || record.engine === 'fallback' ? 'local' : record.engine
  const durationMs = record.durationMs

  const formatPillText = (idx: number): string => {
    if (effectiveStatus !== 'syntax_error') {
      return effectiveStatus === 'formatted'
        ? t({ message: 'Repaired' }) + ' · ' + engineLabel + ' · ' + String(durationMs) + ' ms'
        : t({ message: 'Repaired' }) + ' · local · ' + String(durationMs) + ' ms'
    }
    const current = diagList[idx] || primaryDiag
    const linePart = current?.line ? ' · L' + String(current.line) : ''
    if (diagList.length > 1) {
      const count = diagList.length
      return t({ message: 'Check syntax' }) + ' · ' + t`${count} errors` + linePart
    }
    return t({ message: 'Check syntax' }) + linePart
  }

  const palette =
    effectiveStatus === 'syntax_error'
      ? {
          bg: '#fef7e0',
          border: '#fde293',
          text: '#b06000',
          icon: 'alert-circle' as const,
          title: primaryDiag
            ? primaryDiag.tool + ': ' + primaryDiag.message
            : t({ message: 'Syntax issue detected by native formatter' }),
        }
      : effectiveStatus === 'formatted'
        ? {
            bg: 'var(--vx-success-soft)',
            border: 'var(--vx-success-border)',
            text: 'var(--vx-success)',
            icon: 'check' as const,
            title: t`Reassembled and verified with ${engineLabel} (${durationMs} ms)`,
          }
        : {
            bg: 'var(--vx-accent-soft)',
            border: 'var(--vx-accent-border)',
            text: 'var(--vx-accent-text)',
            icon: 'sparkles' as const,
            title: t({
              message: 'Reassembled from split blocks (no native syntax check available)',
            }),
          }

  let host = codeCard.querySelector<HTMLElement>('[data-vexel-format-badge="true"]')
  if (!host) {
    const footerEl =
      Array.from(codeCard.querySelectorAll<HTMLElement>('div, footer, section')).find(
        (el) =>
          !el.hasAttribute('data-vexel-ui') &&
          !el.contains(preEl) &&
          !preEl.contains(el) &&
          el.querySelector('button:not([data-vexel-ui])') !== null &&
          Array.from(el.children).some(
            (child) =>
              child instanceof HTMLElement &&
              !child.hasAttribute('data-vexel-ui') &&
              child.querySelector('button') !== null
          )
      ) || null
    const copyWrapper = footerEl
      ? Array.from(footerEl.children).find(
          (child): child is HTMLElement =>
            child instanceof HTMLElement &&
            !child.hasAttribute('data-vexel-ui') &&
            Boolean(child.querySelector('button'))
        ) || null
      : null

    host = document.createElement('span')
    host.setAttribute('data-vexel-ui', 'true')
    host.setAttribute('data-vexel-format-badge', 'true')
    Object.assign(host.style, {
      position: 'relative',
      display: 'inline-flex',
      alignItems: 'center',
      flexShrink: '0',
      whiteSpace: 'nowrap',
      marginLeft: footerEl && copyWrapper ? 'auto' : '8px',
      marginRight: footerEl && copyWrapper ? '8px' : '0',
      verticalAlign: 'middle',
    })
    const shadow = host.attachShadow({ mode: 'open' })
    adoptVexelTheme(shadow)

    if (footerEl && copyWrapper) footerEl.insertBefore(host, copyWrapper)
    else if (footerEl) footerEl.appendChild(host)
    else if (headerEl) {
      const saveHost = headerEl.querySelector('[data-vexel-ui="true"]')
      if (saveHost) headerEl.insertBefore(host, saveHost)
      else headerEl.appendChild(host)
    }
  }

  const shadow = host.shadowRoot
  if (!shadow) return
  shadow.replaceChildren()

  const pill = document.createElement('button')
  pill.type = 'button'
  pill.title = palette.title
  Object.assign(pill.style, {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '5px',
    height: '22px',
    padding: '0 9px',
    borderRadius: 'var(--vx-radius-pill)',
    backgroundColor: palette.bg,
    border: '1px solid ' + palette.border,
    color: palette.text,
    fontFamily: 'var(--vx-font-sans)',
    fontSize: '11px',
    fontWeight: '600',
    letterSpacing: '-0.01em',
    lineHeight: '1',
    whiteSpace: 'nowrap',
    flexShrink: '0',
    userSelect: 'none',
    cursor: effectiveStatus === 'syntax_error' ? 'pointer' : 'default',
  })

  const labelSpan = document.createElement('span')
  labelSpan.setAttribute('data-vexel-pill-label', 'true')
  labelSpan.style.whiteSpace = 'nowrap'
  labelSpan.textContent = formatPillText(0)
  pill.append(createLucideIcon(palette.icon, 11, 'currentColor'), labelSpan)
  shadow.appendChild(pill)

  // 1-click debug download button: downloads a self-contained HTML report with
  // the repair metadata + code text + the live card HTML so unhandled cases can be
  // reproduced offline. Always shown on repaired cards (cheap, client-side Blob).
  const dbgBtn = document.createElement('button')
  dbgBtn.type = 'button'
  dbgBtn.title = t({ message: 'Download repair debug bundle (metadata + code)' })
  Object.assign(dbgBtn.style, {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    height: '22px',
    width: '22px',
    padding: '0',
    marginLeft: '4px',
    borderRadius: 'var(--vx-radius-pill)',
    backgroundColor: 'transparent',
    border: '1px solid ' + palette.border,
    color: palette.text,
    cursor: 'pointer',
    flexShrink: '0',
    userSelect: 'none',
  })
  dbgBtn.append(createLucideIcon('download', 12, 'currentColor'))
  dbgBtn.addEventListener('click', (ev) => {
    ev.preventDefault()
    ev.stopPropagation()
    downloadRepairDebugBundle(codeCard as HTMLElement, record)
  })
  shadow.appendChild(dbgBtn)

  const existingPortalId = host.getAttribute('data-vexel-popover-id')
  if (existingPortalId) {
    document.getElementById(existingPortalId)?.remove()
    host.removeAttribute('data-vexel-popover-id')
  }

  if (effectiveStatus === 'syntax_error' && diagList.length > 0) {
    const portalId = 'vexel-diag-portal-' + Math.random().toString(36).slice(2, 9)
    host.setAttribute('data-vexel-popover-id', portalId)

    const portalHost = document.createElement('div')
    portalHost.id = portalId
    portalHost.setAttribute('data-vexel-ui', 'true')
    portalHost.setAttribute('data-vexel-diag-portal', 'true')
    Object.assign(portalHost.style, {
      position: 'fixed',
      top: '0px',
      left: '0px',
      width: '0px',
      height: '0px',
      zIndex: '2147483647',
      pointerEvents: 'none',
    })
    const portalShadow = portalHost.attachShadow({ mode: 'open' })
    adoptVexelTheme(portalShadow)
    ;(document.body || document.documentElement).appendChild(portalHost)

    const popover = document.createElement('div')
    popover.setAttribute('data-vexel-diag-popover', 'true')
    Object.assign(popover.style, {
      position: 'fixed',
      width: '340px',
      maxWidth: 'calc(100vw - 24px)',
      padding: '10px 12px',
      borderRadius: 'var(--vx-radius-row)',
      backgroundColor: 'var(--vx-surface)',
      border: '1px solid #fde293',
      boxShadow: 'var(--vx-shadow-floating)',
      color: 'var(--vx-on-surface)',
      fontFamily: 'var(--vx-font-sans)',
      fontSize: '12px',
      lineHeight: '1.45',
      whiteSpace: 'normal',
      zIndex: '2147483647',
      pointerEvents: 'auto',
      display: 'none',
      flexDirection: 'column',
      gap: '7px',
    })

    let pinned = false
    const hidePopover = () => {
      pinned = false
      popover.style.display = 'none'
    }

    const positionPopover = () => {
      if (!host || !host.isConnected) {
        portalHost.remove()
        return
      }
      const r = pill.getBoundingClientRect()
      const popWidth = Math.min(340, Math.max(240, window.innerWidth - 24))
      const leftPx = Math.max(12, Math.min(window.innerWidth - popWidth - 12, r.right - popWidth))
      popover.style.width = popWidth + 'px'
      popover.style.left = leftPx + 'px'
      const estHeight = diagList.length > 1 ? 230 : 150
      if (r.top > estHeight + 20) {
        popover.style.top = 'auto'
        popover.style.bottom = Math.max(12, window.innerHeight - r.top + 6) + 'px'
      } else {
        popover.style.bottom = 'auto'
        popover.style.top = Math.min(window.innerHeight - estHeight, r.bottom + 6) + 'px'
      }
    }

    const showPopover = () => {
      positionPopover()
      popover.style.display = 'flex'
    }

    const renderPopoverState = (shouldScroll: boolean, shouldPulse: boolean) => {
      const current = diagList[activeDiagIdx] || diagList[0]
      labelSpan.textContent = formatPillText(activeDiagIdx)

      highlightErrorLinesInCodeBlock(
        preEl,
        diagList,
        activeDiagIdx,
        (selectedIdx) => {
          activeDiagIdx = selectedIdx
          renderPopoverState(false, true)
        },
        shouldPulse
      )

      if (shouldScroll && current?.line) {
        scrollCodeBlockToLine(preEl, current.line)
      }

      popover.replaceChildren()

      const topRow = document.createElement('div')
      Object.assign(topRow.style, {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '6px',
        fontWeight: '600',
        fontSize: '11.5px',
        color: '#b06000',
      })

      const locLabel = current.line
        ? current.column
          ? current.tool + ' · Line ' + String(current.line) + ', Col ' + String(current.column)
          : current.tool + ' · Line ' + String(current.line)
        : current.tool + ' · Syntax error'
      const topTitle = document.createElement('span')
      topTitle.textContent = locLabel
      topRow.appendChild(topTitle)

      const controlsWrap = document.createElement('div')
      Object.assign(controlsWrap.style, {
        display: 'inline-flex',
        alignItems: 'center',
        gap: '4px',
        flexShrink: '0',
      })

      if (diagList.length > 1) {
        const counterEl = document.createElement('span')
        counterEl.setAttribute('data-vexel-diag-counter', 'true')
        Object.assign(counterEl.style, {
          fontSize: '10.5px',
          fontWeight: '600',
          color: '#804600',
          padding: '1px 5px',
          borderRadius: 'var(--vx-radius-chip)',
          backgroundColor: '#fef7e0',
        })
        counterEl.textContent = String(activeDiagIdx + 1) + '/' + String(diagList.length)

        const makeNavBtn = (label: string, titleText: string, delta: number) => {
          const btn = document.createElement('button')
          btn.type = 'button'
          btn.title = titleText
          btn.textContent = label
          Object.assign(btn.style, {
            border: '1px solid #fde293',
            backgroundColor: '#ffffff',
            color: '#b06000',
            borderRadius: 'var(--vx-radius-chip)',
            width: '20px',
            height: '20px',
            padding: '0',
            fontSize: '11px',
            fontWeight: '700',
            lineHeight: '1',
            cursor: 'pointer',
          })
          btn.addEventListener('click', (ev) => {
            ev.preventDefault()
            ev.stopPropagation()
            activeDiagIdx = (activeDiagIdx + delta + diagList.length) % diagList.length
            renderPopoverState(true, true)
            positionPopover()
          })
          return btn
        }

        controlsWrap.append(
          counterEl,
          makeNavBtn('↑', t({ message: 'Previous error' }), -1),
          makeNavBtn('↓', t({ message: 'Next error' }), 1)
        )
      }

      if (current.line) {
        const targetLine = current.line
        const jumpBtn = document.createElement('button')
        jumpBtn.type = 'button'
        jumpBtn.textContent = t({ message: 'Jump to line' })
        Object.assign(jumpBtn.style, {
          border: '1px solid #fde293',
          backgroundColor: '#fef7e0',
          color: '#b06000',
          borderRadius: 'var(--vx-radius-chip)',
          padding: '2px 7px',
          fontSize: '11px',
          fontWeight: '600',
          cursor: 'pointer',
          flexShrink: '0',
        })
        jumpBtn.addEventListener('click', (ev) => {
          ev.preventDefault()
          ev.stopPropagation()
          scrollCodeBlockToLine(preEl, targetLine)
          hidePopover()
        })
        controlsWrap.appendChild(jumpBtn)
      }

      topRow.appendChild(controlsWrap)

      const msgEl = document.createElement('pre')
      msgEl.textContent = current.message
      Object.assign(msgEl.style, {
        margin: '0',
        padding: '6px 8px',
        borderRadius: 'var(--vx-radius-chip)',
        backgroundColor: 'var(--vx-surface-subtle)',
        border: '1px solid ' + 'var(--vx-border-subtle)',
        fontFamily: 'var(--vx-font-mono)',
        fontSize: '11px',
        lineHeight: '1.4',
        color: 'var(--vx-on-surface-secondary)',
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-word',
        maxHeight: '110px',
        overflowY: 'auto',
      })

      popover.append(topRow, msgEl)

      if (diagList.length > 1) {
        const listWrap = document.createElement('div')
        listWrap.setAttribute('data-vexel-diag-list', 'true')
        Object.assign(listWrap.style, {
          display: 'flex',
          flexDirection: 'column',
          gap: '3px',
          maxHeight: '104px',
          overflowY: 'auto',
          paddingTop: '4px',
          borderTop: '1px solid ' + 'var(--vx-border-subtle)',
        })

        diagList.forEach((item, idx) => {
          const rowBtn = document.createElement('button')
          rowBtn.type = 'button'
          const selected = idx === activeDiagIdx
          Object.assign(rowBtn.style, {
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
            width: '100%',
            textAlign: 'left',
            padding: '4px 6px',
            borderRadius: 'var(--vx-radius-chip)',
            border: selected ? '1px solid #fde293' : '1px solid transparent',
            backgroundColor: selected ? '#fef7e0' : 'transparent',
            color: selected ? '#804600' : 'var(--vx-on-surface-secondary)',
            fontFamily: 'var(--vx-font-sans)',
            fontSize: '11px',
            cursor: 'pointer',
          })

          const badge = document.createElement('span')
          Object.assign(badge.style, {
            fontFamily: 'var(--vx-font-mono)',
            fontSize: '10.5px',
            fontWeight: '600',
            color: '#b06000',
            flexShrink: '0',
          })
          badge.textContent = item.line ? 'L' + String(item.line) : '#' + String(idx + 1)

          const preview = document.createElement('span')
          Object.assign(preview.style, {
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            flex: '1',
          })
          preview.textContent = item.message

          rowBtn.append(badge, preview)
          rowBtn.addEventListener('click', (ev) => {
            ev.preventDefault()
            ev.stopPropagation()
            activeDiagIdx = idx
            renderPopoverState(true, true)
            positionPopover()
          })
          listWrap.appendChild(rowBtn)
        })

        popover.appendChild(listWrap)
      }
    }

    renderPopoverState(false, false)
    portalShadow.appendChild(popover)

    pill.addEventListener('mouseenter', () => showPopover())
    pill.addEventListener('mouseleave', () => {
      if (!pinned) hidePopover()
    })
    popover.addEventListener('mouseenter', () => showPopover())
    popover.addEventListener('mouseleave', () => {
      if (!pinned) hidePopover()
    })
    pill.addEventListener('click', (ev) => {
      ev.preventDefault()
      ev.stopPropagation()
      pinned = !pinned
      if (pinned) showPopover()
      else hidePopover()
    })
    document.addEventListener(
      'keydown',
      (ev) => {
        if (!pinned || diagList.length <= 1) return
        if (ev.key === 'ArrowDown') {
          ev.preventDefault()
          activeDiagIdx = (activeDiagIdx + 1) % diagList.length
          renderPopoverState(true, true)
          positionPopover()
        } else if (ev.key === 'ArrowUp') {
          ev.preventDefault()
          activeDiagIdx = (activeDiagIdx - 1 + diagList.length) % diagList.length
          renderPopoverState(true, true)
          positionPopover()
        } else if (ev.key === 'Escape') {
          hidePopover()
        }
      },
      true
    )
    document.addEventListener(
      'pointerdown',
      (ev) => {
        if (!pinned) return
        const path = ev.composedPath()
        if (!path.includes(pill) && !path.includes(popover)) hidePopover()
      },
      true
    )
    window.addEventListener(
      'scroll',
      () => {
        if (popover.style.display === 'flex') {
          if (pinned) positionPopover()
          else hidePopover()
        }
      },
      { passive: true, capture: true }
    )
  } else {
    clearErrorLineHighlight(preEl)
  }
}

function extractRawMarkdownFromPoisonedCard(card: Element): string {
  const pre = card.querySelector('pre')
  if (!pre) return ''
  const rawTxt = pre.textContent || ''
  if (rawTxt.includes(String.fromCharCode(60) + 'FollowUp>')) return rawTxt
  const html = pre.innerHTML
    .replace(/<\/?code[^>]*>/gi, '')
    .replace(/&lt;(\/?FollowUp)&gt;/gi, (_m, tag) => String.fromCharCode(60) + tag + '>')
    .replace(/<\/?followup[^>]*>/gi, (m) =>
      m.startsWith('</')
        ? String.fromCharCode(60, 47) + 'FollowUp>'
        : String.fromCharCode(60) + 'FollowUp>'
    )
  if (html.includes(String.fromCharCode(60) + 'FollowUp>')) return html
  return rawTxt
}

function extractFollowUpBlocks(rawMarkdown: string): {
  cleaned: string
  suggestions: string[]
} {
  const suggestions: string[] = []
  const extraMarkdownParts: string[] = []
  const normalized = rawMarkdown.replace(
    /&lt;(\/?FollowUp)&gt;/gi,
    (_m, tag) => String.fromCharCode(60) + tag + '>'
  )
  const blockRe = new RegExp(
    String.fromCharCode(60) + 'FollowUp>([\\s\\S]*?)' + String.fromCharCode(60, 47) + 'FollowUp>',
    'gi'
  )
  const rest = normalized.replace(blockRe, (_full, innerRaw: string) => {
    const rawInner = String(innerRaw || '').trim()
    const innerLines = rawInner
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
    const bulletLines = innerLines.filter((l) => /^(?:[-*•]|\d+[.)])\s+/.test(l))
    const singleLine = innerLines.length === 1 ? innerLines.find(Boolean) || '' : ''
    const isShortPrompt =
      singleLine.length > 0 &&
      singleLine.length <= 80 &&
      !/,\s+(?:puis|then|and then|et je|so I)\b/i.test(singleLine)
    const candidateChips = bulletLines.length > 0 ? bulletLines : isShortPrompt ? innerLines : []
    if (candidateChips.length > 0) {
      extraMarkdownParts.push(innerLines.join('\n'))
      for (const b of candidateChips) {
        const cleanChip = b
          .replace(/^(?:[-*•]|\d+[.)])\s+/, '')
          .replace(/\*\*/g, '')
          .replace(/`([^`]+)`/g, '$1')
          .trim()
        if (
          cleanChip &&
          cleanChip.length <= 95 &&
          !/,\s+(?:puis|then|and then|et je|so I)\b/i.test(cleanChip)
        ) {
          suggestions.push(cleanChip)
        }
      }
    } else if (rawInner) {
      extraMarkdownParts.push(rawInner)
    }
    return '\n'
  })
  const combinedMd = [rest.trim(), ...extraMarkdownParts].filter(Boolean).join('\n\n')
  return { cleaned: combinedMd, suggestions }
}

function renderCleanFollowUpCard(host: Element, rawMarkdown: string, notify: NotifyFn): void {
  const { cleaned: cleanedMd, suggestions } = extractFollowUpBlocks(rawMarkdown)
  const cleanHost = document.createElement('div')
  cleanHost.setAttribute('data-vexel-repaired-followup', 'true')
  cleanHost.setAttribute('data-vexel-ui', 'true')
  const shadow = cleanHost.attachShadow({ mode: 'open' })
  adoptVexelTheme(shadow)

  const card = document.createElement('div')
  Object.assign(card.style, {
    display: 'flex',
    flexDirection: 'column',
    gap: '10px',
    margin: '10px 0',
    padding: '14px 16px',
    borderRadius: 'var(--vx-radius-card)',
    backgroundColor: 'var(--vx-surface-subtle)',
    border: `1px solid var(--vx-border-subtle)`,
    color: 'var(--vx-on-surface)',
    fontFamily: 'var(--vx-font-sans)',
    fontSize: '14px',
    lineHeight: '1.58',
  })

  const appendInline = (target: HTMLElement, text: string) => {
    const tokenRegex = /(\*\*[^*]+\*\*|`[^`]+`)/g
    let lastIdx = 0
    for (const match of text.matchAll(tokenRegex)) {
      const idx = match.index ?? 0
      if (idx > lastIdx) target.appendChild(document.createTextNode(text.slice(lastIdx, idx)))
      const token = match.find(Boolean) || ''
      if (token.startsWith('**') && token.endsWith('**')) {
        const strong = document.createElement('strong')
        strong.style.fontWeight = '600'
        strong.textContent = token.slice(2, -2)
        target.appendChild(strong)
      } else if (token.startsWith(BT1) && token.endsWith(BT1)) {
        const code = document.createElement('code')
        Object.assign(code.style, {
          fontFamily: 'var(--vx-font-mono)',
          fontSize: '12.5px',
          padding: '1px 5px',
          borderRadius: '4px',
          backgroundColor: 'var(--vx-surface-hover)',
          border: `1px solid var(--vx-border-subtle)`,
        })
        code.textContent = token.slice(1, -1)
        target.appendChild(code)
      }
      lastIdx = idx + token.length
    }
    if (lastIdx < text.length) target.appendChild(document.createTextNode(text.slice(lastIdx)))
  }

  let activeList: HTMLUListElement | null = null
  for (const rawLine of cleanedMd.split('\n')) {
    const line = rawLine.trim()
    if (!line) {
      activeList = null
      continue
    }
    const hMatch = line.match(/^#{1,4}\s+(.*)$/)
    if (hMatch) {
      activeList = null
      const h = document.createElement('div')
      Object.assign(h.style, {
        fontSize: '15px',
        fontWeight: '600',
        color: 'var(--vx-on-surface)',
        letterSpacing: '-0.01em',
      })
      appendInline(h, hMatch.slice(1, 2).find(Boolean) || '')
      card.appendChild(h)
      continue
    }
    const bMatch = line.match(/^[-*]\s+(.*)$/)
    if (bMatch) {
      if (!activeList) {
        activeList = document.createElement('ul')
        Object.assign(activeList.style, {
          margin: '0',
          paddingLeft: '20px',
          display: 'flex',
          flexDirection: 'column',
          gap: '4px',
        })
        card.appendChild(activeList)
      }
      const li = document.createElement('li')
      appendInline(li, bMatch.slice(1, 2).find(Boolean) || '')
      activeList.appendChild(li)
      continue
    }
    activeList = null
    const p = document.createElement('p')
    Object.assign(p.style, {
      margin: '0',
      color: 'var(--vx-on-surface)',
      fontSize: '14px',
      lineHeight: '1.58',
    })
    appendInline(p, line)
    card.appendChild(p)
  }

  if (suggestions.length > 0) {
    const chipsWrap = document.createElement('div')
    Object.assign(chipsWrap.style, {
      display: 'flex',
      flexWrap: 'wrap',
      gap: '8px',
      paddingTop: '4px',
    })
    for (const suggestion of suggestions) {
      const chip = document.createElement('button')
      chip.type = 'button'
      Object.assign(chip.style, {
        display: 'inline-flex',
        alignItems: 'center',
        gap: '6px',
        padding: '6px 12px',
        borderRadius: 'var(--vx-radius-pill)',
        border: `1px solid var(--vx-border)`,
        backgroundColor: 'var(--vx-surface)',
        color: 'var(--vx-on-surface)',
        fontFamily: 'var(--vx-font-sans)',
        fontSize: '12.5px',
        fontWeight: '500',
        cursor: 'pointer',
        boxShadow: 'var(--vx-shadow-subtle)',
      })
      chip.textContent = suggestion
      chip.addEventListener('click', () => {
        const isVisible = (el: HTMLElement): boolean =>
          el.getClientRects().length > 0 && window.getComputedStyle(el).visibility !== 'hidden'
        const plate = document.querySelector<HTMLElement>(A.composerPlate)
        const scopedRoot: ParentNode = plate || document.querySelector(A.searchForm) || document
        const scopedInputs = Array.from(
          scopedRoot.querySelectorAll<HTMLElement>(A.composerEditable)
        ).filter((el) => !el.closest('[data-vexel-ui]') && isVisible(el))
        const fallbackInputs = Array.from(
          document.querySelectorAll<HTMLElement>(A.composerEditable)
        ).filter((el) => !el.closest('[data-vexel-ui], [role="dialog"]') && isVisible(el))
        const target =
          scopedInputs.slice(-1).find(Boolean) ||
          fallbackInputs.slice(-1).find(Boolean) ||
          document.querySelector<HTMLElement>(A.composerEditable)
        if (target) {
          target.focus()
          if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) {
            target.value = suggestion
            target.dispatchEvent(new Event('input', { bubbles: true }))
          } else {
            target.textContent = suggestion
            target.dispatchEvent(new Event('input', { bubbles: true }))
          }
          notify({ title: t`Follow-up inserted`, kind: 'success' })
        }
      })
      chipsWrap.appendChild(chip)
    }
    card.appendChild(chipsWrap)
  }

  cleanHost.dataset.vexelCleanMarkdown = rawMarkdown
  shadow.appendChild(card)
  // M50 (scope task 3): the follow-up replacement rides the same
  // transactional renderer as the tail render — if building or inserting
  // the clean card throws, the poisoned host is restored and the error
  // propagates to the repair's non-destructive bailout.
  replaceElementTransactionally(host, () => cleanHost)
}

/** M53: per-language toolbar prefs — cache first, storage mirrored async. */
let toolbarPrefsCache: Record<string, CodeToolbarPrefsV1> | null = null

function loadToolbarPrefs(): Record<string, CodeToolbarPrefsV1> {
  if (toolbarPrefsCache) return toolbarPrefsCache
  toolbarPrefsCache = {}
  try {
    void getVexelStores()
      .recents.codeToolbarPrefs.get()
      .then((res) => {
        if (res && res.ok) toolbarPrefsCache = res.value
      })
      .catch(() => undefined)
  } catch {
    // Storage unavailable (tests, restricted profiles): defaults apply.
  }
  return toolbarPrefsCache
}

function saveToolbarPrefs(map: Record<string, CodeToolbarPrefsV1>): void {
  toolbarPrefsCache = map
  try {
    void getVexelStores()
      .recents.codeToolbarPrefs.set(map)
      .then((res) => {
        if (!res.ok) {
          console.warn('[Vexel] code toolbar prefs not persisted:', res.code)
        }
      })
      .catch(() => undefined)
  } catch {
    // Degradation: the in-memory cache stays authoritative this session.
  }
}

function bindNativeCopyOverride(codeCard: Element, notify: NotifyFn): void {
  if (codeCard.getAttribute('data-vexel-copy-bound') === '1') return
  codeCard.setAttribute('data-vexel-copy-bound', '1')
  // M9 (milestones/M9.md): the override used to match the clicked button's
  // localized aria-label text (`copy`/`copier`) — a silent no-op in every
  // other locale (the BUG-08 pattern on a different button). The `copy`
  // event is the locale-neutral seam: any clipboard write originating
  // inside the repaired card (copy control, Ctrl+C) is intercepted. A
  // collapsed selection means a programmatic whole-code copy → replace the
  // payload with the repaired code; a real text selection passes through
  // (the visible text is already the repaired code).
  codeCard.addEventListener('copy', (ev) => {
    const record = repairedCodeByContainer.get(codeCard as HTMLElement)
    if (!record) return
    const selection =
      typeof getSelection === 'function' ? getSelection() : (document.getSelection?.() ?? null)
    if (selection && !selection.isCollapsed) return
    const clipboard = (ev as ClipboardEvent).clipboardData
    if (!clipboard) return
    clipboard.setData('text/plain', record.code)
    ev.preventDefault()
    if (record.status === 'syntax_error') {
      if (record.diagnostic?.line) {
        const errLine = record.diagnostic.line
        notify({ title: t`Copied with unverified syntax (Line ${errLine})`, kind: 'error' })
      } else {
        notify({ title: t`Copied with unverified syntax`, kind: 'error' })
      }
    } else {
      notify({ title: t`Copied repaired & formatted code (${record.engine})`, kind: 'success' })
    }
  })
}

async function repairBrokenSequenceFromCodeCard(
  codeCard: Element,
  notify: NotifyFn
): Promise<void> {
  if (inFlightCards.has(codeCard)) return
  let topo = cardTopologyCache.get(codeCard)
  if (!topo || !topo.pre.isConnected || !topo.codeEl.isConnected) {
    const pre = codeCard.querySelector('pre')
    const codeEl = pre?.querySelector('code')
    if (!pre || !codeEl) return
    let anchorBlock: Element = codeCard
    while (
      !anchorBlock.nextElementSibling &&
      anchorBlock.parentElement &&
      !anchorBlock.parentElement.matches(`${A.turnRoot}, ${A.answerBody}, main, body`) &&
      anchorBlock.parentElement.querySelectorAll('pre code').length === 1
    ) {
      anchorBlock = anchorBlock.parentElement
    }
    const turnRoot = anchorBlock.closest(A.turnRoot) || anchorBlock.parentElement || document.body
    topo = { pre, codeEl, anchorBlock, turnRoot }
    cardTopologyCache.set(codeCard, topo)
  }

  const { pre, codeEl, anchorBlock, turnRoot } = topo
  // BUG-08 (M0.3): "still streaming?" is answered by the locale-independent
  // quiescence tracker — never by reading localized aria-label text
  // (Stop/Arrêter/Interrompre), which made every non-EN/FR locale finalize
  // cards mid-stream.
  // M9 (milestones/M9.md): the per-turn decision is `adapter.turnState()` —
  // completion anchors are authoritative, the adaptive quiescence window and
  // the composer's stop/send affordance (role + position) carry the temporal
  // and structural evidence. "Repair never finalizes a card while its turn
  // is streaming in any locale."
  const turnState =
    getActiveAdapter()?.turnState({
      root: turnRoot as HTMLElement,
      user: null,
      answer: null,
      complete: false,
    }) ?? 'idle'
  const isActivelyStreaming = turnState === 'streaming'
  const hasFollowingZzy = Array.from(
    (turnRoot.parentElement || turnRoot).querySelectorAll(A.followingResponse)
  ).some((zzy) => Boolean(anchorBlock.compareDocumentPosition(zzy) & 4))
  const isTurnFinished =
    !isActivelyStreaming && (turnRoot.getAttribute(A.completeAttr) === 'true' || hasFollowingZzy)

  // M50 loop guard (scope task 4): the card signature now includes CONTENT
  // HASHES (fnv1a) of the code text and of the following siblings, so a
  // same-length mutation still invalidates the card — not just lengths.
  const preSiblings = countFollowingSiblingText(anchorBlock, turnRoot)
  const cardSig = repairSignature({
    codeText: codeEl.textContent || '',
    siblingText: preSiblings.text,
    finished: isTurnFinished,
  })
  if (scannedCardSignatures.get(codeCard) === cardSig) return
  scannedCardSignatures.set(codeCard, cardSig)

  inFlightCards.add(codeCard)
  const repairStartMs = performance.now()
  let plan: RepairPlan | null = null
  try {
    const existingTailEl = codeEl.querySelector<HTMLElement>('[data-vexel-repaired-tail="true"]')
    const previousTail = existingTailEl ? (existingTailEl.textContent || '').replace(/^\n/, '') : ''
    let headCode = ''
    if (existingTailEl) {
      const codeClone = codeEl.cloneNode(true) as HTMLElement
      codeClone.querySelector('[data-vexel-repaired-tail="true"]')?.remove()
      headCode = (codeClone.textContent || '').replace(/\n$/, '')
    } else {
      headCode = (codeEl.textContent || '').replace(/\n$/, '')
    }
    const headerEl =
      (pre.previousElementSibling as HTMLElement | null) ||
      (pre.parentElement && pre.parentElement !== codeCard
        ? (pre.parentElement.previousElementSibling as HTMLElement | null)
        : null)
    const detectedLang = detectSemanticLang(codeEl, headerEl)
    // M50 authoritative path (scope task 2): the payload carrier is read
    // through the M49 response-model seam (`readPayloadCarrier`), card-local
    // scopes exactly like the legacy wiz-comment extractor it replaces —
    // the payload never leaks across cards.
    const carrier =
      readPayloadCarrier(codeCard) ??
      (anchorBlock !== codeCard ? readPayloadCarrier(anchorBlock) : null) ??
      (anchorBlock.parentElement ? readPayloadCarrier(anchorBlock.parentElement) : null)
    const lang = detectedLang || carrier?.lang || ''

    // M50 stage 1 — detect (pure): the verbatim early-bail rule.
    const detect = detectTruncation({
      headCode,
      payloadFullCode: carrier?.code ?? '',
      turnFinished: isTurnFinished,
    })
    if (detect.action === 'none') {
      if (detect.finalize) markCardFinal(codeCard, pre)
      return
    }

    // DOM walk: collect the same candidate node set as before, but classify
    // each node ONCE (the decision table below consumes clean data — no DOM).
    const candidates: Array<{ node: ChildNode; candidate: RepairCandidate }> = []
    const collectSubtreeNode = (node: ChildNode): void => {
      if (node.nodeType === Node.TEXT_NODE) {
        const parentEl = node.parentElement
        if (parentEl && !parentEl.closest(`${A.responseChunk}, [data-vexel-ui], pre, code`)) {
          const txt = (node.textContent || '').replace(/\u00a0/g, ' ').trim()
          if (txt) candidates.push({ node, candidate: { kind: 'text', text: txt } })
        }
        return
      }
      if (!(node instanceof HTMLElement)) return
      if (NON_CODE_ELEMENT_TAGS.has(node.tagName.toUpperCase())) return
      if (node.hasAttribute('data-vexel-ui') || node.closest('[data-vexel-ui]')) return
      if (isGoogleLegalFooterNode(node)) return
      const isResponseChunkBlock =
        node.hasAttribute(A.responseChunkAttr) || node.parentElement === anchorBlock.parentElement
      const isContainer =
        node.querySelector('pre code') !== null &&
        (node.matches(A.codeCardContainer) || isPoisonedMarkdownCodeBlock(node))
      if (!isResponseChunkBlock && !isContainer) {
        for (let child = node.firstChild; child; child = child.nextSibling) {
          collectSubtreeNode(child)
        }
        return
      }
      // Loop-priority classification (verbatim): poisoned → code-sibling → chunk.
      if (!node.contains(anchorBlock) && node.querySelectorAll('pre code').length === 1) {
        if (isPoisonedMarkdownCodeBlock(node)) {
          candidates.push({
            node,
            candidate: {
              kind: 'poisoned',
              text: '',
              poisonedMarkdown: extractRawMarkdownFromPoisonedCard(node),
            },
          })
          return
        }
        const secText = (node.querySelector('pre code')?.textContent || '').replace(/\n$/, '')
        candidates.push({ node, candidate: { kind: 'code-sibling', text: '', secText } })
        return
      }
      if (isResponseChunkBlock) {
        candidates.push({
          node,
          candidate: {
            kind: 'chunk',
            text: extractCleanSiblingCode(node, lang),
            isSemanticHeading: isSemanticHeadingElement(node),
          },
        })
      }
      // Neither branch matches (a multi-code container that is not a chunk):
      // the original loop fell through without acting — emit nothing.
    }

    let walkEl: Element | null = anchorBlock
    while (walkEl && walkEl !== turnRoot) {
      for (let sib = walkEl.nextSibling; sib; sib = sib.nextSibling) {
        collectSubtreeNode(sib)
      }
      walkEl = walkEl.parentElement
    }

    // M50 stages 2+3 — assemble + validate (pure, no DOM): the sibling
    // absorption decision table runs in ./repair/pure over the candidates.
    plan = planRepair({
      headCode,
      previousTail,
      candidates: candidates.map((c) => c.candidate),
      payload: carrier,
      lang,
      reindent: reconstructIndentation,
    })
    const spilledChunks = plan.outcome.chunks
    const poisonedHost =
      plan.poisonedIndex !== null
        ? ((candidates[plan.poisonedIndex]?.node as HTMLElement | undefined) ?? null)
        : null
    const poisonedRawMarkdown =
      plan.poisonedIndex !== null
        ? (candidates[plan.poisonedIndex]?.candidate.poisonedMarkdown ?? '')
        : ''

    if (spilledChunks.length === 0 && !carrier && plan.poisonedIndex === null) {
      // Same finalize invariant as below: only finalize when the assembled
      // code is actually closed. On a re-scan of an already-repaired card whose
      // code is still open (a genuinely truncated file with no closer yet),
      // finalizing here would wrongly freeze a structurally-broken card. Keep
      // it unfinalized so a later streaming wave can extend it.
      if (isTurnFinished && !hasUnclosedCodeDelimiter(headCode)) markCardFinal(codeCard, pre)
      return
    }
    codeCard.setAttribute('data-vexel-repaired', '1')
    const firstLine = (headCode.split('\n').find(() => true) || '').trim()
    const strippedComment = firstLine.replace(/^(?:\/\/|#|\/\*|<!--)\s*(?:file:\s*)?/i, '')
    const candidateToken = strippedComment.split(/\s+/).find(Boolean) || ''
    const filenameHint = /^[a-zA-Z0-9_./-]+\.[a-zA-Z0-9]+$/.test(candidateToken)
      ? candidateToken
      : undefined
    const combinedTailRaw = plan.combinedTailRaw
    // M4 (milestones/M4.md): `repair.autoFormat` gates the formatter
    // round-trip; off means the structural reindentation renders as-is
    // (engine "local", no formatter diagnostics).
    const autoFormat = getSettingsSnapshot().repair.autoFormat
    const { formatted, engine, status, diagnostic, diagnostics } = autoFormat
      ? await formatWithBridge(plan.assembled, lang, filenameHint)
      : {
          formatted: plan.assembled,
          engine: 'local',
          status: 'unavailable' as BridgeFormatStatus,
          diagnostic: undefined,
          diagnostics: undefined,
        }
    const stillUnclosed = hasUnclosedCodeDelimiter(formatted)
    // Finality requires the assembled+formatted code to be closed. A terminal
    // boundary (FollowUp block, legal footer) reached while the code is still
    // open means the spill was truncated at a real boundary but the code itself
    // is incomplete — keep the card unfinalized so a later streaming wave (or a
    // manual re-scan) can extend it, rather than stamping a structurally-broken
    // card as final. (M52: hoisted above the render — the virtualized path
    // renders only for finalized blocks.)
    const isFinalized = plan.outcome.terminal ? !stillUnclosed : isTurnFinished && !stillUnclosed
    const spilledSiblings = plan.outcome.absorbed.map((i) => candidates[i]?.node) as ChildNode[]
    if (spilledSiblings.length > 0) {
      // Transactional DOM mutation (C-1 via ./repair/transaction): capture each
      // sibling's original parent and next-sibling anchor BEFORE removing it, so
      // a failure between removal and tail render can restore the page to its
      // pre-repair state. Removal is deferred until the tail has rendered.
      const removalAnchors = captureRemovals(spilledSiblings)

      // Line-count-safe tail (C-3): the head displayed in <pre> is the ORIGINAL head
      // (spans preserved). Slicing the formatter output at headCode's line count is
      // only correct when the formatter kept the head's line count intact. If the
      // formatter collapsed or expanded the head, the slice would duplicate or drop
      // lines in the visible tail. Detect divergence and, when the formatter
      // restructured, render the entire formatted code into <code> (the
      // "formatter compacts/expands" path) instead of a head+tail split.
      const headLinesCount = headCode.split('\n').length
      const assembledLineCount =
        headLinesCount + (combinedTailRaw ? combinedTailRaw.split('\n').length : 0)
      const formattedLines = formatted.split('\n')
      const formatterRestructured = formattedLines.length !== assembledLineCount
      const formattedTail = formatterRestructured
        ? ''
        : formattedLines.slice(headLinesCount).join('\n')

      try {
        if (!formatterRestructured && formattedTail.trim()) {
          const tailSpan = existingTailEl || document.createElement('span')
          tailSpan.setAttribute('data-vexel-repaired-tail', 'true')
          tailSpan.style.whiteSpace = 'pre'
          renderHighlightedTail(tailSpan, formattedTail, lang)
          if (!existingTailEl) codeEl.appendChild(tailSpan)
        } else {
          // Formatter restructured the head, or the tail is empty after formatting:
          // render the full formatted output so the visible <pre> matches the record.
          codeEl.style.whiteSpace = 'pre'
          // M52: finalized blocks at/over the 2,000-line threshold paint
          // through the virtualized view (first window synchronously, the
          // rest from the worker cache per scroll frame); everything else
          // keeps the full synchronous paint.
          if (isFinalized && countLines(formatted) >= VIRTUALIZE_LINE_THRESHOLD) {
            mountVirtualCodeView(pre, codeEl, formatted, lang, {
              service: getSharedHighlightService(),
              registerOn: codeCard,
            })
          } else {
            renderHighlightedTail(codeEl, formatted, lang, true)
          }
        }
        // Tail rendered successfully — now commit the sibling removals.
        // M180 (milestones/M180.md) scope task 4: "Avoid scroll jumps with
        // anchoring." The commit measures the scroll container before and
        // after and compensates ONCE over the M59 math, keeping the card
        // being repaired at its viewport position when the removals shrank
        // heights above the reading position. A degenerate environment
        // (no scrolling element) degrades to the plain transaction.
        commitRemovalsWithScrollStability(
          removalAnchors,
          documentScrollStabilityPorts(document, codeCard)
        )
      } catch (renderErr) {
        rollbackRemovals(removalAnchors)
        throw renderErr
      }
    }
    // M50 loop guard: the post-repair signature uses the same content-hash
    // shape, so the next scan of the settled card cheaply no-ops.
    const postSiblings = countFollowingSiblingText(anchorBlock, turnRoot)
    scannedCardSignatures.set(
      codeCard,
      repairSignature({
        codeText: codeEl.textContent || '',
        siblingText: postSiblings.text,
        finished: isTurnFinished,
      })
    )
    if (isFinalized) {
      codeCard.setAttribute('data-vexel-repaired-final', '1')
      pre.setAttribute('data-vexel-final-pre', '1')
    }
    // B4: every captured debug report showed `Diagnostics: []` even when the
    // repaired code was structurally unbalanced (delta != 0), because the fallback
    // bridge path carries no diagnostic and the post-repair brace-balance check
    // was never emitted. Synthesize a local `vexel-repair` diagnostic when the
    // formatted output is brace-unbalanced AND the bridge did not already provide
    // one, so the corruption is observable (and surfaces in the debug report)
    // instead of being silently swallowed. This never fires for balanced output.
    const bridgeDiags: BridgeFormatDiagnostic[] = diagnostics ?? (diagnostic ? [diagnostic] : [])
    const localDiagnostics: BridgeFormatDiagnostic[] =
      bridgeDiags.length > 0 ? bridgeDiags : buildLocalRepairDiagnostics(formatted)
    const durationMs = Math.max(1, Math.round(performance.now() - repairStartMs))
    const record: RepairedCodeRecord = {
      code: formatted,
      engine,
      lang,
      durationMs,
      status,
      provenance: plan.path,
      diagnostic: bridgeDiags.length > 0 ? diagnostic : localDiagnostics[0],
      diagnostics: localDiagnostics,
      // M50 debug v2: metadata + code text only — NO retained outerHTML.
      debug: {
        headCode,
        combinedTailRaw,
        finalized: isFinalized,
        capturedAt: Date.now(),
        path: plan.path,
      },
    }
    repairedCodeByContainer.set(codeCard as HTMLElement, record)
    bindNativeCopyOverride(codeCard, notify)
    mountFormatStatusPill(codeCard, pre, headerEl, record, isFinalized)
    // M53: the toolbar rides every repaired card — copy variants read
    // the record's exact code (the M52 exact-source seam), the native
    // copy override stays untouched, wrap/collapse/line numbers persist
    // per language through the M53 store.
    attachCodeToolbar(codeCard, {
      lang,
      path: filenameHint,
      getSource: () => repairedCodeByContainer.get(codeCard as HTMLElement)?.code ?? '',
      getFormatted: record.engine !== 'local' ? () => record.code : undefined,
      loadPrefs: () => loadToolbarPrefs(),
      savePrefs: (map) => saveToolbarPrefs(map),
      // M133: "Turn code blocks into runnable cells" — the Run affordance
      // renders for a language with a planned runtime when the notebook
      // kill switch is on; the click dispatches `vexel-notebook-run` and
      // the notebook panel (its own kill switch re-checked live) opens
      // the cell card. Nothing executes without the panel's plan gate.
      runCell:
        getSettingsSnapshot().features.notebook && detectNotebookRuntime(lang) !== null
          ? () => {
              document.dispatchEvent(
                new CustomEvent('vexel-notebook-run', {
                  detail: {
                    language: lang,
                    code: repairedCodeByContainer.get(codeCard as HTMLElement)?.code ?? '',
                  },
                })
              )
            }
          : undefined,
      // M127: "Save from toolbar" — the exact source bytes ride
      // `snippets.save` (the background re-checks features.snippets and
      // flags duplicates); the result lands in the M33 notification centre.
      saveSnippet: (content, saveLang) => {
        void rpc('snippets.save', {
          content,
          kind: 'code',
          language: saveLang,
          title: undefined,
          tags: undefined,
          sourceUrl: typeof location === 'undefined' ? null : location.href,
          force: undefined,
        }).then((res) => {
          if (!res.ok) {
            notify({ title: t`Snippet save failed`, kind: 'error' })
            return
          }
          if (res.value.duplicateOf !== undefined) {
            notify({ title: t`Duplicate snippet — already stored`, kind: 'warning' })
            return
          }
          notify({ title: t`Snippet saved to the library`, kind: 'success' })
        })
      },
    })
    // M51: parser-backed verification rides after the pill mounts (async,
    // non-blocking; the badge appears only on a positive verdict).
    void verifyAndStampVerifiedBadge(codeCard, record)
    if (poisonedHost && poisonedHost.parentNode && poisonedRawMarkdown.trim()) {
      renderCleanFollowUpCard(poisonedHost, poisonedRawMarkdown, notify)
    }
  } catch (err) {
    // Non-destructive bailout (C-1): never silently swallow a repair failure. A
    // throw here means the repair could not complete; the spilled siblings have
    // already been restored by the transactional tail-render guard above. Log so
    // the failure is observable, and do NOT mark the card repaired (so a later
    // streaming wave can retry once new siblings arrive).
    console.error('[vexel] code-repair failed, bailing out cleanly:', err)
  } finally {
    inFlightCards.delete(codeCard)
    // M50 loop guard bookkeeping (scope task 4): progress — content
    // absorbed, payload path run, or the code grew since the last pass —
    // resets the budget; a no-progress pass consumes one of the
    // MAX_RESCANS_PER_CARD re-scans ("max 3 re-scans per card per stream").
    const postCodeText = codeEl.textContent || ''
    const codeGrew = postCodeText.length > (lastSeenCodeLen.get(codeCard) ?? -1)
    lastSeenCodeLen.set(codeCard, postCodeText.length)
    if (plan && (plan.outcome.chunks.length > 0 || plan.path === 'authoritative')) {
      rescanBudget.reset(codeCard)
    } else if (codeGrew) {
      rescanBudget.reset(codeCard)
    } else {
      rescanBudget.record(codeCard)
    }
    if (codeCard.isConnected && !codeCard.hasAttribute('data-vexel-repaired-final')) {
      const post = countFollowingSiblingText(anchorBlock, turnRoot)
      const postSig = repairSignature({
        codeText: postCodeText,
        siblingText: post.text,
        finished: isTurnFinished,
      })
      if (scannedCardSignatures.get(codeCard) !== postSig && rescanBudget.shouldRescan(codeCard)) {
        window.setTimeout(() => {
          if (codeCard.isConnected && !codeCard.hasAttribute('data-vexel-repaired-final')) {
            void repairBrokenSequenceFromCodeCard(codeCard, notify)
          }
        }, 80)
      }
    }
  }
}
export function scanAndRepairCodeBlocks(
  root: ParentNode,
  notify: NotifyFn,
  scope?: Iterable<Element>
): void {
  const cardSet = new Set<Element>()
  // M10 (milestones/M10.md): with a scope (the hub's dirty turn roots) the
  // scan collects candidates ONLY inside those roots — no full-document
  // sweep per delivery. Without a scope (initial pass, navigation and the
  // sanctioned safety net) the document is scanned once.
  const scopes: Array<ParentNode> = scope ? [...scope] : [root]
  for (const scopeRoot of scopes) {
    for (const codeNode of Array.from(
      scopeRoot.querySelectorAll('pre:not([data-vexel-final-pre]) code')
    )) {
      const cardContainer =
        codeNode.closest(`${A.codeCardContainer}, ${A.responseChunk}`) ||
        codeNode.closest('pre')?.parentElement?.parentElement ||
        codeNode.closest('pre')?.parentElement
      if (cardContainer) cardSet.add(cardContainer)
    }
  }
  const candidates = Array.from(cardSet)

  // Pass 1: repair truncated / broken code cards (which may absorb & clean trailing poisoned FollowUp blocks)
  for (const card of candidates) {
    if (
      !card.isConnected ||
      card.hasAttribute('data-vexel-repaired-final') ||
      inFlightCards.has(card)
    )
      continue
    if (isPoisonedMarkdownCodeBlock(card)) continue
    const cardCodeEl = card.querySelector('pre code')
    if (!cardCodeEl) continue
    // M50 loop guard: a churn-blocked card (budget exhausted, no growth)
    // is skipped until real content arrives.
    if (repairLoopGuardBlocks(card, cardCodeEl.textContent || '')) continue
    void repairBrokenSequenceFromCodeCard(card, notify)
  }

  // Pass 2: clean any standalone poisoned markdown/FollowUp blocks not attached to a preceding code card
  for (const card of candidates) {
    if (
      !card.isConnected ||
      card.hasAttribute('data-vexel-repaired-final') ||
      inFlightCards.has(card)
    )
      continue
    if (!isPoisonedMarkdownCodeBlock(card)) continue
    const outerHost =
      card.parentElement &&
      card.parentElement.children.length === 1 &&
      !card.parentElement.hasAttribute(A.containerIdAttr)
        ? card.parentElement
        : card
    const rawMd = extractRawMarkdownFromPoisonedCard(card)
    if (rawMd.trim()) {
      card.setAttribute('data-vexel-repaired', '1')
      renderCleanFollowUpCard(outerHost, rawMd, notify)
    }
  }
}

export function initCodeRepair(notify: NotifyFn): () => void {
  // M10 (milestones/M10.md): the scan is driven by the observer hub — ONE
  // MutationObserver on the page, dirty turn roots coalesced per frame,
  // scanned scoped to the dirty roots. The 900 ms setInterval (PERF-02),
  // the resource-timing PerformanceObserver regex hack (PERF-03) and the
  // full-document scans are gone.
  const hub = getSharedObserverHub()
  let scanTimer: number | undefined

  const scheduleScan = (delayMs = 180) => {
    if (scanTimer) window.clearTimeout(scanTimer)
    scanTimer = window.setTimeout(() => {
      scanTimer = undefined
      scanAndRepairCodeBlocks(document, notify)
    }, delayMs)
  }

  const scanDirtyRoots = (dirty: Set<Element>): void => {
    scanAndRepairCodeBlocks(document, notify, dirty)
  }
  const unsubHub = hub?.subscribe(
    { priority: 'user-visible', label: 'code-repair' },
    scanDirtyRoots
  )

  // Google's custom render events are ACCELERATORS only (M10): they pull
  // the next hub delivery forward; the observer remains the sole trigger —
  // a hub without pending mutations ignores the hint.
  const onRenderEvent = () => hub?.hint()
  document.addEventListener(A.renderCompleteEvent, onRenderEvent, true)
  document.addEventListener(A.bodyCompleteEvent, onRenderEvent, true)

  // Navigation and visibility are sanctioned catch-up points (M10 risk
  // mitigation): one full scan each, not polling.
  const nav = (window as unknown as { navigation?: EventTarget }).navigation
  const onNavigateSuccess = () => scheduleScan(250)
  if (nav) {
    nav.addEventListener('navigatesuccess', onNavigateSuccess)
  }
  window.addEventListener('popstate', onNavigateSuccess)
  const onVisibilityChange = () => {
    if (document.visibilityState === 'visible') scheduleScan(120)
  }
  document.addEventListener('visibilitychange', onVisibilityChange)
  const onCvStateChange = (ev: Event) => {
    const target = ev.target as HTMLElement | null
    if (target && target.getAttribute(A.scopeIdAttr) === A.scopeIdTurnValue) hub?.hint()
  }
  document.addEventListener('contentvisibilityautostatechange', onCvStateChange, true)

  // Safety net (M10 risk mitigation, quoted): "safety-net full scan on
  // visibilitychange, navigation, and every 10 s only while an unfinalized
  // card exists." A self-rescheduling setTimeout gated on unfinalized
  // cards — never a setInterval, and silent on an idle page.
  const SAFETY_SCAN_MS = 10_000
  const hasUnfinalizedCard = (): boolean =>
    Boolean(document.querySelector('pre:not([data-vexel-final-pre]) code'))
  let safetyTimer: number | undefined
  const scheduleSafetyNet = (): void => {
    safetyTimer = window.setTimeout(() => {
      safetyTimer = undefined
      if (document.visibilityState === 'visible' && hasUnfinalizedCard()) {
        scanAndRepairCodeBlocks(document, notify)
      }
      if (hasUnfinalizedCard()) scheduleSafetyNet()
    }, SAFETY_SCAN_MS)
  }
  scheduleSafetyNet()

  scheduleScan(80)
  // M2 dispose() contract: no orphan timers or observers after invalidation.
  return () => {
    if (scanTimer) window.clearTimeout(scanTimer)
    if (safetyTimer) window.clearTimeout(safetyTimer)
    unsubHub?.()
    document.removeEventListener(A.renderCompleteEvent, onRenderEvent, true)
    document.removeEventListener(A.bodyCompleteEvent, onRenderEvent, true)
    if (nav) nav.removeEventListener('navigatesuccess', onNavigateSuccess)
    window.removeEventListener('popstate', onNavigateSuccess)
    document.removeEventListener('visibilitychange', onVisibilityChange)
    document.removeEventListener('contentvisibilityautostatechange', onCvStateChange, true)
  }
}
