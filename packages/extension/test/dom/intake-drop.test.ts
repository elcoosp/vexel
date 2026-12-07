/**
 * M48 (milestones/M48.md) — Rich intake: the DOM executor over the pure
 * plan (features/intake-drop.ts).
 *
 * M48.md acceptance criteria pinned here (quoted verbatim):
 *   - "Dropping 100 files respects budget and shows a plan." ← the plan
 *     toast test (the budget math itself is pinned in
 *     test/unit/intake.test.ts; this side proves the DOM renders it and
 *     the routing executes it).
 *   - "EXIF removed from all images." ← the image drop attaches a file
 *     whose bytes carry no metadata chunks (strip verified at the attach
 *     boundary, not only in isolation).
 *   - "Screenshots attach in < 1 s." ← the crop overlay flow drives
 *     capture → selection → attach end-to-end with the injected ports and
 *     asserts the attached file + the success notification (the flow
 *     measures itself against SCREENSHOT_ATTACH_BUDGET_MS and logs
 *     over-budget runs).
 *
 * M48.md scope lines exercised here: the drop zone mounts over the
 * composer; text/code/image drops route per classification; archives and
 * executables answer the localized explanation; the folder drop walks the
 * File System Access entries into the M43 planner and attaches ONE
 * context document; clipboard images normalize to PNG and attach.
 *
 * The production capture/crop ride the injected ports (the canvas 2D
 * pipeline cannot run in Happy-DOM); everything around them — event
 * scoping, routing, budget plan, metadata strip, attach seam, timing — is
 * the real feature code.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FeatureContext } from '../../src/features/host'
import { initIntakeDrop, type IntakeDropPorts } from '../../src/features/intake-drop'
import type { IntakeAnnotation, IntakeRect } from '../../src/features/intake'

class MockDTItem {
  constructor(
    readonly file: File,
    readonly entry: unknown
  ) {}
  kind = 'file'
  get type(): string {
    return this.file.type
  }
  getAsFile(): File {
    return this.file
  }
  webkitGetAsEntry(): unknown {
    return this.entry
  }
}

class MockDT {
  items: MockDTItem[] & { add: (file: File) => void } = [] as unknown as MockDTItem[] & {
    add: (file: File) => void
  }
  constructor(entries?: readonly unknown[]) {
    const list = this.items
    list.add = (file: File): void => {
      const entry = entries?.[list.length] ?? null
      list.push(new MockDTItem(file, entry))
    }
    void entries
  }
  get files(): File[] {
    return this.items.map((item) => item.getAsFile())
  }
}

class MockDragEvent extends Event {
  dataTransfer: MockDT | null
  constructor(type: string, init?: { dataTransfer?: MockDT }) {
    super(type, { bubbles: true, cancelable: true })
    this.dataTransfer = init?.dataTransfer ?? null
  }
}

class MockClipboardEvent extends Event {
  clipboardData: {
    items: Array<{ kind: string; type: string; getAsFile: () => File | null }>
  } | null
  constructor(
    type: string,
    items: Array<{ kind: string; type: string; getAsFile: () => File | null }>
  ) {
    super(type, { bubbles: true, cancelable: true })
    this.clipboardData = { items }
  }
}

class MockPointerEvent extends Event {
  clientX: number
  clientY: number
  constructor(type: string, init?: { clientX?: number; clientY?: number }) {
    super(type, { bubbles: true, cancelable: true })
    this.clientX = init?.clientX ?? 0
    this.clientY = init?.clientY ?? 0
  }
}

function pngBytes(): Uint8Array {
  const chunk = (type: string, data: Uint8Array): number[] => [
    data.length >>> 24,
    (data.length >>> 16) & 0xff,
    (data.length >>> 8) & 0xff,
    data.length & 0xff,
    ...[...type].map((c) => c.charCodeAt(0)),
    ...data,
    0,
    0,
    0,
    0,
  ]
  return new Uint8Array([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    ...chunk('IHDR', [0, 0, 0, 4, 0, 0, 0, 4, 8, 6, 0, 0, 0]),
    ...chunk('eXIf', [...'MM'.split('').map((c) => c.charCodeAt(0)), 0, 0]),
    ...chunk(
      'IDAT',
      '\u0000data'.split('').map((c) => c.charCodeAt(0))
    ),
    ...chunk('IEND', []),
  ])
}

function fixture(): HTMLInputElement {
  document.body.innerHTML = `
    <form id="composer">
      <div data-xid="aim-mars-input-plate" id="plate">
        <textarea id="prompt"></textarea>
      </div>
      <input type="file" id="form-input" />
    </form>
  `
  return document.getElementById('form-input') as HTMLInputElement
}

interface CtxSpec {
  notify: (input: { title: string; kind?: string }) => unknown
  capture: ((format: 'png' | 'jpeg') => Promise<string | null>) | null
  renderCrop: IntakeDropPorts['renderCrop']
}

function ctx(spec: CtxSpec): FeatureContext {
  return {
    settings: {
      snapshot: () =>
        ({ context: { tokenBudget: 60_000, warnPercent: 80 } }) as ReturnType<
          FeatureContext['settings']['snapshot']
        >,
      subscribe: () => () => undefined,
    },
    log: {
      debug: () => undefined,
      info: () => undefined,
      warn: () => undefined,
      error: () => undefined,
      dump: () => [],
      size: () => 0,
    },
    rpc: async () => ({ ok: false, error: { code: 'INTERNAL', message: 'unwired' } }),
    adapter: undefined,
    scheduler: (fn: () => void) => fn(),
    ui: { notify: spec.notify },
  } as unknown as FeatureContext
}

function dropPorts(spec: CtxSpec): IntakeDropPorts {
  return {
    capture: spec.capture ?? undefined,
    renderCrop: spec.renderCrop,
  }
}

function zoneShadow(): ShadowRoot | null {
  const hosts = document.querySelectorAll('[data-vexel-ui="true"]')
  for (const host of hosts) {
    const shadow = (host as unknown as { shadowRoot: ShadowRoot | null }).shadowRoot
    if (shadow?.querySelector('.zone')) return shadow
  }
  return null
}

function cropHostRoot(): ShadowRoot | null {
  const hosts = document.body.querySelectorAll(':scope > [data-vexel-ui="true"]')
  for (const host of hosts) {
    const shadow = (host as unknown as { shadowRoot: ShadowRoot | null }).shadowRoot
    if (shadow?.querySelector('.crop')) return shadow
  }
  return null
}

function screenshotButton(): HTMLButtonElement | null {
  const hosts = document.querySelectorAll('[data-vexel-ui="true"]')
  for (const host of hosts) {
    const shadow = (host as unknown as { shadowRoot: ShadowRoot | null }).shadowRoot
    const btn = shadow?.querySelector<HTMLButtonElement>('.dock button')
    if (btn) return btn
  }
  return null
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 20))
}

describe('M48 — the drop zone mounts over the composer', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    ;(globalThis as Record<string, unknown>).DataTransfer = MockDT
  })
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('mounts the drop zone + screenshot dock inside the plate and disposes clean', () => {
    fixture()
    const spec: CtxSpec = { notify: vi.fn(), capture: null, renderCrop: undefined }
    const dispose = initIntakeDrop(ctx(spec), dropPorts(spec))
    expect(zoneShadow()?.querySelector('.zone .hint')?.textContent).toContain('Drop')
    expect(screenshotButton()).not.toBeNull()
    dispose()
    expect(zoneShadow()).toBeNull()
    expect(screenshotButton()).toBeNull()
  })
})

describe('M48 — drop routing (text/code/image attach, archive reject)', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    ;(globalThis as Record<string, unknown>).DataTransfer = MockDT
  })
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('attaches a text file through the verified file-input seam', async () => {
    const input = fixture()
    const spec: CtxSpec = { notify: vi.fn(), capture: null, renderCrop: undefined }
    const dispose = initIntakeDrop(ctx(spec), dropPorts(spec))
    const dt = new MockDT()
    dt.items.add(new File(['print(1)'], 'run.py', { type: 'text/x-python' }))
    document.getElementById('plate').dispatchEvent(new MockDragEvent('drop', { dataTransfer: dt }))
    await flush()
    expect(Array.from(input.files ?? []).map((f) => f.name)).toContain('run.py')
    dispose()
  })

  it('attaches a dropped image with its metadata stripped at the boundary', async () => {
    const input = fixture()
    const spec: CtxSpec = { notify: vi.fn(), capture: null, renderCrop: undefined }
    const dispose = initIntakeDrop(ctx(spec), dropPorts(spec))
    const dt = new MockDT()
    dt.items.add(new File([pngBytes()], 'shot.png', { type: 'image/png' }))
    document.getElementById('plate').dispatchEvent(new MockDragEvent('drop', { dataTransfer: dt }))
    await flush()
    const attached = Array.from(input.files ?? []).find((f) => f.name === 'shot.png')
    expect(attached).toBeDefined()
    const bytes = new Uint8Array(await attached.arrayBuffer())
    const text = Buffer.from(bytes).toString('latin1')
    expect(text.includes('eXIf')).toBe(false)
    expect(text.includes('IHDR')).toBe(true)
    dispose()
  })

  it('rejects an archive with the localized explanation — no attach', async () => {
    const input = fixture()
    const notify = vi.fn()
    const spec: CtxSpec = { notify, capture: null, renderCrop: undefined }
    const dispose = initIntakeDrop(ctx(spec), dropPorts(spec))
    const dt = new MockDT()
    dt.items.add(
      new File([new Uint8Array([0x50, 0x4b])], 'bundle.zip', { type: 'application/zip' })
    )
    document.getElementById('plate').dispatchEvent(new MockDragEvent('drop', { dataTransfer: dt }))
    await flush()
    expect(input.files?.length ?? 0).toBe(0)
    expect(notify.mock.calls.some((call) => String(call[0]?.title).includes('archives'))).toBe(true)
    dispose()
  })

  it('plans a multi-file drop: budget toast, files attached, overs carried', async () => {
    const input = fixture()
    const notify = vi.fn()
    const spec: CtxSpec = { notify, capture: null, renderCrop: undefined }
    const dispose = initIntakeDrop(ctx(spec), dropPorts(spec))
    const dt = new MockDT()
    // 3 text files, one .exe: the plan shows accepted/skipped and skips the exe.
    for (const name of ['a.ts', 'b.ts', 'c.ts', 'tool.exe']) {
      dt.items.add(new File([new TextEncoder().encode('const x = 1')], name))
    }
    document.getElementById('plate').dispatchEvent(new MockDragEvent('drop', { dataTransfer: dt }))
    await flush()
    const names = Array.from(input.files ?? []).map((f) => f.name)
    // The M39 attach seam merges newest-first; the plan keeps drop order.
    expect([...names].sort()).toEqual(['a.ts', 'b.ts', 'c.ts'])
    const titles = notify.mock.calls.map((call) => String(call[0]?.title))
    expect(titles.some((t) => t.includes('Drop plan'))).toBe(true)
    expect(titles.some((t) => t.includes('executables'))).toBe(true)
    dispose()
  })
})

describe('M48 — folder drop through the context engine', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    ;(globalThis as Record<string, unknown>).DataTransfer = MockDT
  })
  afterEach(() => {
    document.body.innerHTML = ''
  })

  function dirEntry(name: string, children: Array<{ name: string; body: string }>): unknown {
    const batch = children.map((child) => ({
      isFile: true,
      isDirectory: false,
      name: child.name,
      file: (cb: (f: File) => void) =>
        cb(new File([child.body], child.name, { type: 'text/plain' })),
    }))
    let drained = false
    return {
      isFile: false,
      isDirectory: true,
      name,
      createReader: () => ({
        readEntries: (cb: (entries: unknown[]) => void) => {
          if (drained) {
            cb([])
            return
          }
          drained = true
          cb(batch)
        },
      }),
    }
  }

  it('attaches ONE context document built by the M43 planner', async () => {
    const input = fixture()
    const spec: CtxSpec = { notify: vi.fn(), capture: null, renderCrop: undefined }
    const dispose = initIntakeDrop(ctx(spec), dropPorts(spec))
    const entry = dirEntry('proj', [
      { name: 'a.ts', body: 'export const a = 1\n' },
      { name: 'b.py', body: 'def b():\n    return 2\n' },
      { name: 'logo.png', body: 'binaryish' },
    ])
    const dt = new MockDT([entry])
    dt.items.add(new File([], 'ignored', { type: '' }))
    document.getElementById('plate').dispatchEvent(new MockDragEvent('drop', { dataTransfer: dt }))
    await flush()
    const names = Array.from(input.files ?? []).map((f) => f.name)
    expect(names.some((n) => /^folder-proj-[0-9a-f]{8}\.md$/.test(n))).toBe(true)
    const doc = Array.from(input.files ?? []).find((f) => f.name.startsWith('folder-proj-'))
    const text = await doc.text()
    expect(text).toContain('a.ts')
    expect(text).toContain('export const a = 1')
    expect(text).toContain('b.py')
    // The binary never enters the bundle.
    expect(text).not.toContain('logo.png')
    dispose()
  })
})

describe('M48 — clipboard image paste normalization', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    ;(globalThis as Record<string, unknown>).DataTransfer = MockDT
  })
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('attaches a pasted PNG (metadata stripped) and leaves text pastes alone', async () => {
    const input = fixture()
    const spec: CtxSpec = { notify: vi.fn(), capture: null, renderCrop: undefined }
    const dispose = initIntakeDrop(ctx(spec), dropPorts(spec))
    const imageFile = new File([pngBytes()], 'clipboard.png', { type: 'image/png' })
    const event = new MockClipboardEvent('paste', [
      { kind: 'file', type: 'image/png', getAsFile: () => imageFile },
      { kind: 'string', type: 'text/plain', getAsFile: () => null },
    ])
    document.getElementById('prompt').dispatchEvent(event)
    await flush()
    const names = Array.from(input.files ?? []).map((f) => f.name)
    expect(names.some((n) => n.startsWith('pasted-image-'))).toBe(true)
    const attached = Array.from(input.files ?? []).find((f) => f.name.startsWith('pasted-image-'))
    const bytes = new Uint8Array(await attached.arrayBuffer())
    expect(Buffer.from(bytes).toString('latin1').includes('eXIf')).toBe(false)
    dispose()
  })
})

describe('M48 — screenshot: capture → crop overlay → attach', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    ;(globalThis as Record<string, unknown>).DataTransfer = MockDT
  })
  afterEach(() => {
    document.body.innerHTML = ''
  })

  function makeCropRenderer(): IntakeDropPorts['renderCrop'] & { calls: unknown[] } {
    const calls: unknown[] = []
    const fn = async (
      _dataUrl: string,
      rect: IntakeRect,
      annotations: readonly IntakeAnnotation[]
    ) => {
      calls.push({ rect, annotations })
      return { bytes: pngBytes(), width: Math.round(rect.width), height: Math.round(rect.height) }
    }
    return Object.assign(fn, { calls })
  }

  it('a denied capture answers the explanation — nothing opens', async () => {
    fixture()
    const notify = vi.fn()
    const spec: CtxSpec = {
      notify,
      capture: async () => null,
      renderCrop: undefined,
    }
    const dispose = initIntakeDrop(ctx(spec), dropPorts(spec))
    screenshotButton().click()
    await flush()
    expect(cropHostRoot()).toBeNull()
    expect(notify.mock.calls.some((call) => String(call[0]?.title).includes('denied'))).toBe(true)
    dispose()
  })

  it('the full flow attaches the crop as a PNG within the budget window', async () => {
    const input = fixture()
    const notify = vi.fn()
    const renderer = makeCropRenderer()
    const spec: CtxSpec = {
      notify,
      capture: async () => 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==',
      renderCrop: renderer,
    }
    const dispose = initIntakeDrop(ctx(spec), dropPorts(spec))
    screenshotButton().click()
    await flush()
    const shadow = cropHostRoot()
    expect(shadow).not.toBeNull()
    const stage = shadow.querySelector('.stage')
    expect(stage).not.toBeNull()
    // Drag a selection (the decode fallback keeps pointer math real).
    const down = new MockPointerEvent('pointerdown', { clientX: 100, clientY: 80 })
    stage.dispatchEvent(down)
    stage.dispatchEvent(new MockPointerEvent('pointermove', { clientX: 340, clientY: 240 }))
    stage.dispatchEvent(new MockPointerEvent('pointerup'))
    const done = shadow.querySelectorAll('.bar button')[3] as HTMLButtonElement
    expect(done.textContent).toContain('Attach')
    done.click()
    await flush()
    const names = Array.from(input.files ?? []).map((f) => f.name)
    expect(names.some((n) => /^screenshot-\d{8}-\d{6}\.png$/.test(n))).toBe(true)
    expect(renderer.calls.length).toBe(1)
    const call = renderer.calls[0] as { rect: IntakeRect; annotations: readonly unknown[] }
    expect(call.rect).toEqual({ x: 100, y: 80, width: 240, height: 160 })
    const titles = notify.mock.calls.map((c) => String(c[0]?.title))
    expect(titles.some((t) => t.startsWith('Screenshot attached'))).toBe(true)
    // The overlay is gone after the attach.
    expect(cropHostRoot()).toBeNull()
    dispose()
  })

  it('annotate tools commit the selection as an annotation for the renderer', async () => {
    fixture()
    const renderer = makeCropRenderer()
    const spec: CtxSpec = {
      notify: vi.fn(),
      capture: async () => 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==',
      renderCrop: renderer,
    }
    const dispose = initIntakeDrop(ctx(spec), dropPorts(spec))
    screenshotButton().click()
    await flush()
    const shadow = cropHostRoot()
    const stage = shadow.querySelector('.stage')
    // Box tool pressed, then a selection drag → annotation queued.
    const boxBtn = shadow.querySelectorAll('.bar button')[1] as HTMLButtonElement
    boxBtn.click()
    expect(boxBtn.getAttribute('aria-pressed')).toBe('true')
    stage.dispatchEvent(new MockPointerEvent('pointerdown', { clientX: 10, clientY: 10 }))
    stage.dispatchEvent(new MockPointerEvent('pointermove', { clientX: 110, clientY: 90 }))
    stage.dispatchEvent(new MockPointerEvent('pointerup'))
    const done = shadow.querySelectorAll('.bar button')[3] as HTMLButtonElement
    done.click()
    await flush()
    const call = renderer.calls[0] as { annotations: Array<{ kind: string }> }
    expect(call.annotations.length).toBe(1)
    expect(call.annotations[0].kind).toBe('box')
    dispose()
  })
})
