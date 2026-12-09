/**
 * ocr-preview-card — the M130 OCR preview (DOM tests).
 *
 *   M130 (milestones/M130.md): "Provide on-device OCR for screenshots and
 *   simple diagram descriptions, and annotation tools before attaching."
 *
 * Scope lines pinned here (quoted verbatim from the milestone):
 *   "Preview recognized text with confidence; attach text and/or image." —
 *     the card renders the recognized lines into an editable textarea with
 *     the confidence summary, and the three attach actions ride the pure
 *     planOcrAttach (text / image / both).
 *   "Annotation tools (arrow, box, blur) integrated." — a blurred region
 *     is excluded from the recognized text AND destroyed in the attached
 *     pixels (the same irreversible kernel).
 *   "All local." — the opt-in gate answers the card before any decode
 *     happens; nothing fetches, nothing stores.
 *
 * The card's promise resolves when it CLOSES (the intake flow awaits it
 * while the crop overlay stays up), so every test starts the promise,
 * drives the rendered card, and awaits it after the closing action.
 *
 * Test plan line "UI tests." → the suites below; the OCR eval itself is
 * pinned in the unit suite (runOcrEval ≥ 95%) and re-measured by the bench.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  closeOcrPreview,
  getOpenOcrPreview,
  openOcrPreview,
  type OcrPreviewDeps,
} from '../../src/features/ocr-preview-card'
import { initLiveSettings, getSettingsSnapshot } from '../../src/settings/store'
import { renderTextToRgba } from '../../src/features/image-intake'

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function cardDeps(overrides: Partial<OcrPreviewDeps> = {}): OcrPreviewDeps {
  const shot = renderTextToRgba(['const ready = true', 'launch(cfg)'])
  return {
    bytes: new Uint8Array(8),
    width: shot.width,
    height: shot.height,
    annotations: [],
    notify: vi.fn(),
    decode: async () => ({ rgba: shot.rgba, width: shot.width, height: shot.height }),
    attachImage: vi.fn(() => true),
    insertText: vi.fn(() => 'inserted' as const),
    clipboard: { writeText: vi.fn(async () => {}) },
    fileName: 'screenshot-20290809.png',
    onDone: vi.fn(),
    ...overrides,
  }
}

async function settingsWithOcr(on: boolean): Promise<void> {
  const controller = initLiveSettings({
    ports: {
      area: {
        async get() {
          return undefined
        },
        async set() {},
        async remove() {},
        onChange() {
          return () => undefined
        },
      },
    },
  })
  await controller.ready()
  await controller.applyPatch({ imageIntake: { ...getSettingsSnapshot().imageIntake, ocr: on } })
}

function shadowCard(): { card: HTMLElement; shadow: ShadowRoot } {
  const host = document.querySelector('vexel-ocr-preview')!
  const shadow = host.shadowRoot as ShadowRoot
  return { card: shadow.querySelector('.card')!, shadow }
}

function buttonIn(card: HTMLElement, label: string): HTMLButtonElement {
  const btn = Array.from(card.querySelectorAll('button')).find((b) => b.textContent === label)
  if (!btn) throw new Error('missing button ' + label)
  return btn as HTMLButtonElement
}

// ---------------------------------------------------------------------------
// The card (test plan: "UI tests.")
// ---------------------------------------------------------------------------

describe('M130 OCR preview card (scope: "Preview recognized text with confidence; attach text and/or image.")', () => {
  beforeEach(() => {
    document.body.replaceChildren()
  })
  afterEach(() => {
    closeOcrPreview()
  })

  it('renders the recognized text with the confidence summary', async () => {
    await settingsWithOcr(true)
    const done = openOcrPreview(cardDeps())
    await vi.waitFor(() => {
      const { card } = shadowCard()
      const editor = card.querySelector('.editor') as HTMLTextAreaElement
      expect(editor.value).toContain('const ready = true')
      expect(editor.value).toContain('launch(cfg)')
      const conf = card.querySelector('.conf') as HTMLElement
      expect(conf.textContent).toMatch(/100%/)
    })
    buttonIn(shadowCard().card, 'Cancel').click()
    await done
  })

  it('excludes a blurred region from recognition and destroys its pixels', async () => {
    await settingsWithOcr(true)
    const shot = renderTextToRgba(['const ready = true', 'launch(cfg)'])
    // Line 1 occupies rows ~4-11; a 12-row blur hides exactly that line.
    const blurRect = { x: 0, y: 0, width: shot.width, height: 12 }
    const frame = {
      rgba: Uint8ClampedArray.from(shot.rgba),
      width: shot.width,
      height: shot.height,
    }
    const pristine = Array.from(frame.rgba)
    const done = openOcrPreview(
      cardDeps({
        annotations: [{ kind: 'blur', rect: blurRect }],
        decode: async () => frame,
      })
    )
    await vi.waitFor(() => {
      const editor = shadowCard().card.querySelector('.editor') as HTMLTextAreaElement
      // The first line rode under the blur — only the second is recognized.
      expect(editor.value).not.toContain('const ready = true')
      expect(editor.value).toContain('launch(cfg)')
    })
    // The attached pixels carry the same destruction (the blurred line's
    // ink is gone from the frame).
    expect(Array.from(frame.rgba)).not.toEqual(pristine)
    buttonIn(shadowCard().card, 'Cancel').click()
    await done
  })

  it('attaches the EDITED text only', async () => {
    await settingsWithOcr(true)
    const insertText = vi.fn(() => 'inserted' as const)
    const attachImage = vi.fn(() => true)
    const onDone = vi.fn()
    const done = openOcrPreview(cardDeps({ insertText, attachImage, onDone }))
    await vi.waitFor(() => {
      const editor = shadowCard().card.querySelector('.editor') as HTMLTextAreaElement
      expect(editor.value).toContain('const ready = true')
    })
    const editor = shadowCard().card.querySelector('.editor') as HTMLTextAreaElement
    editor.value = 'edited text only'
    buttonIn(shadowCard().card, 'Attach text').click()
    await done
    expect(insertText).toHaveBeenCalledWith('edited text only')
    expect(attachImage).not.toHaveBeenCalled()
    expect(getOpenOcrPreview()).toBeNull()
  })

  it('attaches the image only as a File', async () => {
    await settingsWithOcr(true)
    const insertText = vi.fn(() => 'inserted' as const)
    const attachImage = vi.fn(() => true)
    const onDone = vi.fn()
    const done = openOcrPreview(cardDeps({ insertText, attachImage, onDone }))
    await vi.waitFor(() => {
      expect((shadowCard().card.querySelector('.editor') as HTMLTextAreaElement).value).not.toBe('')
    })
    buttonIn(shadowCard().card, 'Attach image').click()
    await done
    expect(attachImage).toHaveBeenCalledTimes(1)
    const file = (attachImage.mock.calls[0] as unknown as [File])[0]
    expect(file.name).toBe('screenshot-20290809.png')
    expect(file.type).toBe('image/png')
    expect(insertText).not.toHaveBeenCalled()
    expect(onDone).toHaveBeenCalledTimes(1)
  })

  it('attaches both on the both action', async () => {
    await settingsWithOcr(true)
    const insertText = vi.fn(() => 'inserted' as const)
    const attachImage = vi.fn(() => true)
    const onDone = vi.fn()
    const done = openOcrPreview(cardDeps({ insertText, attachImage, onDone }))
    await vi.waitFor(() => {
      expect((shadowCard().card.querySelector('.editor') as HTMLTextAreaElement).value).not.toBe('')
    })
    buttonIn(shadowCard().card, 'Attach both').click()
    await done
    expect(insertText).toHaveBeenCalled()
    expect(attachImage).toHaveBeenCalled()
    expect(onDone).toHaveBeenCalledTimes(1)
  })

  it('falls back to the clipboard when no composer exists', async () => {
    await settingsWithOcr(true)
    const clipboard = { writeText: vi.fn(async () => {}) }
    const done = openOcrPreview(cardDeps({ insertText: vi.fn(() => 'copied' as const), clipboard }))
    await vi.waitFor(() => {
      expect((shadowCard().card.querySelector('.editor') as HTMLTextAreaElement).value).not.toBe('')
    })
    buttonIn(shadowCard().card, 'Attach text').click()
    await done
    await vi.waitFor(() => expect(clipboard.writeText).toHaveBeenCalled())
  })

  it('answers the opt-in gate before any decode', async () => {
    await settingsWithOcr(false)
    const decode = vi.fn(async () => {
      const shot = renderTextToRgba(['x'])
      return { rgba: shot.rgba, width: shot.width, height: shot.height }
    })
    const notify = vi.fn()
    await openOcrPreview(cardDeps({ decode, notify }))
    expect(decode).not.toHaveBeenCalled()
    expect(notify).toHaveBeenCalled()
    expect(getOpenOcrPreview()).toBeNull()
  })

  it('closes on Escape and resolves', async () => {
    await settingsWithOcr(true)
    const done = openOcrPreview(cardDeps())
    await vi.waitFor(() => expect(getOpenOcrPreview()).not.toBeNull())
    const host = document.querySelector('vexel-ocr-preview')!
    host.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await done
    expect(getOpenOcrPreview()).toBeNull()
    expect(document.querySelector('vexel-ocr-preview')).toBeNull()
  })

  it('degrades honestly when the frame cannot be decoded', async () => {
    await settingsWithOcr(true)
    const notify = vi.fn()
    await openOcrPreview(cardDeps({ decode: async () => null, notify }))
    expect(notify).toHaveBeenCalled()
    expect(getOpenOcrPreview()).toBeNull()
  })

  it('marks a diagram-shaped capture honestly', async () => {
    await settingsWithOcr(true)
    const shot = renderTextToRgba(['Start', 'End'])
    // Left-anchor the same pixels on a much wider canvas: a diagram-ish
    // extreme aspect (the pure describeDiagramCapture decides on the
    // dimensions + the label shapes, never inventing structure).
    const wide = shot.width * 8
    const rgba = new Uint8ClampedArray(wide * shot.height * 4).fill(250)
    for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255
    for (let y = 0; y < shot.height; y++) {
      rgba.set(shot.rgba.subarray(y * shot.width * 4, (y + 1) * shot.width * 4), y * wide * 4)
    }
    const done = openOcrPreview(
      cardDeps({
        decode: async () => ({ rgba, width: wide, height: shot.height }),
        width: wide,
      })
    )
    await vi.waitFor(() => {
      const note = shadowCard().card.querySelector('.note') as HTMLElement
      expect(note.textContent).toContain('diagram')
    })
    buttonIn(shadowCard().card, 'Cancel').click()
    await done
  })
})
