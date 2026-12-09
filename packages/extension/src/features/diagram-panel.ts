/**
 * diagram-panel — the M135 diagram viewer (DOM wiring).
 *
 *   M135 (milestones/M135.md): "Render diagram code blocks locally into
 *   SVG with pan/zoom, export and edit-and-rerender."
 *
 * Wiring discipline:
 * - Detection rides the M49 ResponseModel ("Detect diagram languages via
 *   ResponseModel.") — the scan builds the turn model and enhances only
 *   the code blocks {@link planDiagramEnhancement} claims, with anchors
 *   from the same build (never a private DOM walk).
 * - The scan rides the M10 observer hub's idle lane (no second
 *   MutationObserver, no timers) and stamps each scanned turn root, so
 *   streaming re-deliveries cost one attribute read per turn.
 * - The viewer is a Shadow-DOM enhancement stamped `data-vexel-ui` (the
 *   M0 rule: MutationObservers and native walkers ignore Vexel UI),
 *   inserted BEFORE the code card — the original block stays untouched
 *   so repair, highlight and the toolbar keep their anchors.
 * - Every render goes through the pure pipeline (`renderDiagram` →
 *   sanitizer) before any innerHTML — the panel never injects engine
 *   output directly. Parse failures render as an honest status line.
 * - All strings are extracted through Lingui (the i18n bar); all buttons
 *   are real labeled controls; the viewport is keyboard-operable
 *   (arrows pan, +/- zoom, 0 resets, Escape closes the editor).
 */
import { t } from '@lingui/core/macro'
import '../i18n'

import {
  BUNDLED_DIAGRAM_ENGINES,
  detectDiagramLanguage,
  planDiagramExport,
  planPanZoom,
  renderDiagram,
  type DiagramEngine,
  type DiagramViewState,
} from './diagram-render'
import { AI_MODE_ANCHORS as A } from '../adapters/google-ai-mode/selectors.ts'
import { buildResponseModel } from '../adapters/response-model.ts'
import { getSettingsSnapshot } from '../settings/store'
import { getSharedObserverHub } from './observer-hub'
import type { FeatureContext } from './host'

/** Attribute stamped on the viewer host (guard + teardown target). */
export const DIAGRAM_VIEWER_ATTR = 'data-vexel-diagram'

const SCAN_STAMP = 'vexelDiagramsScanned'
/** dataset key stamped on the code card (the `data-vexel-diagram` attribute). */
const CARD_STAMP = 'vexelDiagramCard'
const EDIT_DEBOUNCE_MS = 250

interface ViewerHandle {
  host: HTMLElement
  dispose: () => void
}

const viewers: ViewerHandle[] = []

// ---------------------------------------------------------------------------
// Feature init (the registry entry)
// ---------------------------------------------------------------------------

export function initDiagrams(ctx: FeatureContext): () => void {
  // The kill switch is checked live on every scan (the M6 dispose
  // contract): a disabled feature never mounts a viewer.
  scanDiagrams()
  const hub = getSharedObserverHub()
  const unsubHub = hub?.subscribe({ priority: 'idle', label: 'diagrams' }, () => {
    scanDiagrams()
  })
  void ctx
  return () => {
    unsubHub?.()
    disposeDiagrams()
  }
}

/** Removes every mounted viewer (the feature teardown). */
export function disposeDiagrams(): void {
  while (viewers.length > 0) {
    viewers.pop()?.dispose()
  }
}

// ---------------------------------------------------------------------------
// The ResponseModel-driven scan
// ---------------------------------------------------------------------------

/**
 * One scan pass over every turn root: build the M49 model once per root,
 * enhance the code blocks the pure layer claims. Roots are stamped so
 * repeated hub deliveries (streaming) cost one attribute read.
 */
export function scanDiagrams(root?: ParentNode): void {
  if (!getSettingsSnapshot().features.diagrams) return
  const scope: ParentNode = root ?? document
  const roots = Array.from(scope.querySelectorAll<HTMLElement>(A.turnRoot))
  for (const turn of roots) {
    if (turn.dataset[SCAN_STAMP] === '1') continue
    turn.dataset[SCAN_STAMP] = '1'
    if (turn.dataset.vexelPruned === '1') continue
    const anchors: Array<HTMLElement | null> = []
    const model = buildResponseModel(
      {
        root: turn,
        user: turn.querySelector<HTMLElement>(A.userPromptPrimary),
        answer: turn.querySelector<HTMLElement>(A.answerBody),
        complete: turn.dataset.complete !== 'false',
      },
      anchors
    )
    model.blocks.forEach((block, i) => {
      if (block.kind !== 'code') return
      const plan = planDiagramBlock(block.language ?? null, block.text, block.truncated === true)
      if (!plan.enhance) return
      const anchor = anchors[i]
      if (anchor === null || anchor === undefined) return
      const card = anchor.parentElement ?? anchor
      mountViewer(card, plan.source, plan.language)
    })
  }
}

/** Re-exports the pure decision for the tests (single source of truth). */
function planDiagramBlock(
  language: string | null,
  text: string,
  truncated: boolean
): { enhance: true; language: 'mermaid' | 'graphviz'; source: string } | { enhance: false } {
  // The panel layer adds the truncation guard the M49 block already
  // carries (the unit suite pins the truncated refusal at the pure layer).
  if (truncated) return { enhance: false }
  const detection = detectDiagramLanguage(language, text)
  if (detection === null) return { enhance: false }
  if (detection.language === 'plantuml') return { enhance: false }
  return { enhance: true, language: detection.language, source: text }
}

// ---------------------------------------------------------------------------
// The viewer (Shadow DOM)
// ---------------------------------------------------------------------------

function mountViewer(card: HTMLElement, source: string, language: 'mermaid' | 'graphviz'): void {
  // guards: one viewer per card, never inside Vexel UI, never re-mounted
  if (card.dataset[CARD_STAMP] === '1') return
  if (card.closest('[data-vexel-ui="true"]') !== null) return
  const existing = card.parentElement?.querySelector(`[${DIAGRAM_VIEWER_ATTR}]`)
  if (existing !== null && existing !== undefined) return
  card.dataset[CARD_STAMP] = '1'

  const host = document.createElement('div')
  host.setAttribute(DIAGRAM_VIEWER_ATTR, '')
  host.setAttribute('data-vexel-ui', 'true')
  card.parentElement?.insertBefore(host, card)

  const shadow = host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = DIAGRAM_VIEWER_CSS
  const wrap = document.createElement('div')
  wrap.className = 'vx-dg'
  shadow.append(style, wrap)

  const viewport = document.createElement('div')
  viewport.className = 'vx-dg-view'
  viewport.tabIndex = 0
  viewport.setAttribute('role', 'group')
  viewport.setAttribute(
    'aria-label',
    t`Diagram preview (arrow keys pan, plus and minus zoom, zero resets)`
  )
  const stage = document.createElement('div')
  stage.className = 'vx-dg-stage'
  viewport.append(stage)

  const bar = document.createElement('div')
  bar.className = 'vx-dg-bar'
  bar.setAttribute('role', 'toolbar')
  bar.setAttribute('aria-label', t`Diagram tools`)

  const status = document.createElement('div')
  status.setAttribute('role', 'status')
  status.className = 'vx-dg-status'

  const editor = document.createElement('div')
  editor.className = 'vx-dg-edit'
  editor.hidden = true
  const textarea = document.createElement('textarea')
  textarea.value = source
  textarea.setAttribute('aria-label', t`Diagram source`)
  textarea.rows = 6
  editor.append(textarea)

  let view: DiagramViewState = { scale: 1, tx: 0, ty: 0 }
  let currentSource = source
  let currentLanguage = language
  let svgText: string | null = null
  let editTimer: ReturnType<typeof setTimeout> | null = null

  const applyTransform = (): void => {
    stage.style.transform = `translate(${view.tx}px, ${view.ty}px) scale(${view.scale})`
  }

  const render = (text: string, lang: 'mermaid' | 'graphviz'): void => {
    const result = renderDiagram(lang, text, engines())
    if (result.ok) {
      svgText = result.svg
      status.textContent = ''
      stage.innerHTML = result.svg
      view = planPanZoom(view, { kind: 'reset' })
      applyTransform()
      return
    }
    svgText = null
    stage.innerHTML = ''
    status.textContent = t`This diagram cannot be rendered locally` + ` — ${result.reason}`
  }

  const engines = (): readonly DiagramEngine[] => BUNDLED_DIAGRAM_ENGINES

  const button = (label: string, onClick: () => void): HTMLButtonElement => {
    const b = document.createElement('button')
    b.type = 'button'
    b.setAttribute('aria-label', label)
    b.textContent = label
    b.addEventListener('click', onClick)
    bar.append(b)
    return b
  }

  button(t`Reset view`, () => {
    view = planPanZoom(view, { kind: 'reset' })
    applyTransform()
  })
  button(t`Zoom in`, () => {
    view = planPanZoom(view, { kind: 'zoom', factor: 1.25 })
    applyTransform()
  })
  button(t`Zoom out`, () => {
    view = planPanZoom(view, { kind: 'zoom', factor: 0.8 })
    applyTransform()
  })
  button(t`Edit source`, () => {
    editor.hidden = !editor.hidden
    if (!editor.hidden) textarea.focus()
  })
  button(t`Export SVG`, () => {
    if (svgText === null) return
    downloadPlan('svg', svgText, 'diagram')
  })
  button(t`Export PNG`, () => {
    if (svgText === null) return
    downloadPlan('png', svgText, 'diagram')
  })

  wrap.append(bar, viewport, status, editor)

  // --- pan / zoom interactions (pointer + wheel + keyboard) ---------------
  let dragging = false
  let lastX = 0
  let lastY = 0
  viewport.addEventListener('pointerdown', (e) => {
    dragging = true
    lastX = e.clientX
    lastY = e.clientY
    viewport.setPointerCapture(e.pointerId)
  })
  viewport.addEventListener('pointermove', (e) => {
    if (!dragging) return
    view = planPanZoom(view, { kind: 'drag', dx: e.clientX - lastX, dy: e.clientY - lastY })
    lastX = e.clientX
    lastY = e.clientY
    applyTransform()
  })
  viewport.addEventListener('pointerup', () => {
    dragging = false
  })
  viewport.addEventListener('wheel', (e) => {
    e.preventDefault()
    view = planPanZoom(view, { kind: 'wheel', deltaY: e.deltaY })
    applyTransform()
  })
  viewport.addEventListener('keydown', (e) => {
    const step = 24
    if (e.key === '+') {
      view = planPanZoom(view, { kind: 'zoom', factor: 1.25 })
    } else if (e.key === '-') {
      view = planPanZoom(view, { kind: 'zoom', factor: 0.8 })
    } else if (e.key === '0') {
      view = planPanZoom(view, { kind: 'reset' })
    } else if (e.key === 'ArrowLeft') {
      view = planPanZoom(view, { kind: 'drag', dx: -step, dy: 0 })
    } else if (e.key === 'ArrowRight') {
      view = planPanZoom(view, { kind: 'drag', dx: step, dy: 0 })
    } else if (e.key === 'ArrowUp') {
      view = planPanZoom(view, { kind: 'drag', dx: 0, dy: -step })
    } else if (e.key === 'ArrowDown') {
      view = planPanZoom(view, { kind: 'drag', dx: 0, dy: step })
    } else if (e.key === 'Escape' && !editor.hidden) {
      editor.hidden = true
    } else {
      return
    }
    e.preventDefault()
    applyTransform()
  })

  // --- edit-and-rerender (debounced, honest failures) ---------------------
  textarea.addEventListener('input', () => {
    if (editTimer !== null) clearTimeout(editTimer)
    editTimer = setTimeout(() => {
      currentSource = textarea.value
      render(currentSource, currentLanguage)
    }, EDIT_DEBOUNCE_MS)
  })

  const downloadPlan = (format: 'svg' | 'png', svg: string, base: string): void => {
    const plan = planDiagramExport(format, {
      svgBytes: svg.length,
      canvasAvailable: typeof document.createElement('canvas').toBlob === 'function',
      filenameBase: base,
    })
    if (!plan.ok) return
    if (plan.action === 'rasterize-png') {
      rasterizePng(svg, plan.filename)
      return
    }
    triggerDownload(new Blob([svg], { type: plan.mime }), plan.filename)
  }

  const rasterizePng = (svg: string, filename: string): void => {
    const blob = new Blob([svg], { type: 'image/svg+xml' })
    const url = URL.createObjectURL(blob)
    const img = new Image()
    img.onload = () => {
      const canvas = document.createElement('canvas')
      canvas.width = img.naturalWidth || 800
      canvas.height = img.naturalHeight || 600
      const cx = canvas.getContext('2d')
      if (cx !== null) {
        cx.drawImage(img, 0, 0)
        canvas.toBlob((out) => {
          if (out !== null) triggerDownload(out, filename)
        }, 'image/png')
      }
      URL.revokeObjectURL(url)
    }
    img.onerror = () => URL.revokeObjectURL(url)
    img.src = url
  }

  render(currentSource, currentLanguage)

  viewers.push({
    host,
    dispose: () => {
      if (editTimer !== null) clearTimeout(editTimer)
      host.remove()
      delete card.dataset[CARD_STAMP]
    },
  })
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

// ---------------------------------------------------------------------------
// Viewer CSS — tokens ride the shared --vx-* variables (host-styling rule)
// ---------------------------------------------------------------------------

const DIAGRAM_VIEWER_CSS = `
.vx-dg { margin: 8px 0; border: 1px solid var(--vx-border, #d4d4d8); border-radius: 10px; overflow: hidden; background: var(--vx-surface, #ffffff); color: var(--vx-text, #1f2937); font: 13px system-ui, sans-serif; }
.vx-dg-bar { display: flex; gap: 6px; padding: 6px 8px; border-bottom: 1px solid var(--vx-border, #d4d4d8); flex-wrap: wrap; }
.vx-dg-bar button { border: 1px solid var(--vx-border, #d4d4d8); background: var(--vx-surface, #ffffff); color: inherit; border-radius: 6px; padding: 3px 10px; cursor: pointer; font: inherit; }
.vx-dg-bar button:focus-visible { outline: 2px solid var(--vx-accent, #2563eb); outline-offset: 1px; }
.vx-dg-view { height: 260px; overflow: hidden; touch-action: none; cursor: grab; }
.vx-dg-view:focus-visible { outline: 2px solid var(--vx-accent, #2563eb); outline-offset: -2px; }
.vx-dg-stage { width: 100%; height: 100%; display: flex; align-items: center; justify-content: center; transform-origin: center center; }
.vx-dg-stage svg { max-width: none; }
.vx-dg-status { padding: 4px 10px; color: var(--vx-danger, #b91c1c); min-height: 1.2em; font-size: 12px; }
.vx-dg-edit { padding: 8px; border-top: 1px solid var(--vx-border, #d4d4d8); }
.vx-dg-edit textarea { width: 100%; box-sizing: border-box; font: 12px ui-monospace, monospace; border: 1px solid var(--vx-border, #d4d4d8); border-radius: 6px; padding: 6px; resize: vertical; background: var(--vx-surface, #ffffff); color: inherit; }
`
