import { t } from '@lingui/core/macro'
import '../i18n'
// M52 (milestones/M52.md): the highlighter is rebuilt over the registry
// seam — the pure tokenizer (./highlight/tokenizer.ts) runs in a Worker
// for full blocks and synchronously for streaming tails, the DOM emitter
// (./highlight/render.ts) keeps the repair hot path's emission contract,
// and long blocks virtualize (./highlight/virtual.ts). This module keeps
// the public surface the repair/preview features already import.
import {
  ensureSemanticTokenStyles,
  mirrorSemanticTokenStyles,
  renderHighlightedFragment,
} from './highlight/render.ts'
import {
  countLines,
  exactSourceFor,
  mountVirtualCodeView,
  shouldVirtualize,
  VIRTUALIZE_LINE_THRESHOLD,
  type VirtualCodeView,
} from './highlight/virtual.ts'
import { getSharedHighlightService, type HighlightServiceLike } from './highlight/service.ts'

// API compatibility: the pure halves moved to dedicated modules in M52 —
// the reindenter to repair/indentation.ts (scope line: "Preserve
// indentation reconstruction as a separate pure module"), the DOM
// emitters to highlight/render.ts.
export { reconstructStructuralIndentation } from './repair/indentation.ts'
export { ensureSemanticTokenStyles, mirrorSemanticTokenStyles }
export { VIRTUALIZE_LINE_THRESHOLD }

/** Render highlighted code into an element (the repair hot path). */
export function renderHighlightedTail(
  tailEl: HTMLElement,
  code: string,
  lang: string,
  isFullBlock = false
): void {
  const doc = tailEl.ownerDocument || document
  tailEl.replaceChildren(renderHighlightedFragment(doc, code, lang, isFullBlock))
}

/**
 * M52: paint a full block through the virtualized view when it is at or
 * over the threshold (one window of DOM at any offset; exact-copy source
 * registered on `registerOn`), otherwise paint synchronously. The first
 * window always paints synchronously so callers hold valid DOM at once;
 * the service pass (Worker when available) refines from the full cache.
 */
export function renderFullCodeBlock(
  codeEl: HTMLElement,
  code: string,
  lang: string,
  opts: { service?: HighlightServiceLike; registerOn?: Element; lineHeight?: number } = {}
): VirtualCodeView | null {
  if (!shouldVirtualize(code)) {
    renderHighlightedTail(codeEl, code, lang, true)
    return null
  }
  return mountVirtualCodeView(codeEl.parentElement as HTMLElement, codeEl, code, lang, opts)
}

export { countLines, exactSourceFor }

export function createLightCodeCardElement(
  doc: Document,
  codeText: string,
  lang: string
): HTMLElement {
  const wrapper = doc.createElement('div')
  wrapper.className = 'code-box'

  const bar = doc.createElement('div')
  bar.className = 'code-hdr'
  const langSpan = doc.createElement('span')
  langSpan.textContent = lang || 'code'

  const copyBtn = doc.createElement('button')
  copyBtn.type = 'button'
  copyBtn.className = 'copy-btn'
  // BUG-31 (M0.3): button labels go through the catalogs (were French).
  copyBtn.textContent = t`Copy`
  copyBtn.addEventListener('click', () => {
    // M52: virtualized blocks paint a window — copy reads the registered
    // exact source so the clipboard always holds the full text.
    const source = exactSourceFor(wrapper) ?? codeText
    navigator.clipboard?.writeText(source).catch(() => {})
    copyBtn.textContent = t`Copied`
    window.setTimeout(() => {
      copyBtn.textContent = t`Copy`
    }, 1400)
  })
  bar.append(langSpan, copyBtn)

  const pre = doc.createElement('pre')
  const codeEl = doc.createElement('code')
  pre.appendChild(codeEl)
  if (countLines(codeText) >= VIRTUALIZE_LINE_THRESHOLD) {
    mountVirtualCodeView(pre, codeEl, codeText, lang || 'code', {
      service: getSharedHighlightService(),
      registerOn: wrapper,
    })
  } else {
    renderHighlightedTail(codeEl, codeText, lang || 'code', true)
  }
  wrapper.append(bar, pre)
  return wrapper
}

function locateLineGlyphRect(
  doc: Document,
  codeEl: Element,
  lines: string[],
  lineIndexZeroBased: number
): DOMRect | null {
  if (lineIndexZeroBased < 0 || lineIndexZeroBased >= lines.length) return null
  let charOffset = 0
  for (let i = 0; i < lineIndexZeroBased; i += 1) {
    charOffset += lines[i].length + 1
  }
  const rawLine = lines[lineIndexZeroBased] || ''
  const leadingWs = rawLine.match(/^\s*/)?.[0].length || 0
  charOffset += leadingWs

  const walker = doc.createTreeWalker(codeEl, NodeFilter.SHOW_TEXT)
  let traversed = 0
  let current = walker.nextNode() as Text | null
  while (current) {
    const len = current.nodeValue?.length || 0
    if (len > 0 && traversed + len >= charOffset) {
      const startOffset = Math.max(0, Math.min(len - 1, charOffset - traversed))
      const endOffset = Math.min(len, startOffset + 1)
      const range = doc.createRange()
      range.setStart(current, startOffset)
      range.setEnd(current, Math.max(startOffset, endOffset))
      const rect = range.getBoundingClientRect()
      if (rect.height > 0) return rect
    }
    traversed += len
    current = walker.nextNode() as Text | null
  }
  return null
}

function measureLineOffsetInCode(
  preEl: HTMLElement,
  codeEl: Element,
  clampedLine: number,
  fallbackLineHeight: number,
  fallbackPaddingTop: number
): { topPx: number; heightPx: number } {
  try {
    const doc = preEl.ownerDocument || document
    const text = codeEl.textContent || ''
    const lines = text.split('\n')
    const targetIdx = clampedLine - 1
    const targetRect = locateLineGlyphRect(doc, codeEl, lines, targetIdx)
    const preRect = preEl.getBoundingClientRect()
    if (targetRect && preRect.height > 0) {
      const nextRect = locateLineGlyphRect(doc, codeEl, lines, targetIdx + 1)
      const prevRect = locateLineGlyphRect(doc, codeEl, lines, targetIdx - 1)
      const measuredStep =
        nextRect && nextRect.top > targetRect.top + 4
          ? nextRect.top - targetRect.top
          : prevRect && targetRect.top > prevRect.top + 4
            ? targetRect.top - prevRect.top
            : 0
      const heightPx = measuredStep > 0 ? Math.round(measuredStep * 100) / 100 : fallbackLineHeight
      const glyphCenterY = targetRect.top - preRect.top + preEl.scrollTop + targetRect.height / 2
      const topPx = Math.max(0, Math.round((glyphCenterY - heightPx / 2) * 100) / 100)
      return { topPx, heightPx }
    }
  } catch {
    // PAT-04 (M5): measurement needs real layout (getBoundingClientRect);
    // test DOMs and hidden <pre> elements fall through to the line-height
    // estimate below.
  }
  return {
    topPx: fallbackPaddingTop + (clampedLine - 1) * fallbackLineHeight,
    heightPx: fallbackLineHeight,
  }
}

export interface HighlightDiagnosticItem {
  tool?: string
  line?: number
  column?: number
  message: string
}

function getOrCreateLineHoverTooltip(doc: Document): HTMLElement {
  let tip = doc.querySelector<HTMLElement>('[data-vexel-line-hover-tooltip="true"]')
  if (!tip) {
    tip = doc.createElement('div')
    tip.setAttribute('data-vexel-ui', 'true')
    tip.setAttribute('data-vexel-line-hover-tooltip', 'true')
    Object.assign(tip.style, {
      position: 'fixed',
      zIndex: '2147483647',
      maxWidth: '360px',
      padding: '7px 10px',
      borderRadius: '8px',
      backgroundColor: '#ffffff',
      border: '1px solid #fde293',
      boxShadow: '0 6px 20px rgba(32, 33, 36, 0.16)',
      color: '#202124',
      fontFamily: "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
      fontSize: '11.5px',
      lineHeight: '1.4',
      pointerEvents: 'none',
      display: 'none',
      flexDirection: 'column',
      gap: '3px',
    })
    ;(doc.body || doc.documentElement).appendChild(tip)
  }
  return tip
}

function hideLineHoverTooltip(doc: Document): void {
  const tip = doc.querySelector<HTMLElement>('[data-vexel-line-hover-tooltip="true"]')
  if (tip) tip.style.display = 'none'
}

export function highlightErrorLinesInCodeBlock(
  preEl: HTMLElement,
  diagnostics: HighlightDiagnosticItem[],
  activeIndex = 0,
  onSelectIndex?: (idx: number) => void,
  pulseActive = false
): void {
  const doc = preEl.ownerDocument || document
  clearErrorLineHighlight(preEl)

  const itemsWithLine = diagnostics
    .map((d, idx) => ({ diag: d, idx }))
    .filter(
      (entry): entry is { diag: HighlightDiagnosticItem & { line: number }; idx: number } =>
        typeof entry.diag.line === 'number' &&
        Number.isFinite(entry.diag.line) &&
        entry.diag.line > 0
    )
  if (itemsWithLine.length === 0) return

  const codeEl = preEl.querySelector('code') || preEl
  if (!preEl.hasAttribute('data-vexel-orig-pl')) {
    preEl.setAttribute('data-vexel-orig-pl', preEl.style.paddingLeft || '')
  }
  preEl.style.paddingLeft = '8px'
  const totalLines = Math.max(1, (codeEl.textContent || '').split('\n').length)
  const preStyle = window.getComputedStyle(preEl)
  const codeStyle = window.getComputedStyle(codeEl)
  if (preStyle.position === 'static') preEl.style.position = 'relative'

  const parsedLineHeight = parseFloat(codeStyle.lineHeight) || parseFloat(preStyle.lineHeight)
  const lineHeight =
    Number.isFinite(parsedLineHeight) && parsedLineHeight > 0 ? parsedLineHeight : 20
  const paddingTop =
    (parseFloat(preStyle.paddingTop) || 0) + (parseFloat(codeStyle.paddingTop) || 0)
  const totalCount = diagnostics.length

  for (const { diag, idx } of itemsWithLine) {
    const clampedLine = Math.max(1, Math.min(totalLines, Math.floor(diag.line)))
    const isActive = idx === activeIndex
    const { topPx, heightPx } = measureLineOffsetInCode(
      preEl,
      codeEl,
      clampedLine,
      lineHeight,
      paddingTop
    )

    const marker = doc.createElement('div')
    marker.setAttribute('data-vexel-ui', 'true')
    marker.setAttribute('data-vexel-error-line-marker', 'true')
    marker.setAttribute('data-line', String(clampedLine))
    marker.setAttribute('data-diag-index', String(idx))
    if (isActive) marker.setAttribute('data-active', 'true')

    const restBg = isActive ? 'rgba(251, 188, 4, 0.18)' : 'rgba(251, 188, 4, 0.09)'
    const hoverBg = isActive ? 'rgba(251, 188, 4, 0.28)' : 'rgba(251, 188, 4, 0.16)'
    const baseBg = isActive && pulseActive ? 'rgba(251, 188, 4, 0.30)' : restBg

    Object.assign(marker.style, {
      position: 'absolute',
      left: '0',
      right: '0',
      top: topPx + 'px',
      height: heightPx + 'px',
      backgroundColor: baseBg,
      borderLeft: isActive ? '3px solid #ea8600' : '3px solid rgba(234, 134, 0, 0.45)',
      pointerEvents: 'auto',
      cursor: 'pointer',
      boxSizing: 'border-box',
      transition: 'background-color 180ms ease',
      zIndex: isActive ? '2' : '1',
    })

    const showTip = (ev: MouseEvent) => {
      const tip = getOrCreateLineHoverTooltip(doc)
      tip.replaceChildren()

      const headerRow = doc.createElement('div')
      Object.assign(headerRow.style, {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '8px',
        fontWeight: '600',
        fontSize: '11px',
        color: '#b06000',
      })
      const toolPrefix = diag.tool ? diag.tool + ' · ' : ''
      const colSuffix = diag.column ? ':' + String(diag.column) : ''
      const countBadge =
        totalCount > 1 ? ' (' + String(idx + 1) + '/' + String(totalCount) + ')' : ''
      const leftLbl = doc.createElement('span')
      leftLbl.textContent = toolPrefix + 'L' + String(clampedLine) + colSuffix + countBadge
      headerRow.appendChild(leftLbl)

      if (totalCount > 1) {
        const hintLbl = doc.createElement('span')
        hintLbl.style.fontWeight = '500'
        hintLbl.style.color = '#5f6368'
        hintLbl.textContent = isActive ? 'Active' : 'Click to focus'
        headerRow.appendChild(hintLbl)
      }

      const msgBody = doc.createElement('div')
      Object.assign(msgBody.style, {
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
        fontSize: '11px',
        color: '#3c4043',
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-word',
      })
      msgBody.textContent = diag.message

      tip.append(headerRow, msgBody)
      tip.style.display = 'flex'

      const markerRect = marker.getBoundingClientRect()
      const tipRect = tip.getBoundingClientRect()
      const tipW = tipRect.width || 260
      const tipH = tipRect.height || 52
      const left = Math.max(
        12,
        Math.min(window.innerWidth - tipW - 12, ev.clientX - Math.min(48, tipW / 3))
      )
      const top =
        markerRect.top > tipH + 14
          ? markerRect.top - tipH - 6
          : Math.min(window.innerHeight - tipH - 12, markerRect.bottom + 6)
      tip.style.left = left + 'px'
      tip.style.top = top + 'px'
    }

    marker.addEventListener('mouseenter', (ev) => {
      marker.style.backgroundColor = hoverBg
      showTip(ev)
    })
    marker.addEventListener('mousemove', (ev) => showTip(ev))
    marker.addEventListener('mouseleave', () => {
      marker.style.backgroundColor = restBg
      hideLineHoverTooltip(doc)
    })
    marker.addEventListener('click', (ev) => {
      ev.preventDefault()
      ev.stopPropagation()
      hideLineHoverTooltip(doc)
      if (onSelectIndex) onSelectIndex(idx)
      else highlightErrorLinesInCodeBlock(preEl, diagnostics, idx, onSelectIndex, true)
    })

    preEl.appendChild(marker)

    if (isActive && pulseActive) {
      window.setTimeout(() => {
        if (marker.isConnected) marker.style.backgroundColor = restBg
      }, 650)
    }
  }
}

export function highlightErrorLineInCodeBlock(
  preEl: HTMLElement,
  lineNumber: number,
  pulse = false
): void {
  highlightErrorLinesInCodeBlock(
    preEl,
    [{ line: lineNumber, message: 'Syntax error on line ' + String(Math.floor(lineNumber)) }],
    0,
    undefined,
    pulse
  )
}

export function clearErrorLineHighlight(preEl: HTMLElement): void {
  if (preEl.hasAttribute('data-vexel-orig-pl')) {
    preEl.style.paddingLeft = preEl.getAttribute('data-vexel-orig-pl') || ''
    preEl.removeAttribute('data-vexel-orig-pl')
  }
  const doc = preEl.ownerDocument || document
  hideLineHoverTooltip(doc)
  preEl.querySelectorAll('[data-vexel-error-line-marker="true"]').forEach((el) => el.remove())
}
