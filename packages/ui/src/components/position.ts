/**
 * M30 (milestones/M30.md) — the positioning engine.
 *
 * "Positioning engine (flip/shift/size) with collision detection against
 * viewport and Google's sticky regions."
 *
 * Pure rect math with zero DOM dependencies: `computePosition` takes the
 * anchor rect, the floating size and the viewport, walks the fallback
 * placements until one fits (flip — a candidate fits when it stays inside
 * the viewport padding AND avoids the sticky regions), clamps the cross
 * axis into the viewport padding (shift), shrinks the main-axis size to the
 * remaining space (size) and, as a last resort, nudges the box out of any
 * remaining sticky-region overlap without covering the anchor. DOM glue
 * lives in the components (`positionFloating`), so the math is unit-tested
 * headlessly and behaves identically in Chrome, Firefox and the test realms.
 */

export const PLACEMENTS = [
  'top',
  'top-start',
  'top-end',
  'bottom',
  'bottom-start',
  'bottom-end',
  'left',
  'left-start',
  'left-end',
  'right',
  'right-start',
  'right-end',
] as const
export type Placement = (typeof PLACEMENTS)[number]

export type Side = 'top' | 'bottom' | 'left' | 'right'
export type Alignment = 'start' | 'center' | 'end'

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface Viewport {
  width: number
  height: number
}

export interface ComputePositionInput {
  anchor: Rect
  floating: { width: number; height: number }
  viewport: Viewport
  placement: Placement
  /** Gap between anchor and floating box along the main axis (px, default 8). */
  offset?: number
  /** Viewport clamp padding for shift + flip fit checks (px, default 12). */
  padding?: number
  /** Flip order; defaults to [placement, oppositePlacement]. */
  fallbackPlacements?: Placement[]
  /** Sticky regions (Google bars) the floating box must not cover. */
  avoidRects?: Rect[]
  /** Desired main-axis size cap; the engine may shrink it (size strategy). */
  maxHeight?: number | null
}

export interface PositionResult {
  x: number
  y: number
  placement: Placement
  /** Shrunk cap for scrollable panels; null when no shrink was needed. */
  maxHeight: number | null
}

function parsePlacement(placement: Placement): { side: Side; align: Alignment } {
  const parts = placement.split('-')
  const side = parts[0] as Side
  const align = (parts[1] ?? 'center') as Alignment
  return { side, align }
}

/** Main-axis opposite, alignment preserved (bottom-start → top-start). */
export function oppositePlacement(placement: Placement): Placement {
  const { side, align } = parsePlacement(placement)
  const flipped: Side =
    side === 'top' ? 'bottom' : side === 'bottom' ? 'top' : side === 'left' ? 'right' : 'left'
  return (align === 'center' ? flipped : flipped + '-' + align) as Placement
}

function crossAxisOffset(
  align: Alignment,
  anchorStart: number,
  anchorSize: number,
  floatingSize: number
): number {
  if (align === 'start') return anchorStart
  if (align === 'end') return anchorStart + anchorSize - floatingSize
  return anchorStart + anchorSize / 2 - floatingSize / 2
}

function place(
  placement: Placement,
  anchor: Rect,
  size: { width: number; height: number },
  offset: number
): { x: number; y: number } {
  const { side, align } = parsePlacement(placement)
  if (side === 'bottom') {
    return {
      x: crossAxisOffset(align, anchor.x, anchor.width, size.width),
      y: anchor.y + anchor.height + offset,
    }
  }
  if (side === 'top') {
    return {
      x: crossAxisOffset(align, anchor.x, anchor.width, size.width),
      y: anchor.y - offset - size.height,
    }
  }
  if (side === 'right') {
    return {
      x: anchor.x + anchor.width + offset,
      y: crossAxisOffset(align, anchor.y, anchor.height, size.height),
    }
  }
  return {
    x: anchor.x - offset - size.width,
    y: crossAxisOffset(align, anchor.y, anchor.height, size.height),
  }
}

const overlaps = (a: Rect, b: Rect): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

/** A candidate fits when it stays inside the viewport AND avoids the sticky regions. */
function fits(
  placement: Placement,
  box: Rect,
  viewport: Viewport,
  padding: number,
  avoidRects: Rect[]
): boolean {
  const { side } = parsePlacement(placement)
  const mainAxisOk =
    side === 'bottom'
      ? box.y + box.height <= viewport.height - padding
      : side === 'top'
        ? box.y >= padding
        : side === 'right'
          ? box.x + box.width <= viewport.width - padding
          : box.x >= padding
  if (!mainAxisOk) return false
  for (const region of avoidRects) {
    if (overlaps(box, region)) return false
  }
  return true
}

/**
 * Last-resort nudge for an unavoidable sticky overlap: try ending above /
 * starting after the region (never covering the anchor), then clamp into
 * the viewport. Mutates the box.
 */
function nudgeOutOfSticky(
  box: Rect,
  anchor: Rect,
  avoidRects: Rect[],
  viewport: Viewport,
  padding: number
): void {
  for (const region of avoidRects) {
    if (!overlaps(box, region)) continue
    const aboveY = region.y - box.height
    const belowY = region.y + region.height
    if (
      aboveY >= padding &&
      aboveY + box.height <= viewport.height - padding &&
      !overlaps({ ...box, y: aboveY }, anchor)
    ) {
      box.y = aboveY
      continue
    }
    if (
      belowY + box.height <= viewport.height - padding &&
      !overlaps({ ...box, y: belowY }, anchor)
    ) {
      box.y = belowY
      continue
    }
    box.y = Math.max(padding, Math.min(box.y, viewport.height - padding - box.height))
    box.x = Math.max(padding, Math.min(box.x, viewport.width - padding - box.width))
  }
}

/** The one placement chooser: flip (viewport + sticky fit) → shift → size → nudge. */
export function computePosition(input: ComputePositionInput): PositionResult {
  const offset = input.offset ?? 8
  const padding = input.padding ?? 12
  const size = { width: input.floating.width, height: input.floating.height }
  const avoidRects = input.avoidRects ?? []
  const fallbacks = input.fallbackPlacements ?? [
    input.placement,
    oppositePlacement(input.placement),
  ]

  let chosen: { placement: Placement; box: Rect } | null = null
  for (const candidate of fallbacks) {
    const p = place(candidate, input.anchor, size, offset)
    const box: Rect = { x: p.x, y: p.y, width: size.width, height: size.height }
    if (fits(candidate, box, input.viewport, padding, avoidRects)) {
      chosen = { placement: candidate, box }
      break
    }
  }

  // Nothing fits (viewport or sticky constraints): clamp the requested
  // placement so the box stays visible.
  const placement = chosen ? chosen.placement : input.placement
  const p = chosen ? chosen.box : place(placement, input.anchor, size, offset)
  let x = p.x
  let y = p.y
  const { side } = parsePlacement(placement)
  if (side === 'top' || side === 'bottom') {
    x = Math.max(padding, Math.min(x, input.viewport.width - padding - size.width))
    if (!chosen) y = Math.max(padding, Math.min(y, input.viewport.height - padding - size.height))
  } else {
    y = Math.max(padding, Math.min(y, input.viewport.height - padding - size.height))
    if (!chosen) x = Math.max(padding, Math.min(x, input.viewport.width - padding - size.width))
  }

  // Size: shrink a too-tall panel to the available main-axis space.
  let maxHeight = input.maxHeight ?? null
  if (side === 'bottom' || side === 'top') {
    const available =
      side === 'bottom'
        ? input.viewport.height - (input.anchor.y + input.anchor.height + offset) - padding
        : input.anchor.y - offset - padding
    const cap = Math.max(0, available)
    if (maxHeight === null || cap < maxHeight) maxHeight = cap
    if (maxHeight < size.height) {
      size.height = maxHeight
      if (side === 'top') y = input.anchor.y - offset - size.height
    }
  }

  const box: Rect = { x, y, width: size.width, height: size.height }
  if (!chosen) nudgeOutOfSticky(box, input.anchor, avoidRects, input.viewport, padding)

  return { x: Math.round(box.x), y: Math.round(box.y), placement, maxHeight }
}

/** Shape of a minimal floating element the DOM glue writes styles onto. */
export type FloatingEl = {
  style: {
    left: string
    top: string
    maxHeight: string
    width?: string
    height?: string
  }
  getBoundingClientRect(): { left: number; top: number; width: number; height: number }
}

export interface PositionFloatingOptions extends Omit<
  ComputePositionInput,
  'anchor' | 'floating' | 'viewport' | 'placement'
> {
  /** Defaults to 'bottom-start'. */
  placement?: Placement
  /** Fixed width to apply (e.g. the palette's composer-derived width). */
  width?: number
}

/**
 * DOM glue over `computePosition`: reads the anchor rect and viewport,
 * writes left/top (+ optional maxHeight) onto the floating element. Realms
 * without layout (test DOMs report 0×0) are a no-op, so callers can run the
 * same code headlessly.
 */
export function positionFloating(
  floating: FloatingEl,
  anchor: Element,
  opts: PositionFloatingOptions = {}
): PositionResult | null {
  const doc = anchor.ownerDocument
  const view = doc?.defaultView
  if (!doc || !view) return null
  const anchorRect = anchor.getBoundingClientRect()
  if (anchorRect.width === 0 && anchorRect.height === 0) return null
  const viewport = {
    width: typeof view.innerWidth === 'number' ? view.innerWidth : 1280,
    height: typeof view.innerHeight === 'number' ? view.innerHeight : 800,
  }
  const rect = floating.getBoundingClientRect()
  const result = computePosition({
    ...opts,
    placement: opts.placement ?? 'bottom-start',
    anchor: {
      x: anchorRect.left,
      y: anchorRect.top,
      width: anchorRect.width,
      height: anchorRect.height,
    },
    floating: { width: rect.width || opts.width || 0, height: rect.height || 1 },
    viewport,
  })
  floating.style.left = result.x + 'px'
  floating.style.top = result.y + 'px'
  if (result.maxHeight !== null) floating.style.maxHeight = result.maxHeight + 'px'
  if (opts.width !== undefined) floating.style.width = opts.width + 'px'
  return result
}
