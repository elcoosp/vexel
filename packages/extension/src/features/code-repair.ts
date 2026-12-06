import { adoptVexelTheme } from '@vexel/ui'
import { AI_MODE_ANCHORS as A } from '../adapters/google-ai-mode/selectors.ts'
import { getActiveAdapter } from '../adapters/google-ai-mode/index.ts'
import {
  clearErrorLineHighlight,
  highlightErrorLinesInCodeBlock,
  reconstructStructuralIndentation,
  renderHighlightedTail,
} from './code-highlight'
import type { ToastFn } from './toast'
import { t } from '@lingui/core/macro'
import '../i18n'
import { rpc } from '@vexel/protocol'
import { getSettingsSnapshot } from '../settings/store'
import { createLucideIcon } from './icons'
import { getSharedObserverHub } from './observer-hub'
import { UI_COLORS, UI_FONT_MONO, UI_FONT_SANS, UI_RADII, UI_SHADOWS } from './ui-tokens'

/**
 * M9 (milestones/M9.md): the per-turn streaming decision lives in
 * `adapter.turnState(turn)` (completion anchors → adaptive quiescence →
 * composer affordance). The M0.3 page-level tracker was deleted with the
 * 900 ms interval by M10 — `initCodeRepair` subscribes to the observer hub
 * instead of polling.
 */

const TRUNCATION_MIN_CHARS = 3500
const BT1 = String.fromCharCode(96)

export type BridgeFormatStatus = 'formatted' | 'syntax_error' | 'unavailable' | 'timeout' | 'empty'

export interface BridgeFormatDiagnostic {
  tool: string
  line?: number
  column?: number
  message: string
}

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
  // Debug capture (1-click download): snapshot of the card's outerHTML before
  // and after the repair, plus the head code and assembled tail. Captured for
  // every repaired card so any unhandled case can be inspected and reproduced
  // without re-running the conversation. See downloadRepairDebugBundle().
  debug?: {
    preRepairHtml: string
    postRepairHtml: string
    headCode: string
    combinedTailRaw: string
    finalized: boolean
    capturedAt: number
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

function markCardFinal(codeCard: Element, pre?: Element | null): void {
  codeCard.setAttribute('data-vexel-repaired-final', '1')
  const preEl = pre || codeCard.querySelector('pre')
  if (preEl) preEl.setAttribute('data-vexel-final-pre', '1')
}

/**
 * Count non-Vexel sibling text following `anchorBlock` up to (but not including)
 * `turnRoot`. Walks each ancestor's `nextElementSibling` chain, skipping elements
 * stamped with `data-vexel-ui`. Returns the count of such siblings and their total
 * text length — used to build a stable card signature for incremental re-scan.
 */
function countFollowingSiblingText(
  anchorBlock: Element,
  turnRoot: Element
): { count: number; chars: number } {
  let count = 0
  let chars = 0
  let walk: Element | null = anchorBlock
  while (walk && walk !== turnRoot) {
    for (let s = walk.nextElementSibling; s; s = s.nextElementSibling) {
      if (s.hasAttribute('data-vexel-ui')) continue
      count += 1
      chars += (s.textContent || '').length
    }
    walk = walk.parentElement
  }
  return { count, chars }
}

export function getRepairedCodeForContainer(
  container: HTMLElement
): RepairedCodeRecord | undefined {
  return repairedCodeByContainer.get(container)
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function countBraces(code: string): { open: number; close: number } {
  let open = 0
  let close = 0
  let quote: string | null = null
  for (let i = 0; i < code.length; i++) {
    const ch = code[i]
    if (quote) {
      if (ch === '\\') i++
      else if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') quote = ch
    else if (ch === '{') open++
    else if (ch === '}') close++
  }
  return { open, close }
}

/**
 * Build local `vexel-repair` diagnostics for a repaired code block when the
 * bridge did not provide any (the fallback path). Currently detects a structural
 * brace imbalance — the exact `delta != 0` symptom every captured debug report
 * carried as `Diagnostics: []`. Returns an empty array for balanced code so the
 * debug report stays clean for valid output (zero false positives).
 */
function buildLocalRepairDiagnostics(code: string): BridgeFormatDiagnostic[] {
  const diags: BridgeFormatDiagnostic[] = []
  const { open, close } = countBraces(code)
  const delta = open - close
  if (delta !== 0) {
    diags.push({
      tool: 'vexel-repair',
      message:
        'Repaired code has unbalanced braces ({=' +
        String(open) +
        ', }=' +
        String(close) +
        ', delta=' +
        String(delta) +
        '); the card was likely truncated mid-expression',
    })
  }
  return diags
}

/**
 * Build a self-contained HTML debug report for a repaired card and trigger a
 * 1-click download. The report bundles: repair metadata (engine, status,
 * duration, lang, diagnostics, finalized flag, brace balance of the repaired
 * code), the pre-repair card outerHTML, the post-repair card outerHTML, the
 * extracted head code, and the assembled tail. This lets any unhandled repair
 * case be reproduced and inspected offline without re-running the conversation.
 *
 * Wired to the debug button on the format-status pill (see mountFormatStatusPill).
 */
export function downloadRepairDebugBundle(
  _container: HTMLElement,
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
  const meta = {
    capturedAt: dbg ? new Date(dbg.capturedAt).toISOString() : null,
    engine: record.engine,
    status: record.status,
    durationMs: record.durationMs,
    lang: record.lang,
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
    dbg ? '<h2>Pre-repair card outerHTML</h2><pre>' + escapeHtml(dbg.preRepairHtml) + '</pre>' : '',
    dbg
      ? '<h2>Post-repair card outerHTML</h2><pre>' + escapeHtml(dbg.postRepairHtml) + '</pre>'
      : '',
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

export function hasUnclosedBlockComment(code: string): boolean {
  let inBlock = false
  let inLine = false
  let quote: string | null = null
  for (let i = 0; i < code.length; i++) {
    const ch = code[i]
    const next = code[i + 1]
    if (inLine) {
      if (ch === '\n') inLine = false
      continue
    }
    if (inBlock) {
      if (ch === '*' && next === '/') {
        inBlock = false
        i += 1
      }
      continue
    }
    if (quote) {
      if (ch === '\\') {
        i += 1
        continue
      }
      if (ch === quote) quote = null
      continue
    }
    if (ch === '/' && next === '/') {
      inLine = true
      i += 1
    } else if (ch === '/' && next === '*') {
      inBlock = true
      i += 1
    } else if (ch === '"' || ch === "'" || ch === String.fromCharCode(96)) {
      quote = ch
    }
  }
  return inBlock
}

export function hasUnclosedCodeDelimiter(code: string): boolean {
  // Find every heredoc opener (`<< 'EOF'`, `<<-EOF`, `<<"X"` …). For each, decide
  // whether its body is closed by a later line equal to the marker. A body that
  // never closes makes the whole block open (return true). A body that DOES close
  // is string-literal content: braces/brackets/quotes inside it must NOT be
  // counted as code structure by the scan below. We record the [start, end) index
  // range of every closed heredoc body and skip those ranges while scanning.
  //
  // This is the root fix for the false-positive where a closed bash heredoc whose
  // body contained unbalanced braces (an HTML/SVG/CSS/JSON sheet) was mis-flagged
  // "still open" — which then cascaded into prose absorption, separate-card
  // merging and runaway indentation (see repair-debug reports 18-35 / 18-37).
  const heredocOpenRe = /<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/g
  const closedHeredocRanges: Array<[number, number]> = []
  for (const m of code.matchAll(heredocOpenRe)) {
    const marker = m[2]
    if (!marker) continue
    const bodyStart = (m.index ?? 0) + m[0].length
    // The closer is a line whose entire content is the marker (optionally indented
    // for `<<-`), mirroring the original closedRe semantics.
    const closerRe = new RegExp('(?:^|\\n)(\\s*)(' + marker + ')(\\s*)(?:\\n|$)')
    const closerMatch = closerRe.exec(code.slice(bodyStart))
    if (!closerMatch) return true // marker never closes -> genuinely open
    const bodyEnd = bodyStart + closerMatch.index + closerMatch[0].length
    closedHeredocRanges.push([bodyStart, bodyEnd])
  }

  const inClosedHeredoc = (i: number): boolean => {
    for (const [s, e] of closedHeredocRanges) {
      if (i >= s && i < e) return true
    }
    return false
  }

  let braceBalance = 0
  let quote: '"' | "'" | '`' | '"""' | "'''" | null = null
  let rawRustHashes = -1
  let inLineComment = false
  let inBlockComment = false

  for (let i = 0; i < code.length; i++) {
    const ch = code[i]
    const next = code[i + 1]

    // A closed heredoc body is opaque string content: skip every structural
    // character (quotes, comments, braces) inside it. Only the closing-marker
    // line itself is meaningful, and it has already been accounted for above.
    if (inClosedHeredoc(i)) continue

    if (inLineComment) {
      if (ch === '\n') inLineComment = false
      continue
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false
        i += 1
      }
      continue
    }
    if (rawRustHashes >= 0) {
      if (ch === '"') {
        let hashes = 0
        while (code[i + 1 + hashes] === '#') hashes += 1
        if (hashes >= rawRustHashes) {
          i += rawRustHashes
          rawRustHashes = -1
        }
      }
      continue
    }
    if (quote) {
      if (quote === '"""' || quote === "'''") {
        if (code.slice(i, i + 3) === quote) {
          quote = null
          i += 2
        }
        continue
      }
      if (ch === '\\' && quote !== '`') {
        i += 1
        continue
      }
      if (ch === quote) quote = null
      continue
    }

    if (ch === '/' && next === '/') {
      inLineComment = true
      i += 1
      continue
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true
      i += 1
      continue
    }
    if (ch === '#' && (i === 0 || /\s/.test(code[i - 1]))) {
      inLineComment = true
      continue
    }
    if (
      (ch === 'r' || (ch === 'b' && next === 'r')) &&
      (i === 0 || !/[a-zA-Z0-9_]/.test(code[i - 1]))
    ) {
      let scan = ch === 'b' ? i + 2 : i + 1
      let hashes = 0
      while (code[scan] === '#') {
        hashes += 1
        scan += 1
      }
      if (code[scan] === '"') {
        rawRustHashes = hashes
        i = scan
        continue
      }
    }
    if (code.slice(i, i + 3) === '"""') {
      quote = '"""'
      i += 2
      continue
    }
    if (code.slice(i, i + 3) === "'''") {
      quote = "'''"
      i += 2
      continue
    }
    if (ch === '`') {
      quote = '`'
      continue
    }
    if (ch === '"') {
      quote = '"'
      continue
    }
    if (ch === "'") {
      const nextNl = code.indexOf('\n', i + 1)
      const restOfLine = code.slice(i + 1, nextNl === -1 ? code.length : nextNl)
      if (/^[a-zA-Z_][a-zA-Z0-9_]*\b/.test(restOfLine) && !restOfLine.includes("'")) {
        continue
      }
      quote = "'"
      continue
    }
    if (ch === '{' || ch === '[') braceBalance += 1
    else if (ch === '}' || ch === ']') braceBalance -= 1
  }

  if (inBlockComment || rawRustHashes >= 0 || quote === '"""' || quote === "'''" || quote === '`')
    return true
  if (braceBalance >= 1) return true

  const nonEmptyLines = code
    .split('\n')
    .map((l) => l.replace(/#.*$/, '').trimEnd())
    .filter((l) => l.trim().length > 0)
  const lastCodeLine = nonEmptyLines[nonEmptyLines.length - 1] || ''
  if (
    /[,]\s*$/.test(lastCodeLine) ||
    /^\s*(?:async\s+def|def|class|if|elif|else|for|while|try|except|finally|with|match|case)\b.*:\s*$/.test(
      lastCodeLine
    )
  ) {
    return true
  }

  return false
}

/**
 * Reports whether `code` ends inside a genuinely-open STRING-LIKE delimiter: an
 * unclosed single/double/triple quote, a template-literal backtick, a Rust raw
 * string, an open block comment, or an unclosed heredoc body.
 *
 * Unlike {@link hasUnclosedCodeDelimiter} this deliberately does NOT treat a bare
 * unbalanced `{`/`[`/`(` (or a trailing comma / `def:` line) as "open". A truncated
 * brace-delimited expression such as `{paretoPoints.length > 0 ? (` leaves braces
 * unbalanced, but no string literal is open — so prose appearing after it is a
 * sibling boundary, NOT the content of an open string. Using the coarse
 * `hasUnclosedCodeDelimiter` for the prose-absorption guard force-absorbed such
 * prose as code (repair-debug ts 12-56 / 13-57 / tsx 12-53 / 12-58, all delta=1).
 *
 * The absorption loop uses this to decide whether prose may be the content of an
 * open span (only true when a string-like delimiter is actually open) versus a
 * real sibling boundary.
 */
export function hasOpenStringOrCommentDelimiter(code: string): boolean {
  const heredocOpenRe = /<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/g
  for (const m of code.matchAll(heredocOpenRe)) {
    const marker = m[2]
    if (!marker) continue
    const bodyStart = (m.index ?? 0) + m[0].length
    const closerRe = new RegExp('(?:^|\\n)\\s*' + marker + '\\s*(?:\\n|$)')
    if (!closerRe.test(code.slice(bodyStart))) return true
  }

  let quote: '"' | "'" | '`' | '"""' | "'''" | null = null
  let rawRustHashes = -1
  let inLineComment = false
  let inBlockComment = false

  // Closed heredoc bodies are opaque string content: skip them so a `{` inside an
  // HTML/JSON heredoc body is not mistaken for code structure.
  const closedHeredocRanges: Array<[number, number]> = []
  for (const m of code.matchAll(heredocOpenRe)) {
    const marker = m[2]
    if (!marker) continue
    const bodyStart = (m.index ?? 0) + m[0].length
    const closerRe = new RegExp('(?:^|\\n)(\\s*)(' + marker + ')(\\s*)(?:\\n|$)')
    const closerMatch = closerRe.exec(code.slice(bodyStart))
    if (!closerMatch) continue
    closedHeredocRanges.push([bodyStart, bodyStart + closerMatch.index + closerMatch[0].length])
  }
  const inClosedHeredoc = (i: number): boolean => {
    for (const [s, e] of closedHeredocRanges) {
      if (i >= s && i < e) return true
    }
    return false
  }

  for (let i = 0; i < code.length; i++) {
    if (inClosedHeredoc(i)) continue
    const ch = code[i]
    const next = code[i + 1]
    if (inLineComment) {
      if (ch === '\n') inLineComment = false
      continue
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false
        i += 1
      }
      continue
    }
    if (rawRustHashes >= 0) {
      if (ch === '"') {
        let hashes = 0
        while (code[i + 1 + hashes] === '#') hashes += 1
        if (hashes >= rawRustHashes) {
          i += rawRustHashes
          rawRustHashes = -1
        }
      }
      continue
    }
    if (quote) {
      if (quote === '"""' || quote === "'''") {
        if (code.slice(i, i + 3) === quote) {
          quote = null
          i += 2
        }
        continue
      }
      if (ch === '\\' && quote !== '`') {
        i += 1
        continue
      }
      if (ch === quote) quote = null
      continue
    }
    if (ch === '/' && next === '/') {
      inLineComment = true
      i += 1
      continue
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true
      i += 1
      continue
    }
    if (ch === '#' && (i === 0 || /\s/.test(code[i - 1]))) {
      inLineComment = true
      continue
    }
    if (
      (ch === 'r' || (ch === 'b' && next === 'r')) &&
      (i === 0 || !/[a-zA-Z0-9_]/.test(code[i - 1]))
    ) {
      let scan = ch === 'b' ? i + 2 : i + 1
      let hashes = 0
      while (code[scan] === '#') {
        hashes += 1
        scan += 1
      }
      if (code[scan] === '"') {
        rawRustHashes = hashes
        i = scan
        continue
      }
    }
    if (code.slice(i, i + 3) === '"""') {
      quote = '"""'
      i += 2
      continue
    }
    if (code.slice(i, i + 3) === "'''") {
      quote = "'''"
      i += 2
      continue
    }
    if (ch === '`') {
      quote = '`'
      continue
    }
    if (ch === '"') {
      quote = '"'
      continue
    }
    if (ch === "'") {
      const nextNl = code.indexOf('\n', i + 1)
      const restOfLine = code.slice(i + 1, nextNl === -1 ? code.length : nextNl)
      if (/^[a-zA-Z_][a-zA-Z0-9_]*\b/.test(restOfLine) && !restOfLine.includes("'")) {
        continue
      }
      quote = "'"
      continue
    }
  }

  return inBlockComment || rawRustHashes >= 0 || quote !== null
}

export function looksLikeCodeFragment(text: string): boolean {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  if (lines.length === 0) return false
  if (
    /^(?:@[a-zA-Z_][a-zA-Z0-9_.]*|#\[(?:cfg|derive|allow|test|tokio|async_trait)|#(?:include|define|ifdef|ifndef|pragma)\b|(?:pub(?:\s*\([^)]*\))?\s+|public\s+|private\s+|protected\s+|internal\s+|final\s+|sealed\s+|abstract\s+|open\s+|override\s+|static\s+|async\s+|unsafe\s+|extern\s+(?:"[^"]*"\s+)?)*(?:fn|struct|enum|trait|impl|mod|type|const|static|macro_rules!|function|class|data\s+class|interface|protocol|extension|actor|object|namespace|template\s*<|typedef|export|import|from\s+\S+\s+import|def|func|package|CREATE\s+(?:OR\s+REPLACE\s+)?(?:TABLE|VIEW|FUNCTION|PROCEDURE|INDEX|TRIGGER)|SELECT|INSERT\s+INTO|UPDATE|DELETE\s+FROM|ALTER\s+TABLE)\b)/.test(
      lines[0]
    ) ||
    /^(?:"""|'''|r#*["']|`|EOF)\s*(?:;|\)|\]|\})?\s*$/.test(lines[lines.length - 1])
  ) {
    return true
  }
  let hits = 0
  let codeLines = 0
  let commentLines = 0
  for (const line of lines) {
    if (/^(?:\/\/|#|\/\*|\*(?:\/|$|\s)|--(?:\s|$))/.test(line)) {
      commentLines += 1
      continue
    }
    codeLines += 1
    if (
      /^(?:if|elif|else|fi|then|for|while|do|done|case|esac|switch|return|const|let|var|function|async|await|class|interface|type|enum|export|import|from|try|catch|finally|throw|new|readonly|public|private|protected|static|abstract|override|declare|namespace|module|this\.|self\.|def|assert|print|raise|yield|del|pass|break|continue|global|nonlocal|fn|pub|struct|impl|match|func|package|WITH|SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|BEGIN|COMMIT|ROLLBACK|DECLARE|RETURN|RETURNS|FROM|WHERE|JOIN|LEFT|RIGHT|INNER|OUTER|GROUP|ORDER|HAVING|LIMIT|VALUES|RETURNING|PARTITION|ROWS|RANGE|UNION|EXCEPT|INTERSECT|CASE|WHEN|THEN|END|set|unset|source|sudo|cd|mkdir|cp|mv|rm|chmod|chown|touch|ln|echo|printf|cat|grep|rg|sed|awk|find|xargs|curl|wget|git|cargo|rustc|rustup|pnpm|npm|yarn|npx|node|deno|bun|python3?|pip|uv|go|make|cmake|docker|kubectl|codesign|launchctl)\b/.test(
        line
      ) ||
      /^(?:--|\/\*)/.test(line) ||
      /^!\s*[a-zA-Z0-9_./-]+/.test(line) ||
      /^\(\s*\d+\s*,/.test(line) ||
      /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?\s+(?:TRACE|DEBUG|INFO|WARN|WARNING|ERROR|FATAL)\b/.test(
        line
      ) ||
      /[{};=]$/.test(line) ||
      line.endsWith(';') ||
      /^[\])}][;,]?$/.test(line) ||
      /^['"][^'"\n]*['"]\s*[,)\]]*$/.test(line) ||
      /^[a-zA-Z_$][a-zA-Z0-9_$.]*\s*\(/.test(line) ||
      /^[a-zA-Z_$][a-zA-Z0-9_$?]*\s*:\s*\S+/.test(line) ||
      /^@[a-zA-Z_][a-zA-Z0-9_.]*/.test(line) ||
      /^[a-zA-Z_][a-zA-Z0-9_.,[\]]*\s*(?:\+=|-=|\*=|\/=|=)\s*[^=]/.test(line)
    ) {
      hits += 1
    }
  }
  if (codeLines === 0) return commentLines > 0
  if (lines.length === 1 && /:\s*$/.test(lines[0])) {
    // A single-line "label:" is ambiguous. Accept it as code when it carries any
    // code signal already detected by the hits metric (an ISO-8601 log line, a
    // keyword, a function call, an assignment, etc.) or when it is a real Python
    // compound-statement header (else:/except:/finally:/elif x:/case x:). Only
    // reject the pure "YAML key" / capitalized prose lead-in with no code signal.
    const isCompoundHeader = /^\s*(?:elif\b|else\b|except\b|finally\b|case\b)[^:]*:\s*$/.test(
      lines[0]
    )
    return isCompoundHeader || hits > 0
  }
  return hits / codeLines >= 0.45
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
const LATIN_VOWELS = /[aeiouyàâäãéèêëíìîïóòôõùúûüÿæœAEIOUYÀÂÄÃÉÈÊËÍÌÎÏÓÒÔÕÙÚÛÜŸÆŒ]/
const LATIN_LETTER = /[a-zA-Z\u00C0-\u024F]/

function looksLikeWrittenLanguage(candidate: string): boolean {
  for (const ch of candidate) {
    const cp = ch.codePointAt(0) ?? 0
    if (cp < 0x0250) continue // Latin-1/Latin Extended/IPA/diacritics
    if ((cp >= 0x2000 && cp <= 0x206f) || (cp >= 0x00a0 && cp <= 0x00bf)) continue
    // general punctuation (dashes, quotes, ellipsis) and Latin punctuation
    if (cp >= 0x0370) return true // Greek/Cyrillic/Hebrew/Arabic/Indic/Thai/CJK/Hangul/Kana and beyond
    // 0x0250–0x036F (IPA extensions, combining marks): stays Latin-script
  }
  let letters = 0
  let vowels = 0
  for (const ch of candidate) {
    if (LATIN_LETTER.test(ch)) {
      letters++
      if (LATIN_VOWELS.test(ch)) vowels++
    }
  }
  if (letters < 6) return false
  const share = vowels / letters
  return share >= 0.15 && share <= 0.85
}

export function isNaturalLanguageProseBlock(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed) return false
  const openFollowUp = String.fromCharCode(60) + 'FollowUp>'
  if (trimmed.includes(openFollowUp)) return true
  if (/^(?:--|–|—|\/\/|\/\*|#)/.test(trimmed)) return false
  const firstLine = (trimmed.split(/\r?\n/).find((l) => l.trim().length > 0) || '').trim()
  if (!firstLine) return false
  if (
    /^(?:[{}()[\];#<>/\\$@]|import\b|from\b|export\b|const\b|let\b|var\b|function\b|def\b|class\b|for\b|while\b|if\b|elif\b|else\b|return\b|cat\b|pnpm\b|npm\b|yarn\b|node\b|python3?\b|git\b|cd\b|rm\b|mkdir\b|EOF\b|["'`])/.test(
      firstLine
    )
  ) {
    return false
  }
  const words = firstLine.split(/\s+/).filter(Boolean)
  if (words.length < 4) return false
  // Strip inline code spans / paths before trigram natural-language detection
  const proseCandidate = firstLine
    .replace(/`[^`]+`/g, ' ')
    .replace(/(?:\.?\/)?[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_./-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const isNaturalLang =
    proseCandidate.length >= 18 ? looksLikeWrittenLanguage(proseCandidate) : false
  const startsCapitalizedSentence = /^[A-ZÀÂÄÉÈÊËÎÏÔÖÙÛÜÇ][a-zàâäéèêëîïôöùûüç]+/.test(firstLine)
  const isLeadInColonSentence =
    startsCapitalizedSentence &&
    words.length >= 3 &&
    firstLine.endsWith(':') &&
    !/[={};()]/.test(firstLine)
  return (
    isLeadInColonSentence || (startsCapitalizedSentence && (isNaturalLang || words.length >= 6))
  )
}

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
            bg: UI_COLORS.successSoft,
            border: UI_COLORS.successBorder,
            text: UI_COLORS.success,
            icon: 'check' as const,
            title: t`Reassembled and verified with ${engineLabel} (${durationMs} ms)`,
          }
        : {
            bg: UI_COLORS.primarySoft,
            border: UI_COLORS.primaryBorder,
            text: UI_COLORS.primaryText,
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
    borderRadius: UI_RADII.pill,
    backgroundColor: palette.bg,
    border: '1px solid ' + palette.border,
    color: palette.text,
    fontFamily: UI_FONT_SANS,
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
  // the repair metadata + pre/post-repair card HTML so unhandled cases can be
  // reproduced offline. Always shown on repaired cards (cheap, client-side Blob).
  const dbgBtn = document.createElement('button')
  dbgBtn.type = 'button'
  dbgBtn.title = t({ message: 'Download repair debug bundle (metadata + pre/post HTML)' })
  Object.assign(dbgBtn.style, {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    height: '22px',
    width: '22px',
    padding: '0',
    marginLeft: '4px',
    borderRadius: UI_RADII.pill,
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
      borderRadius: UI_RADII.row,
      backgroundColor: UI_COLORS.surface,
      border: '1px solid #fde293',
      boxShadow: UI_SHADOWS.floating,
      color: UI_COLORS.text,
      fontFamily: UI_FONT_SANS,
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
          borderRadius: UI_RADII.chip,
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
            borderRadius: UI_RADII.chip,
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
          borderRadius: UI_RADII.chip,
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
        borderRadius: UI_RADII.chip,
        backgroundColor: UI_COLORS.surfaceSubtle,
        border: '1px solid ' + UI_COLORS.borderSubtle,
        fontFamily: UI_FONT_MONO,
        fontSize: '11px',
        lineHeight: '1.4',
        color: UI_COLORS.textSecondary,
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
          borderTop: '1px solid ' + UI_COLORS.borderSubtle,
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
            borderRadius: UI_RADII.chip,
            border: selected ? '1px solid #fde293' : '1px solid transparent',
            backgroundColor: selected ? '#fef7e0' : 'transparent',
            color: selected ? '#804600' : UI_COLORS.textSecondary,
            fontFamily: UI_FONT_SANS,
            fontSize: '11px',
            cursor: 'pointer',
          })

          const badge = document.createElement('span')
          Object.assign(badge.style, {
            fontFamily: UI_FONT_MONO,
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

function renderCleanFollowUpCard(host: Element, rawMarkdown: string, showToast: ToastFn): void {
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
    borderRadius: UI_RADII.card,
    backgroundColor: UI_COLORS.surfaceSubtle,
    border: `1px solid ${UI_COLORS.borderSubtle}`,
    color: UI_COLORS.text,
    fontFamily: UI_FONT_SANS,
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
          fontFamily: UI_FONT_MONO,
          fontSize: '12.5px',
          padding: '1px 5px',
          borderRadius: '4px',
          backgroundColor: UI_COLORS.surfaceHover,
          border: `1px solid ${UI_COLORS.borderSubtle}`,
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
        color: UI_COLORS.text,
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
      color: UI_COLORS.text,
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
        borderRadius: UI_RADII.pill,
        border: `1px solid ${UI_COLORS.border}`,
        backgroundColor: UI_COLORS.surface,
        color: UI_COLORS.text,
        fontFamily: UI_FONT_SANS,
        fontSize: '12.5px',
        fontWeight: '500',
        cursor: 'pointer',
        boxShadow: UI_SHADOWS.subtle,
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
          showToast(t`Follow-up inserted`, { kind: 'success' })
        }
      })
      chipsWrap.appendChild(chip)
    }
    card.appendChild(chipsWrap)
  }

  cleanHost.dataset.vexelCleanMarkdown = rawMarkdown
  shadow.appendChild(card)
  host.replaceWith(cleanHost)
}

function bindNativeCopyOverride(codeCard: Element, showToast: ToastFn): void {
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
        showToast(t`Copied with unverified syntax (Line ${errLine})`, { kind: 'error' })
      } else {
        showToast(t`Copied with unverified syntax`, { kind: 'error' })
      }
    } else {
      showToast(t`Copied repaired & formatted code (${record.engine})`, { kind: 'success' })
    }
  })
}

function extractWizFullCodeFromCard(
  codeCard: Element,
  anchorBlock: Element
): { lang: string; fullCode: string } | null {
  const roots: Element[] = [codeCard]
  if (anchorBlock !== codeCard) roots.push(anchorBlock)
  if (anchorBlock.parentElement) roots.push(anchorBlock.parentElement)
  const visit = (node: Node): { lang: string; fullCode: string } | null => {
    if (node.nodeType === 8) {
      const val = node.nodeValue || ''
      if (val.startsWith(A.wizCodeMarker)) {
        try {
          const parsed = JSON.parse(val.slice(A.wizCodeMarker.slice(0, -2).length))
          const first = Array.isArray(parsed) ? parsed.find(Array.isArray) : null
          const lang = typeof first?.[0] === 'string' ? first[0].toLowerCase() : ''
          const fullCode = typeof first?.[1] === 'string' ? first[1] : ''
          if (fullCode.length > 0) return { lang, fullCode }
        } catch {
          // PAT-04 (M5): a malformed embedded payload comment is not code —
          // the walker treats it as absent and scans the tree normally.
        }
      }
      return null
    }
    for (let child = node.firstChild; child; child = child.nextSibling) {
      const found = visit(child)
      if (found) return found
    }
    return null
  }
  for (const root of roots) {
    const found = visit(root)
    if (found) return found
  }
  return null
}

async function repairBrokenSequenceFromCodeCard(
  codeCard: Element,
  showToast: ToastFn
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

  const rawCodeLen = (codeEl.textContent || '').length
  const { count: followingSibCount, chars: followingSibChars } = countFollowingSiblingText(
    anchorBlock,
    turnRoot
  )
  const cardSig =
    rawCodeLen +
    '|' +
    followingSibCount +
    ':' +
    followingSibChars +
    '|' +
    (isTurnFinished ? '1' : '0')
  if (scannedCardSignatures.get(codeCard) === cardSig) return
  scannedCardSignatures.set(codeCard, cardSig)

  inFlightCards.add(codeCard)
  const repairStartMs = performance.now()
  // Debug capture (1-click download): snapshot the card's outerHTML before any
  // repair mutation so unhandled cases can be reproduced. Cloning outerHTML of a
  // single card is O(card size) and only happens once per repair.
  const preRepairHtml = codeCard.outerHTML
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
    const wizPayload = extractWizFullCodeFromCard(codeCard, anchorBlock)
    const lang = detectedLang || wizPayload?.lang || ''
    const wizFullCode =
      wizPayload && wizPayload.fullCode.length > headCode.length + 12
        ? wizPayload.fullCode.replace(/\n$/, '')
        : ''
    const expectedSpillChars = wizFullCode ? Math.max(0, wizFullCode.length - headCode.length) : 0

    if (
      !wizFullCode &&
      headCode.length < TRUNCATION_MIN_CHARS &&
      !hasUnclosedCodeDelimiter(headCode)
    ) {
      if (isTurnFinished) markCardFinal(codeCard, pre)
      return
    }

    const spilledSiblings: ChildNode[] = []
    const spilledChunks: string[] = []
    let reachedTerminalBoundary = false
    let poisonedHost: HTMLElement | null = null
    let poisonedRawMarkdown = ''

    const candidateNodes: ChildNode[] = []
    const collectSubtreeNode = (node: ChildNode): void => {
      if (node.nodeType === Node.TEXT_NODE) {
        const parentEl = node.parentElement
        if (parentEl && !parentEl.closest(`${A.responseChunk}, [data-vexel-ui], pre, code`)) {
          const txt = (node.textContent || '').replace(/\u00a0/g, ' ').trim()
          if (txt) candidateNodes.push(node)
        }
        return
      }
      if (!(node instanceof HTMLElement)) return
      if (NON_CODE_ELEMENT_TAGS.has(node.tagName.toUpperCase())) return
      if (node.hasAttribute('data-vexel-ui') || isGoogleLegalFooterNode(node)) return
      const isResponseChunkBlock =
        node.hasAttribute(A.responseChunkAttr) || node.parentElement === anchorBlock.parentElement
      if (
        isResponseChunkBlock ||
        (node.querySelector('pre code') !== null &&
          (node.matches(A.codeCardContainer) || isPoisonedMarkdownCodeBlock(node)))
      ) {
        candidateNodes.push(node)
        return
      }
      for (let child = node.firstChild; child; child = child.nextSibling) {
        collectSubtreeNode(child)
      }
    }

    let walkEl: Element | null = anchorBlock
    while (walkEl && walkEl !== turnRoot) {
      for (let sib = walkEl.nextSibling; sib; sib = sib.nextSibling) {
        collectSubtreeNode(sib)
      }
      walkEl = walkEl.parentElement
    }

    let absorbedChars = previousTail.length

    for (const node of candidateNodes) {
      const withinWizBudget = expectedSpillChars > 0 && absorbedChars < expectedSpillChars + 64
      if (node.nodeType === Node.TEXT_NODE) {
        const rawTextNode = (node.textContent || '').replace(/\u00a0/g, ' ').trim()
        if (!rawTextNode) continue
        const assembledSoFar = [headCode, previousTail, ...spilledChunks].filter(Boolean).join('\n')
        // A prose break must not fire while a STRING-LIKE delimiter is open: the
        // prose is then the content of the open string/template literal/heredoc
        // (e.g. French email greetings inside `return html\`…Bonjour ${…}`), not a
        // sibling boundary. But a bare unbalanced brace (a truncated expression
        // like `{paretoPoints.length > 0 ? (`) is NOT an open string — prose after
        // it is a sibling boundary and must break, otherwise it is force-absorbed
        // as code and leaves the repaired code structurally unbalanced
        // (repair-debug ts 12-56 / 13-57 / tsx 12-53 / 12-58, all delta=1).
        const stringLikeOpen = hasOpenStringOrCommentDelimiter(assembledSoFar)
        if (isNaturalLanguageProseBlock(rawTextNode) && !stringLikeOpen) {
          break
        }
        if (withinWizBudget || stringLikeOpen || looksLikeCodeFragment(rawTextNode)) {
          spilledSiblings.push(node)
          spilledChunks.push(rawTextNode)
          absorbedChars += rawTextNode.length + 1
        } else {
          break
        }
        continue
      }

      if (!(node instanceof HTMLElement)) continue
      if (node.closest('[data-vexel-ui]')) continue

      if (!node.contains(anchorBlock) && node.querySelectorAll('pre code').length === 1) {
        if (isPoisonedMarkdownCodeBlock(node)) {
          poisonedHost = node
          poisonedRawMarkdown = extractRawMarkdownFromPoisonedCard(node)
          reachedTerminalBoundary = true
          break
        }
        const assembledSoFar = [headCode, previousTail, ...spilledChunks].filter(Boolean).join('\n')
        const secPre = node.querySelector('pre code')
        const secText = (secPre?.textContent || '').replace(/\n$/, '')
        if (
          (spilledChunks.length > 0 || hasUnclosedCodeDelimiter(assembledSoFar)) &&
          secText.trim().length > 0
        ) {
          spilledSiblings.push(node)
          spilledChunks.push(secText)
          continue
        }
        break
      }

      if (
        node.hasAttribute(A.responseChunkAttr) ||
        node.parentElement === anchorBlock.parentElement
      ) {
        if (isGoogleLegalFooterNode(node)) {
          reachedTerminalBoundary = true
          break
        }
        const cleaned = extractCleanSiblingCode(node, lang)
        if (!cleaned) continue
        const assembledSoFar = [headCode, previousTail, ...spilledChunks].filter(Boolean).join('\n')
        const stillOpen = hasUnclosedCodeDelimiter(assembledSoFar)
        const stringLikeOpen = hasOpenStringOrCommentDelimiter(assembledSoFar)
        if ((stillOpen || withinWizBudget) && isSemanticHeadingElement(node)) {
          spilledSiblings.push(node)
          spilledChunks.push(`# ${cleaned}`)
          absorbedChars += cleaned.length + 3
          continue
        }
        const isNaturalIntroColon =
          /^[A-ZÀÂÄÉÈÊËÎÏÔÖÙÛÜÇ][a-zàâäéèêëîïôöùûüç]+(?:\s+[a-zàâäéèêëîïôöùûüçA-Z0-9_-]+){2,}:$/.test(
            cleaned
          )
        const inOpenBlockComment = hasUnclosedBlockComment(assembledSoFar)
        const hasFollowUpTag = cleaned.includes(String.fromCharCode(60) + 'FollowUp>')
        const isProse =
          !hasFollowUpTag && inOpenBlockComment ? false : isNaturalLanguageProseBlock(cleaned)

        // Same invariant as the text branch: a prose break is only a terminal
        // boundary when NO string-like delimiter is open. A bare unbalanced brace
        // (truncated expression) is not an open string, so prose after it is a
        // real sibling boundary and must terminate the spill rather than be
        // force-absorbed as code (B2: ts/tsx delta=1 reports).
        if (
          (isProse || (!withinWizBudget && !inOpenBlockComment && isNaturalIntroColon)) &&
          !stringLikeOpen
        ) {
          reachedTerminalBoundary = true
          break
        }
        if (
          !withinWizBudget &&
          !stringLikeOpen &&
          spilledChunks.length === 0 &&
          /^[A-ZÀÂÄÉÈÊËÎÏÔÖÙÛÜÇ][a-zàâäéèêëîïôöùûüç]+(?:\s+[a-zàâäéèêëîïôöùûüçA-Z0-9_-]+){2,}:$/.test(
            cleaned
          )
        ) {
          break
        }
        const looksLike = looksLikeCodeFragment(cleaned)

        if (withinWizBudget || stringLikeOpen || looksLike) {
          spilledSiblings.push(node)
          spilledChunks.push(cleaned)
          absorbedChars += cleaned.length + 1
        } else {
          break
        }
      }
    }
    if (spilledChunks.length === 0 && !wizFullCode && !poisonedHost) {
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
    const combinedTailRaw = [previousTail, ...spilledChunks].filter(Boolean).join('\n')
    const domAssembled =
      combinedTailRaw.length > 0
        ? reconstructIndentation(headCode, combinedTailRaw, lang)
        : headCode
    const reindented =
      wizFullCode && wizFullCode.length >= domAssembled.length ? wizFullCode : domAssembled
    // M4 (milestones/M4.md): `repair.autoFormat` gates the formatter
    // round-trip; off means the structural reindentation renders as-is
    // (engine "local", no formatter diagnostics).
    const autoFormat = getSettingsSnapshot().repair.autoFormat
    const { formatted, engine, status, diagnostic, diagnostics } = autoFormat
      ? await formatWithBridge(reindented, lang, filenameHint)
      : {
          formatted: reindented,
          engine: 'local',
          status: 'unavailable' as BridgeFormatStatus,
          diagnostic: undefined,
          diagnostics: undefined,
        }
    if (spilledSiblings.length > 0) {
      // Transactional DOM mutation (C-1): capture each sibling's original parent and
      // next-sibling anchor BEFORE removing it, so a failure between removal and
      // tail render can restore the page to its pre-repair state instead of leaving
      // deleted siblings and no rendered tail. Removal is deferred until the tail
      // has actually been rendered into the DOM.
      const removalAnchors: { node: ChildNode; parent: Node | null; next: ChildNode | null }[] =
        spilledSiblings.map((sib) => ({
          node: sib,
          parent: sib.parentNode,
          next: sib.nextSibling,
        }))

      const restoreSpilledSiblings = () => {
        for (const { node, parent, next } of removalAnchors) {
          if (parent && !node.isConnected) parent.insertBefore(node, next)
        }
      }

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
          renderHighlightedTail(codeEl, formatted, lang, true)
        }
        // Tail rendered successfully — now commit the sibling removals.
        for (const sib of spilledSiblings) sib.remove()
      } catch {
        restoreSpilledSiblings()
        throw new Error('vexel code-repair tail render failed')
      }
    }
    const postNextSib = anchorBlock.nextElementSibling
    const postNextSig = postNextSib
      ? `${postNextSib.tagName}:${postNextSib.className}:${(postNextSib.textContent || '').length}`
      : 'none'
    scannedCardSignatures.set(
      codeCard,
      `${(codeEl.textContent || '').length}|${postNextSig}|${isTurnFinished ? '1' : '0'}`
    )
    const stillUnclosed = hasUnclosedCodeDelimiter(formatted)
    // Finality requires the assembled+formatted code to be closed. A terminal
    // boundary (FollowUp block, legal footer) reached while the code is still
    // open means the spill was truncated at a real boundary but the code itself
    // is incomplete — keep the card unfinalized so a later streaming wave (or a
    // manual re-scan) can extend it, rather than stamping a structurally-broken
    // card as final.
    const isFinalized = reachedTerminalBoundary ? !stillUnclosed : isTurnFinished && !stillUnclosed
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
      diagnostic: bridgeDiags.length > 0 ? diagnostic : localDiagnostics[0],
      diagnostics: localDiagnostics,
      debug: {
        preRepairHtml,
        postRepairHtml: codeCard.outerHTML,
        headCode,
        combinedTailRaw,
        finalized: isFinalized,
        capturedAt: Date.now(),
      },
    }
    repairedCodeByContainer.set(codeCard as HTMLElement, record)
    bindNativeCopyOverride(codeCard, showToast)
    mountFormatStatusPill(codeCard, pre, headerEl, record, isFinalized)
    if (poisonedHost && poisonedHost.parentNode && poisonedRawMarkdown.trim()) {
      renderCleanFollowUpCard(poisonedHost, poisonedRawMarkdown, showToast)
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
    if (codeCard.isConnected && !codeCard.hasAttribute('data-vexel-repaired-final')) {
      const { count: postSibCount, chars: postSibChars } = countFollowingSiblingText(
        anchorBlock,
        turnRoot
      )
      const postSig =
        (codeEl.textContent || '').length +
        '|' +
        postSibCount +
        ':' +
        postSibChars +
        '|' +
        (isTurnFinished ? '1' : '0')
      if (scannedCardSignatures.get(codeCard) !== postSig) {
        window.setTimeout(() => {
          if (codeCard.isConnected && !codeCard.hasAttribute('data-vexel-repaired-final')) {
            void repairBrokenSequenceFromCodeCard(codeCard, showToast)
          }
        }, 80)
      }
    }
  }
}
export function scanAndRepairCodeBlocks(
  root: ParentNode,
  showToast: ToastFn,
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
    if (!card.querySelector('pre code')) continue
    void repairBrokenSequenceFromCodeCard(card, showToast)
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
      renderCleanFollowUpCard(outerHost, rawMd, showToast)
    }
  }
}

export function initCodeRepair(showToast: ToastFn): () => void {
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
      scanAndRepairCodeBlocks(document, showToast)
    }, delayMs)
  }

  const scanDirtyRoots = (dirty: Set<Element>): void => {
    scanAndRepairCodeBlocks(document, showToast, dirty)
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
        scanAndRepairCodeBlocks(document, showToast)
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
