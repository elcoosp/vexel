/**
 * diagram-panel — the M135 diagram viewer (DOM tests).
 *
 *   M135 (milestones/M135.md): "Render diagram code blocks locally into
 *   SVG with pan/zoom, export and edit-and-rerender."
 *
 * Acceptance criteria pinned here:
 *   - "SVG sanitized (no scripts/external refs)." → the viewer injects the
 *     render only through the pure pipeline (engine → sanitizer); a
 *     hostile label in the source produces NO script/img node in the
 *     shadow DOM, and the original code block is never touched.
 *   - "Lazy loading keeps initial budget." → the viewer is a Shadow-DOM
 *     enhancement mounted from the registry's lazyChunk import() (one
 *     chunk per feature, the M11 seam); the scan rides the M10 hub's idle
 *     lane and stamps scanned turn roots so streaming re-scans cost ~0.
 *   - Edit-and-rerender is honest: an unsupported source answers with the
 *     parse reason in the status line, never a fake render.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  DIAGRAM_VIEWER_ATTR,
  disposeDiagrams,
  initDiagrams,
  scanDiagrams,
} from '../../src/features/diagram-panel'
import { getSettingsController, initLiveSettings } from '../../src/settings/store'
import { setSharedObserverHub } from '../../src/features/observer-hub'

function turnWithMermaid(source: string, language = 'language-mermaid'): HTMLElement {
  const root = document.createElement('div')
  root.setAttribute('data-scope-id', 'turn')
  const body = document.createElement('div')
  body.setAttribute('data-subtree', 'aimc')
  const pre = document.createElement('pre')
  const code = document.createElement('code')
  code.className = language
  code.textContent = source
  pre.append(code)
  body.append(pre)
  root.append(body)
  document.body.append(root)
  return root
}

function memorySettings(): void {
  const raw: Record<string, unknown> = {}
  void initLiveSettings({
    ports: {
      async get(key: string) {
        return raw[key]
      },
      async set(key: string, value: unknown) {
        raw[key] = value
      },
      async remove(key: string) {
        delete raw[key]
      },
      onChange() {
        return () => undefined
      },
    },
  })
}

function ctxFixture() {
  return {
    adapter: undefined,
    log: { warn: () => undefined, info: () => undefined, debug: () => undefined },
    rpc: vi.fn(),
    scheduler: (fn: () => void) => fn(),
    ui: { notify: vi.fn() },
    settings: undefined as unknown as never,
  } as unknown as Parameters<typeof initDiagrams>[0]
}

describe('M135 · diagram viewer (DOM)', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    setSharedObserverHub(null)
    memorySettings()
  })

  afterEach(() => {
    disposeDiagrams()
    document.body.innerHTML = ''
    setSharedObserverHub(null)
  })

  it('mounts a shadow viewer before the mermaid code card and leaves the block untouched', () => {
    const root = turnWithMermaid('flowchart LR\nA[Start] --> B{Ok?}')
    const pre = root.querySelector('pre') as HTMLPreElement
    const codeText = pre.querySelector('code')?.textContent

    const dispose = initDiagrams(ctxFixture())
    scanDiagrams()

    const viewer = root.querySelector(`[${DIAGRAM_VIEWER_ATTR}]`)
    expect(viewer).not.toBeNull()
    expect(viewer?.shadowRoot).not.toBeNull()
    const svg = viewer?.shadowRoot?.querySelector('svg')
    expect(svg?.getAttribute('role')).toBe('img')
    // the toolbar is real buttons with labels
    const buttons = Array.from(viewer?.shadowRoot?.querySelectorAll('button') ?? [])
    expect(buttons.length).toBeGreaterThanOrEqual(4)
    for (const b of buttons) expect(b.getAttribute('aria-label')).toBeTruthy()
    // the original code block is byte-identical (no DOM mutation)
    expect(pre.querySelector('code')?.textContent).toBe(codeText)
    // the scan is stamped: a second scan adds no duplicate viewer
    scanDiagrams()
    expect(root.querySelectorAll(`[${DIAGRAM_VIEWER_ATTR}]`).length).toBe(1)
    dispose()
    expect(root.querySelector(`[${DIAGRAM_VIEWER_ATTR}]`)).toBeNull()
  })

  it('never injects a dangerous node even for a hostile diagram source', () => {
    const root = turnWithMermaid('flowchart TD\nA[<img src=x onerror=alert(1)>] --> B')
    const dispose = initDiagrams(ctxFixture())
    scanDiagrams()
    const shadow = root.querySelector(`[${DIAGRAM_VIEWER_ATTR}]`)?.shadowRoot
    const svg = shadow?.querySelector('svg')
    expect(svg).not.toBeNull()
    // no executable or external-reference node anywhere in the shadow
    expect(shadow?.querySelector('script')).toBeNull()
    expect(shadow?.querySelector('img')).toBeNull()
    expect(shadow?.querySelector('iframe')).toBeNull()
    expect(shadow?.querySelector('foreignObject')).toBeNull()
    expect(svg?.innerHTML.toLowerCase()).not.toContain('onerror')
    expect(svg?.innerHTML.toLowerCase()).not.toContain('<img')
    // the label text itself was stripped before escaping (text-only labels)
    expect(svg?.textContent ?? '').not.toContain('alert(1)')
    dispose()
  })

  it('content-detects diagrams on untaged code blocks (dot)', () => {
    const root = turnWithMermaid('digraph D {\n  a -> b\n}', 'language-text')
    const dispose = initDiagrams(ctxFixture())
    scanDiagrams()
    expect(root.querySelector(`[${DIAGRAM_VIEWER_ATTR}]`)).not.toBeNull()
    dispose()
  })

  it('skips non-diagram code blocks entirely', () => {
    const root = turnWithMermaid('def f():\n    return 1', 'language-python')
    const dispose = initDiagrams(ctxFixture())
    scanDiagrams()
    expect(root.querySelector(`[${DIAGRAM_VIEWER_ATTR}]`)).toBeNull()
    dispose()
  })

  it('does nothing when the kill switch features.diagrams is off', async () => {
    const root = turnWithMermaid('flowchart LR\nA[Start] --> B{Ok?}')
    const controller = getSettingsController()
    await controller.ready()
    await controller.applyPatch({ features: { diagrams: false } })
    const dispose = initDiagrams(ctxFixture())
    scanDiagrams()
    expect(root.querySelector(`[${DIAGRAM_VIEWER_ATTR}]`)).toBeNull()
    dispose()
  })

  it('edit mode rerenders live and reports parse failures honestly', () => {
    vi.useFakeTimers()
    try {
      const root = turnWithMermaid('flowchart LR\nA --> B')
      const dispose = initDiagrams(ctxFixture())
      scanDiagrams()
      const shadow = root.querySelector(`[${DIAGRAM_VIEWER_ATTR}]`)?.shadowRoot as ShadowRoot
      const edit = Array.from(shadow.querySelectorAll('button')).find(
        (b) => b.getAttribute('aria-label')?.includes('Edit') ?? false
      )
      expect(edit).toBeDefined()
      edit!.click()
      const area = shadow.querySelector('textarea')
      expect(area).not.toBeNull()
      area!.value = 'sequenceDiagram\nAlice->>Bob: hi'
      area!.dispatchEvent(new Event('input'))
      vi.advanceTimersByTime(400)
      const status = shadow.querySelector('[role="status"]')
      expect(status?.textContent).toContain('unsupported-diagram-kind')
      area!.value = 'flowchart LR\nX --> Y --> Z'
      area!.dispatchEvent(new Event('input'))
      vi.advanceTimersByTime(400)
      expect(status?.textContent ?? '').not.toContain('unsupported-diagram-kind')
      expect(shadow.querySelector('svg')).not.toBeNull()
      dispose()
    } finally {
      vi.useRealTimers()
    }
  })
})
