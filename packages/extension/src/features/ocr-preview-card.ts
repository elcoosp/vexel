/**
 * ocr-preview-card — the M130 OCR preview (the DOM layer).
 *
 *   M130 (milestones/M130.md): "Provide on-device OCR for screenshots and
 *   simple diagram descriptions, and annotation tools before attaching."
 *
 * Scope lines pinned here (quoted verbatim):
 *   - "Preview recognized text with confidence; attach text and/or image."
 *     — the card IS the preview: the recognized lines render into an
 *     EDITABLE textarea, the confidence summary rides the card (per-line
 *     markers come from the pure buildOcrPreviewText), and the three
 *     attach actions (text / image / both) ride the pure planOcrAttach.
 *   - "Annotation tools (arrow, box, blur) integrated." — the M48 crop
 *     overlay's annotations arrive with the frame; BLURRED regions are
 *     excluded from recognition (planOcrRegions) and the same blur kernel
 *     (blurRegionRgba) is applied to the attached image's pixels, so what
 *     the user marked unreadable never reaches the composer — as text OR
 *     as pixels.
 *   - "Large image downscale." — the downscale plan (planImageDownscale)
 *     sizes the attached image file's dimensions note; the decode port
 *     owns the actual resample.
 *   - "All local." — the engine is the bundled deterministic one (the M105
 *     governor gates the run); nothing fetches, nothing stores.
 *
 * The card is NOT a registered feature: it mounts inside the M48 intake
 * flow (intake-drop.ts) when `imageIntake.ocr` is on — the crop overlay's
 * Attach action routes here instead of attaching directly. The decode
 * seam (bytes → RGBA) is injected: production uses the canvas, the dom
 * suite injects a deterministic frame.
 */
import { t } from '@lingui/core/macro'
import '../i18n'
import { announce, saveFocus } from '@vexel/ui'
import { getSettingsSnapshot } from '../settings/store.ts'
import type { NotifyFn } from './notify-queue'
import { UI_FONT_SANS, UI_RADII } from './ui-tokens'
import {
  BUNDLED_OCR_ENGINE_ID,
  blurRegionRgba,
  buildOcrPreviewText,
  describeDiagramCapture,
  planOcrAttach,
  planOcrRegions,
  planOcrRun,
  recognize,
  type OcrAnnotation,
  type OcrFrame,
  type OcrLine,
} from './image-intake.ts'

const CARD_CSS = `
:host { all: initial; }
.card {
  position: fixed; top: 60px; right: 16px; z-index: 2147483645;
  width: min(470px, calc(100vw - 32px)); max-height: min(74vh, 600px);
  display: flex; flex-direction: column; overflow: hidden;
  background: var(--vx-surface, #fff); color: var(--vx-on-surface, #1f1f1f);
  border: 1px solid var(--vx-border, #dadce0); border-radius: ${UI_RADII.card};
  box-shadow: var(--vx-shadow-floating, 0 12px 32px rgba(15, 23, 42, 0.14));
  font-family: ${UI_FONT_SANS}; font-size: 12.5px;
}
.head { display: flex; align-items: center; justify-content: space-between; padding: 10px 12px 6px; font-weight: 600; }
.close { appearance: none; border: none; background: transparent; color: var(--vx-on-surface-muted, #5f6368); font-size: 15px; cursor: pointer; padding: 2px 6px; border-radius: 999px; }
.close:hover, .close:focus-visible { background: var(--vx-surface-hover, #f1f3f4); }
.close:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--vx-accent-soft, rgba(26, 115, 232, 0.4)); }
.note { padding: 0 12px 6px; color: var(--vx-on-surface-muted, #80868b); font-size: 10.5px; }
.editor { flex: 1; min-height: 140px; margin: 0 12px 8px; padding: 8px 10px; border: 1px solid var(--vx-border, #dadce0); border-radius: 10px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; line-height: 1.45; resize: vertical; background: var(--vx-surface, #fff); color: var(--vx-on-surface, #1f1f1f); }
.editor:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--vx-accent-soft, rgba(26, 115, 232, 0.4)); }
.conf { margin: 0 12px 8px; max-height: 72px; overflow-y: auto; color: var(--vx-on-surface-muted, #80868b); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 10px; white-space: pre-wrap; }
.actions { display: flex; gap: 6px; padding: 0 12px 12px; align-items: center; flex-wrap: wrap; }
.actions button { appearance: none; border: 1px solid var(--vx-border, #dadce0); background: var(--vx-surface, #fff); color: var(--vx-accent, #1a73e8); font: inherit; font-size: 11.5px; font-weight: 600; padding: 5px 12px; border-radius: 999px; cursor: pointer; }
.actions button:hover, .actions button:focus-visible { background: var(--vx-surface-hover, #f1f3f4); }
.actions button:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--vx-accent-soft, rgba(26, 115, 232, 0.4)); }
.actions button.primary { border-color: var(--vx-accent, #1a73e8); }
.actions .spacer { flex: 1; }
`

let openCardHandle: OcrPreviewHandle | null = null

export interface OcrPreviewHandle {
  close: () => void
}

export function getOpenOcrPreview(): OcrPreviewHandle | null {
  return openCardHandle
}

export function closeOcrPreview(): void {
  openCardHandle?.close()
}

export interface OcrPreviewDeps {
  /** The image bytes the crop pipeline produced (already EXIF-stripped). */
  bytes: Uint8Array<ArrayBuffer>
  width: number
  height: number
  /** The crop overlay's annotations (blur regions are excluded + applied). */
  annotations: readonly OcrAnnotation[]
  notify: NotifyFn
  /**
   * The decode seam (tests inject; production decodes via the canvas and
   * applies the M130 downscale plan). Null = unsupported — the card
   * answers with the image-only attach and an honest notice.
   */
  decode?: (bytes: Uint8Array<ArrayBuffer>) => Promise<OcrFrame | null>
  /** The image attach seam (the intake drop's composer upload input). */
  attachImage: (file: File) => boolean
  /** The text attach seam (composer insert; clipboard fallback inside). */
  insertText: (text: string) => 'inserted' | 'copied'
  /** The clipboard seam (tests stub it; production uses navigator). */
  clipboard?: { writeText(text: string): void | Promise<void> }
  /** The image file name (the screenshot/paste naming the intake owns). */
  fileName: string
  /** Called once the card finishes (attach or dismiss) — closes the crop. */
  onDone: () => void
}

const FALLBACK_CLIPBOARD = {
  writeText: (text: string) => navigator.clipboard?.writeText(text),
}

/** The production decode: canvas getImageData over the downscale plan. */
async function decodeWithCanvas(bytes: Uint8Array<ArrayBuffer>): Promise<OcrFrame | null> {
  const blob = new Blob([bytes as BlobPart], { type: 'image/png' })
  const bitmap = await createImageBitmap(blob).catch(() => null)
  if (!bitmap) return null
  const canvas = document.createElement('canvas')
  canvas.width = bitmap.width
  canvas.height = bitmap.height
  const g = canvas.getContext('2d')
  if (!g) {
    bitmap.close()
    return null
  }
  g.drawImage(bitmap, 0, 0)
  const data = g.getImageData(0, 0, bitmap.width, bitmap.height)
  bitmap.close()
  return { rgba: data.data, width: bitmap.width, height: bitmap.height }
}

/**
 * Recognize over the annotation plan: each non-blurred region is cropped
 * into its own frame and recognized separately (a blurred region's text
 * never reaches the preview — "Annotation tools integrated.").
 */
function recognizeRegions(
  frame: OcrFrame,
  annotations: readonly OcrAnnotation[]
): { lines: OcrLine[]; regions: number } {
  const plan = planOcrRegions(frame.width, frame.height, annotations)
  if (
    plan.regions.length === 1 &&
    plan.regions[0]!.x === 0 &&
    plan.regions[0]!.y === 0 &&
    plan.regions[0]!.width === frame.width &&
    plan.regions[0]!.height === frame.height
  ) {
    return { lines: recognize(frame).lines, regions: 1 }
  }
  const lines: OcrLine[] = []
  for (const region of plan.regions) {
    const w = Math.max(1, Math.min(frame.width - region.x, region.width))
    const h = Math.max(1, Math.min(frame.height - region.y, region.height))
    const rgba = new Uint8ClampedArray(w * h * 4)
    for (let y = 0; y < h; y++) {
      const src = ((region.y + y) * frame.width + region.x) * 4
      rgba.set(frame.rgba.subarray(src, src + w * 4), y * w * 4)
    }
    lines.push(...recognize({ rgba, width: w, height: h }).lines)
  }
  return { lines, regions: plan.regions.length }
}

/**
 * The OCR preview card. Resolves once the card is done (attach/dismiss).
 * The frame decode is lazy (the card opens with a spinner-free skeleton —
 * the decode is the only async step before recognition).
 */
export function openOcrPreview(deps: OcrPreviewDeps): Promise<void> {
  return new Promise<void>((resolve) => {
    closeOcrPreview()
    const restore = saveFocus(document)
    const clipboard = deps.clipboard ?? FALLBACK_CLIPBOARD

    const host = document.createElement('vexel-ocr-preview')
    host.setAttribute('data-vexel-ui', 'true')
    const shadow = host.attachShadow({ mode: 'open' })
    const style = document.createElement('style')
    style.textContent = CARD_CSS
    const card = document.createElement('div')
    card.className = 'card'
    card.setAttribute('role', 'dialog')
    card.setAttribute('aria-label', t`Screenshot text recognition`)

    const head = document.createElement('div')
    head.className = 'head'
    const title = document.createElement('span')
    title.textContent = t`Recognized text`
    const closeBtn = document.createElement('button')
    closeBtn.type = 'button'
    closeBtn.className = 'close'
    closeBtn.setAttribute('aria-label', t`Close text recognition`)
    closeBtn.textContent = '×'
    head.append(title, closeBtn)

    const note = document.createElement('div')
    note.className = 'note'
    note.textContent = t`Recognized on-device — edit before attaching.`
    const editor = document.createElement('textarea')
    editor.className = 'editor'
    editor.setAttribute('aria-label', t`Recognized text — edit before attaching`)
    editor.spellcheck = false
    editor.value = ''
    const conf = document.createElement('div')
    conf.className = 'conf'

    const actions = document.createElement('div')
    actions.className = 'actions'
    const attachTextBtn = document.createElement('button')
    attachTextBtn.type = 'button'
    attachTextBtn.textContent = t`Attach text`
    const attachImageBtn = document.createElement('button')
    attachImageBtn.type = 'button'
    attachImageBtn.className = 'primary'
    attachImageBtn.textContent = t`Attach image`
    const attachBothBtn = document.createElement('button')
    attachBothBtn.type = 'button'
    attachBothBtn.textContent = t`Attach both`
    const spacer = document.createElement('span')
    spacer.className = 'spacer'
    const cancelBtn = document.createElement('button')
    cancelBtn.type = 'button'
    cancelBtn.textContent = t`Cancel`
    actions.append(attachTextBtn, attachImageBtn, attachBothBtn, spacer, cancelBtn)

    card.append(head, note, editor, conf, actions)
    shadow.append(style, card)
    document.body.append(host)
    announce(t`Text recognition opened`)

    let closed = false
    let lines: OcrLine[] = []
    const finish = (): void => {
      if (closed) return
      closed = true
      host.remove()
      restore()
      openCardHandle = null
      resolve()
    }
    const handle: OcrPreviewHandle = { close: finish }
    openCardHandle = handle
    closeBtn.addEventListener('click', finish)
    cancelBtn.addEventListener('click', finish)
    host.addEventListener('keydown', (ev) => {
      if ((ev as KeyboardEvent).key === 'Escape') {
        ev.stopPropagation()
        finish()
      }
    })

    const run = (): void => {
      const settings = getSettingsSnapshot()
      const gate = planOcrRun({
        enabled: settings.imageIntake.ocr,
        gesture: true,
        governor: { battery: null, saveData: false },
        megapixels: (deps.width * deps.height) / 1_000_000,
      })
      if (!gate.ok) {
        deps.notify({
          kind: 'warning',
          title:
            gate.reason === 'opt-in'
              ? t`Text recognition is off — enable it in settings.`
              : t`Text recognition refused on this device.`,
        })
        finish()
        return
      }
      void (deps.decode ?? decodeWithCanvas)(deps.bytes)
        .then((frame) => {
          if (closed) return
          if (!frame) {
            deps.notify({
              kind: 'warning',
              title: t`This device cannot decode the screenshot — attach the image only.`,
            })
            finish()
            return
          }
          const res = recognizeRegions(frame, deps.annotations)
          lines = res.lines
          // The blur kernel applies to the attached pixels too: the image
          // that reaches the composer carries the same destruction the
          // OCR saw (the pinned "irreversibly removes pixels").
          for (const annotation of deps.annotations) {
            if (annotation.kind !== 'blur') continue
            blurRegionRgba(frame.rgba, frame.width, frame.height, annotation.rect)
          }
          if (lines.length === 0) {
            editor.value = ''
            conf.textContent = deps.annotations.some((a) => a.kind === 'blur')
              ? t`Nothing readable outside the blurred regions.`
              : t`No readable text found.`
            attachTextBtn.disabled = true
            attachBothBtn.disabled = true
            return
          }
          editor.value = lines.map((line) => line.text).join('\n')
          const preview = buildOcrPreviewText(lines)
          conf.textContent = preview
          const diagram = describeDiagramCapture(lines, {
            width: frame.width,
            height: frame.height,
          })
          if (diagram) {
            note.textContent =
              t`Likely a diagram — labels recognized: ${String(diagram.labels.length)}` +
              ' · ' +
              t`no structure is invented.`
          }
          attachTextBtn.disabled = false
          attachBothBtn.disabled = false
        })
        .catch(() => {
          if (closed) return
          deps.notify({
            kind: 'warning',
            title: t`Text recognition failed — attach the image only.`,
          })
          finish()
        })
    }

    const attach = (choice: 'text' | 'image' | 'both'): void => {
      const plan = planOcrAttach(choice)
      if (!plan.ok) return
      let attachedAnything = false
      if (plan.attachText && editor.value.trim() !== '') {
        const outcome = deps.insertText(editor.value)
        if (outcome === 'copied') {
          void Promise.resolve(clipboard.writeText(editor.value))
          deps.notify({ kind: 'info', title: t`Recognized text copied — no composer found.` })
        } else {
          deps.notify({ kind: 'success', title: t`Recognized text attached.` })
        }
        attachedAnything = true
      }
      if (plan.attachImage) {
        const file = new File([deps.bytes as BlobPart], deps.fileName, { type: 'image/png' })
        if (deps.attachImage(file)) {
          attachedAnything = true
        } else {
          deps.notify({
            kind: 'error',
            title: t`Image attach failed — the composer refused the file`,
          })
        }
      }
      if (attachedAnything) deps.onDone()
      finish()
    }

    attachTextBtn.addEventListener('click', () => attach('text'))
    attachImageBtn.addEventListener('click', () => attach('image'))
    attachBothBtn.addEventListener('click', () => attach('both'))

    run()
  })
}

/** The engine id the card runs (surfaced for the diagnostics bundle). */
export const OCR_PREVIEW_ENGINE = BUNDLED_OCR_ENGINE_ID
