/**
 * M52 (milestones/M52.md) — virtualized rendering for long blocks.
 *
 * Acceptance criteria pinned here (quoted verbatim):
 *   "2,000-line block scrolls at 60 fps." — a virtualized block holds ONE
 *   window of DOM nodes at any offset (scroll cost is O(window), the
 *   frame budget is gated in bench/highlight.bench.ts and the perf lab);
 *   "Copy always yields exact source text." — the full source is
 *   registered for the card (ancestor-walking lookup), so every copy path
 *   can read the exact bytes regardless of what is painted.
 *
 * Design (ADR 0031): the full block is tokenized ONCE through the
 * highlighting service (the Worker when available — the sync tokenizer
 * for the first paint and for no-worker environments, never a second
 * opinion), cached per line, and every scroll frame paints only the
 * visible window from the cache. Growth rides the worker's appendTail
 * seam: a streaming tail re-tokenizes only the appended lines.
 */
import { fragmentFromTokenizedLines, renderHighlightedFragment } from './render.ts'
import type { HighlightLineTokens } from './tokenizer.ts'
import type { HighlightServiceLike } from './service.ts'
import { createRenderAheadBuffer } from '../stream-stability.ts'
import { withScrollSpan } from '../scroll-main-thread.ts'

/** Blocks at or above this line count render through the window. */
export const VIRTUALIZE_LINE_THRESHOLD = 2000

/** Lines rendered beyond the viewport on each edge (scroll head-room). */
const OVERSCAN_LINES = 8

export interface VirtualWindowPlan {
  /** First visible line (0-based, inclusive). */
  start: number
  /** End line (exclusive). */
  end: number
  padTopPx: number
  padBottomPx: number
}

export function planWindow(input: {
  scrollTop: number
  viewportHeight: number
  lineHeight: number
  totalLines: number
  overscanLines?: number
}): VirtualWindowPlan {
  const overscan = input.overscanLines ?? OVERSCAN_LINES
  const lineHeight = input.lineHeight > 0 ? input.lineHeight : 20
  const total = Math.max(0, Math.floor(input.totalLines))
  if (total === 0) return { start: 0, end: 0, padTopPx: 0, padBottomPx: 0 }
  const visible = Math.max(1, Math.ceil(input.viewportHeight / lineHeight))
  const start = Math.max(
    0,
    Math.min(Math.floor(input.scrollTop / lineHeight) - overscan, total - visible)
  )
  const end = Math.min(total, start + visible + overscan * 2)
  return {
    start,
    end,
    padTopPx: start * lineHeight,
    padBottomPx: (total - end) * lineHeight,
  }
}

export function countLines(code: string): number {
  return code.split('\n').length
}

/** Exact source slice for lines [first, last] (0-based, inclusive). */
export function sliceLines(code: string, first: number, last: number): string {
  return code
    .split('\n')
    .slice(first, last + 1)
    .join('\n')
}

/**
 * The exact-copy seam: virtualized blocks paint a window, never the whole
 * text, so copy paths consult the registered source (walks up ancestors —
 * the card registers, the copy handler asks the card).
 */
const virtualSources = new WeakMap<Element, string>()

export function registerVirtualSource(el: Element, code: string): void {
  virtualSources.set(el, code)
}

export function exactSourceFor(el: Element): string | undefined {
  let node: Element | null = el
  while (node) {
    const registered = virtualSources.get(node)
    if (registered !== undefined) return registered
    node = node.parentElement
  }
  return undefined
}

export interface VirtualCodeView {
  /** Re-tokenize grown content (streaming tail / replacement). */
  update(code: string): void
  dispose(): void
  /**
   * M180 (milestones/M180.md): the render-ahead buffer's honest counters —
   * built / committed / dropped / coalesced refine windows.
   */
  renderAheadStats(): { built: number; committed: number; dropped: number; coalesced: number }
}

export interface VirtualViewOptions {
  /** The shared service (worker path). Omitted → sync tokenizer per window. */
  service?: HighlightServiceLike
  lineHeight?: number
  viewportHeight?: number
  /** Frame scheduler (tests inject a synchronous one). */
  onFrame?: (cb: () => void) => void
  /**
   * Where the exact-copy source is registered (the card the copy handler
   * queries). Defaults to the scroll container.
   */
  registerOn?: Element
}

function defaultFrame(cb: () => void): void {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => cb())
  else cb()
}

/**
 * Mount a virtualized view over `codeEl` (inside the scroll container
 * `pre`). Returns null for blocks under the threshold — callers keep
 * their plain render path.
 */
export function mountVirtualCodeView(
  pre: HTMLElement,
  codeEl: HTMLElement,
  code: string,
  lang: string,
  opts: VirtualViewOptions = {}
): VirtualCodeView | null {
  const doc = codeEl.ownerDocument || pre.ownerDocument
  if (!doc) return null
  const total = countLines(code)
  if (total < VIRTUALIZE_LINE_THRESHOLD) return null

  const onFrame = opts.onFrame ?? defaultFrame
  const lineHeight = opts.lineHeight ?? 20
  const readViewport = (): number => opts.viewportHeight ?? (pre.clientHeight || 480)

  const rawLines = code.split('\n')
  let currentCode = code
  let totalCount = total
  let cache: HighlightLineTokens[] | null = null
  let serviceId = 0
  let disposed = false

  const registeredOn: Element = opts.registerOn ?? pre
  registerVirtualSource(registeredOn, code)

  // M179 (milestones/M179.md): the window paint is the scroll-path
  // main-thread seam — every scroll frame's plan + slice + replaceChildren
  // rides under one `vexel-scroll:highlight-window-paint` measure so the
  // 16 ms scroll budget (run-scenarios.ts scroll-60s) attributes it.
  const paint = (): void => {
    if (disposed) return
    withScrollSpan('highlight-window-paint', () => {
      const plan = planWindow({
        scrollTop: pre.scrollTop || 0,
        viewportHeight: readViewport(),
        lineHeight,
        totalLines: totalCount,
      })
      if (plan.end <= plan.start) return
      let frag: DocumentFragment
      const cacheSlice = cache ? cache.slice(plan.start, plan.end) : null
      if (cacheSlice && cacheSlice.length === plan.end - plan.start) {
        frag = fragmentFromTokenizedLines(doc, cacheSlice, rawLines)
      } else {
        const text = sliceLines(currentCode, plan.start, Math.max(plan.start, plan.end - 1))
        frag = renderHighlightedFragment(doc, text, lang, true)
      }
      const spacerTop = doc.createElement('span')
      spacerTop.style.display = 'block'
      spacerTop.style.height = plan.padTopPx + 'px'
      const spacerBottom = doc.createElement('span')
      spacerBottom.style.display = 'block'
      spacerBottom.style.height = plan.padBottomPx + 'px'
      codeEl.replaceChildren(spacerTop, frag, spacerBottom)
    })
  }

  // M180 (milestones/M180.md) scope task 3: "Render-ahead for tails with
  // double-buffering." The service-refined windows (the streaming tail's
  // worker results) build OFF the live tree through the render-ahead
  // buffer and swap in ONE replaceChildren on the next frame — a superseded
  // refine drops instead of painting twice, and the scroll-frame paint
  // below stays synchronous (the first-paint contract).
  const buildWindow = (): Node[] => {
    const plan = planWindow({
      scrollTop: pre.scrollTop || 0,
      viewportHeight: readViewport(),
      lineHeight,
      totalLines: totalCount,
    })
    if (plan.end <= plan.start) return []
    let frag: DocumentFragment
    const cacheSlice = cache ? cache.slice(plan.start, plan.end) : null
    if (cacheSlice && cacheSlice.length === plan.end - plan.start) {
      frag = fragmentFromTokenizedLines(doc, cacheSlice, rawLines)
    } else {
      const text = sliceLines(currentCode, plan.start, Math.max(plan.start, plan.end - 1))
      frag = renderHighlightedFragment(doc, text, lang, true)
    }
    const spacerTop = doc.createElement('span')
    spacerTop.style.display = 'block'
    spacerTop.style.height = plan.padTopPx + 'px'
    const spacerBottom = doc.createElement('span')
    spacerBottom.style.display = 'block'
    spacerBottom.style.height = plan.padBottomPx + 'px'
    return [spacerTop, frag, spacerBottom]
  }
  const renderAhead = createRenderAheadBuffer({ onFrame, host: () => codeEl })
  const paintAhead = (): void => {
    if (disposed) return
    renderAhead.beginNext(buildWindow)
  }

  const onScroll = (): void => {
    onFrame(paint)
  }
  pre.addEventListener('scroll', onScroll, { passive: true })

  // First window paints synchronously (valid DOM inside the repair
  // transaction); the service pass refines from the full token cache.
  paint()
  if (opts.service) {
    void opts.service
      .highlight(currentCode, lang)
      .then((res) => {
        if (disposed || res.lines.length < totalCount) return
        cache = res.lines
        serviceId = res.id
        paintAhead()
      })
      .catch(() => {
        // Worker/fallback failure keeps the synchronous first paint
        // (documented degradation — never a blank block).
      })
  }

  return {
    update(nextCode: string): void {
      if (disposed) return
      if (nextCode === currentCode) return
      const grew = nextCode.startsWith(currentCode)
      const previous = currentCode
      currentCode = nextCode
      totalCount = countLines(nextCode)
      registerVirtualSource(registeredOn, nextCode)
      rawLines.length = 0
      rawLines.push(...nextCode.split('\n'))
      if (!opts.service) {
        cache = null
        paint()
        return
      }
      if (grew && cache && serviceId > 0) {
        const tail = nextCode.slice(previous.length)
        void opts.service
          .appendTail(serviceId, tail)
          .then((lines) => {
            if (disposed || lines.length === 0) {
              paint()
              return
            }
            for (const line of lines) {
              if (line.line < cache!.length) cache![line.line] = line
              else cache!.push(line)
            }
            paintAhead()
          })
          .catch(() => paint())
      } else {
        cache = null
        serviceId = 0
        paint()
        void opts.service
          .highlight(nextCode, lang)
          .then((res) => {
            if (disposed || res.lines.length < totalCount) return
            cache = res.lines
            serviceId = res.id
            paintAhead()
          })
          .catch(() => undefined)
      }
    },
    dispose(): void {
      if (disposed) return
      disposed = true
      renderAhead.dispose()
      pre.removeEventListener('scroll', onScroll)
      virtualSources.delete(registeredOn)
      cache = null
    },
    renderAheadStats() {
      return renderAhead.stats()
    },
  }
}

/** Line count probe for callers deciding the render path. */
export function shouldVirtualize(code: string): boolean {
  return countLines(code) >= VIRTUALIZE_LINE_THRESHOLD
}
