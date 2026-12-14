import { t } from '@lingui/core/macro'
import '../i18n'
import { planContext, sha256Hex } from '@vexel/core'
import type { SiteAdapter } from '../adapters/types'
import { getSettingsSnapshot } from '../settings/store.ts'
import { findComposerFileInput, uploadAsTextFile } from './file-upload'
import { optimizeBundleForAttach } from './context-optimizer'
import {
  FOLDER_MAX_DEPTH,
  FOLDER_MAX_ENTRIES,
  SCREENSHOT_ATTACH_BUDGET_MS,
  buildScreenshotFileName,
  classifyIntake,
  computeCropRect,
  planClipboardImage,
  planFolderIntake,
  planIntakeBatch,
  stripImageExif,
  type FolderEntrySpec,
  type IntakeItemSpec,
  type IntakeRect,
  type IntakeReason,
} from './intake'
import { planTabularAttach } from './data-intake.ts'
import type { OcrPreviewDeps } from './ocr-preview-card'
import type { FeatureContext } from './host'

/**
 * M48 (milestones/M48.md) — Rich intake: drag-drop, folders, images,
 * screenshots. The DOM executor over the pure `intake.ts` plan.
 *
 * M48.md scope lines wired here (quoted verbatim):
 *   "Drop zone over composer with type routing (text/code/image/archive)."
 *   "Folder drop through File System Access with the context engine."
 *   "Region screenshot via `chrome.tabCapture`/`captureVisibleTab` with
 *    crop UI and annotate (arrow/box/blur)."
 *   "Image compression and EXIF stripping."
 *   "Clipboard image paste normalization to PNG/WebP."
 *   "Reject executables and archives by default with explanation."
 *
 * Routing: every dropped item is classified by the pure module; images are
 * metadata-stripped and attached through the composer file input (the M39
 * DataTransfer seam), text/code files ride the verified
 * `uploadAsTextFile` attach, archives/executables/unknowns answer a
 * localized explanation (never a silent skip), and a folder drop walks the
 * File System Access entries into the M43 planner — one budgeted context
 * document attached as `folder-<name>-<hash>.md`. Text pastes are NOT
 * intercepted here (the M39 pipeline owns them); only clipboard IMAGES are
 * normalized (PNG/WebP) and attached.
 *
 * The screenshot flow captures the visible tab through the M2 protocol
 * (`intake.capture` → the background's `captureVisibleTab`, `activeTab`
 * granted by the very gesture that opened the crop overlay), crops and
 * annotates (arrow/box/blur) in a Shadow-DOM overlay, strips metadata and
 * attaches — measured against `SCREENSHOT_ATTACH_BUDGET_MS`.
 *
 * Every Vexel surface carries `data-vexel-ui="true"` and renders inside an
 * open ShadowRoot (AGENTS.md §3B). The overlay is a pure visual affordance
 * (pointer-events: none) — the drop still lands on the host composer, and
 * the composer-scoped handler routes it once.
 */

export interface IntakeDropPorts {
  /**
   * The capture seam (tests inject; production rides ctx.rpc
   * `intake.capture`). Null = the capture failed/was denied.
   */
  capture?: (format: 'png' | 'jpeg') => Promise<string | null>
  /** The clock (tests inject; production Date.now). */
  now?: () => number
  /**
   * The crop/annotate renderer (tests inject; production is the canvas
   * pipeline below). Null = rendering unsupported — the attach fails
   * closed with an explanation.
   */
  renderCrop?: (
    dataUrl: string,
    rect: IntakeRect,
    annotations: readonly IntakeAnnotation[]
  ) => Promise<{ bytes: Uint8Array<ArrayBuffer>; width: number; height: number } | null>
  /**
   * M130: the OCR preview seam (tests inject; production lazy-loads the
   * `ocr-preview-card` only when `imageIntake.ocr` is on). It owns the
   * attach decision (recognized text and/or the image); absent = attach
   * directly (the M48 behavior).
   */
  ocrPreview?: (deps: OcrPreviewDeps) => Promise<void>
}

export type IntakeAnnotationKind = 'arrow' | 'box' | 'blur'

export interface IntakeAnnotation {
  kind: IntakeAnnotationKind
  /** Image-pixel coordinates (already validated by computeCropRect). */
  rect: IntakeRect
}

const OVERLAY_CSS = `
.zone {
  position: absolute;
  inset: 0;
  pointer-events: none;
  display: none;
  align-items: center;
  justify-content: center;
  border: 2px dashed var(--vx-primary, #1a73e8);
  border-radius: 16px;
  background: color-mix(in srgb, var(--vx-primary, #1a73e8) 8%, transparent);
  z-index: 2147483645;
  box-sizing: border-box;
}
.zone.active { display: flex; }
.zone .hint {
  font-family: var(--vx-font-sans, "Google Sans", -apple-system, sans-serif);
  font-size: 13px;
  color: var(--vx-primary, #1a73e8);
  background: var(--vx-surface, #fff);
  border-radius: 999px;
  padding: 6px 14px;
  box-shadow: 0 2px 10px rgba(15, 23, 42, 0.18);
  max-width: 90%;
  text-align: center;
}
.dock {
  position: absolute;
  top: -28px;
  right: 8px;
  z-index: 2147483645;
}
.dock button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-family: var(--vx-font-sans, "Google Sans", -apple-system, sans-serif);
  font-size: 12px;
  color: var(--vx-on-surface, #1f1f1f);
  background: var(--vx-surface, #fff);
  border: 1px solid var(--vx-border, #dadce0);
  border-radius: 999px;
  padding: 4px 10px;
  cursor: pointer;
}
.dock button:hover { background: var(--vx-surface-muted, #f1f3f4); }
.crop {
  position: fixed;
  inset: 0;
  z-index: 2147483647;
  background: rgba(8, 12, 20, 0.86);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  font-family: var(--vx-font-sans, "Google Sans", -apple-system, sans-serif);
  color: var(--vx-on-surface, #1f1f1f);
}
.crop .stage-wrap {
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
}
.crop .stage {
  position: relative;
  max-width: 92vw;
  max-height: 78vh;
  cursor: crosshair;
  user-select: none;
}
.crop .stage img { display: block; max-width: 92vw; max-height: 78vh; }
.crop .sel {
  position: absolute;
  border: 2px dashed #ffd54f;
  background: rgba(255, 213, 79, 0.12);
  pointer-events: none;
  display: none;
}
.crop .sel.mark { display: block; }
.crop .bar {
  display: flex;
  gap: 8px;
  align-items: center;
  background: var(--vx-surface, #fff);
  border-radius: 12px;
  padding: 8px 10px;
}
.crop .bar button {
  font: inherit;
  font-size: 12.5px;
  border: 1px solid var(--vx-border, #dadce0);
  background: var(--vx-surface, #fff);
  color: inherit;
  border-radius: 8px;
  padding: 5px 10px;
  cursor: pointer;
}
.crop .bar button[aria-pressed="true"] {
  background: var(--vx-primary, #1a73e8);
  border-color: var(--vx-primary, #1a73e8);
  color: #fff;
}
.crop .bar .spacer { flex: 1; }
.crop .tip { font-size: 12px; color: #cfd8e3; }
`

/** The maximum entries one folder walk will even look at. */
const WALK_BUDGET = FOLDER_MAX_ENTRIES * 4

interface WalkedEntry {
  fileEntry: FileSystemFileEntry
  path: string
  depth: number
}

function readEntriesBatch(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
  return new Promise((resolve) => {
    reader.readEntries(
      (batch) => resolve(batch),
      () => resolve([])
    )
  })
}

function entryFile(fileEntry: FileSystemFileEntry): Promise<File | null> {
  return new Promise((resolve) => {
    fileEntry.file(
      (file) => resolve(file),
      () => resolve(null)
    )
  })
}

/**
 * Bounded File System Access walk: depth-capped, count-capped, batched
 * through `readEntries` until the directory drains or a budget fires (a
 * dropped `node_modules` can never stall the composer).
 */
async function walkDirectory(
  entry: FileSystemDirectoryEntry,
  prefix: string,
  depth: number,
  out: WalkedEntry[]
): Promise<void> {
  if (depth > FOLDER_MAX_DEPTH || out.length >= WALK_BUDGET) return
  const reader = entry.createReader()
  for (;;) {
    const batch = await readEntriesBatch(reader)
    if (batch.length === 0) return
    for (const child of batch) {
      if (out.length >= WALK_BUDGET) return
      const path = prefix + child.name
      if (child.isFile) {
        out.push({ fileEntry: child as FileSystemFileEntry, path, depth })
      } else if (child.isDirectory) {
        await walkDirectory(child as FileSystemDirectoryEntry, path + '/', depth + 1, out)
      }
    }
  }
}

/** The explanation slugs → the localized one-line reasons. */
async function rejectMessage(reason: IntakeReason, name: string): Promise<string> {
  switch (reason) {
    case 'archive-blocked':
      return t`${name}: archives are not attached by default`
    case 'executable-blocked':
      return t`${name}: executables are not attached by default`
    case 'unknown-type':
      return t`${name}: unknown file type — attach text, code or images`
    case 'too-large':
      return t`${name}: over the per-file size limit`
    default:
      return t`${name}: skipped`
  }
}

export function initIntakeDrop(ctx: FeatureContext, ports?: IntakeDropPorts): () => void {
  const doc = document
  const adapter: SiteAdapter | undefined = ctx.adapter
  const now = ports?.now ?? Date.now

  const capture = ports?.capture
    ? ports.capture
    : async (format: 'png' | 'jpeg'): Promise<string | null> => {
        const result = await ctx.rpc('intake.capture', { format })
        return result.ok ? result.value.dataUrl : null
      }
  const renderCrop =
    ports?.renderCrop ??
    (async (
      dataUrl: string,
      rect: IntakeRect,
      annotations: readonly IntakeAnnotation[]
    ): Promise<{ bytes: Uint8Array<ArrayBuffer>; width: number; height: number } | null> =>
      renderCropWithCanvas(dataUrl, rect, annotations))

  let composer: HTMLElement | null = null
  const cleanupFns: Array<() => void> = []
  let disposed = false

  function attachImageFiles(files: readonly File[]): boolean {
    if (!composer) return false
    const input = findComposerFileInput(composer, adapter)
    if (!input) return false
    const dataTransfer = new DataTransfer()
    for (const file of files) dataTransfer.items.add(file)
    // M39 (BUG-05b preserved): merge — keep what the user already attached.
    for (const existing of Array.from(input.files ?? [])) dataTransfer.items.add(existing)
    try {
      input.files = dataTransfer.files
    } catch {
      // The input refused the assignment (host hardening) — report honestly.
      return false
    }
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
    return true
  }

  // Nothing is cached between the capture and the crop: the overlay holds
  // the data URL in its own <img>, the finalize pass renders once and the
  // bytes go straight into the attached File.

  async function reencodeImage(file: File, targetMime: 'image/png'): Promise<Blob | null> {
    const bitmap = await createImageBitmap(file).catch(() => null)
    if (!bitmap) return null
    const canvas = doc.createElement('canvas')
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    const g = canvas.getContext('2d')
    if (!g) return null
    g.drawImage(bitmap, 0, 0)
    bitmap.close()
    return await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((blob) => resolve(blob), targetMime)
    })
  }

  // ---- drop zone overlay ---------------------------------------------------

  const zoneHost = doc.createElement('div')
  zoneHost.setAttribute('data-vexel-ui', 'true')
  const zoneRoot = zoneHost.attachShadow({ mode: 'open' })
  const zoneStyle = doc.createElement('style')
  zoneStyle.textContent = OVERLAY_CSS
  const zone = doc.createElement('div')
  zone.className = 'zone'
  zone.setAttribute('aria-hidden', 'true')
  const hint = doc.createElement('div')
  hint.className = 'hint'
  hint.textContent = t`Drop files, folders or images to attach`
  zone.appendChild(hint)
  zoneRoot.append(zoneStyle, zone)

  const dockHost = doc.createElement('div')
  dockHost.setAttribute('data-vexel-ui', 'true')
  const dockRoot = dockHost.attachShadow({ mode: 'open' })
  const dockStyle = doc.createElement('style')
  dockStyle.textContent = OVERLAY_CSS
  const dock = doc.createElement('div')
  dock.className = 'dock'
  const shotBtn = doc.createElement('button')
  shotBtn.type = 'button'
  shotBtn.textContent = t`Screenshot`
  dock.appendChild(shotBtn)
  dockRoot.append(dockStyle, dock)

  function mountSurfaces(): void {
    if (!composer) return
    const plate = (adapter?.composer().value as HTMLElement | null | undefined) ?? composer
    if (getComputedStyle(plate).position === 'static') {
      plate.style.position = 'relative'
    }
    plate.appendChild(zoneHost)
    plate.appendChild(dockHost)
  }

  function unmountSurfaces(): void {
    zoneHost.remove()
    dockHost.remove()
  }

  function showZone(): void {
    zone.classList.add('active')
  }

  function hideZone(): void {
    zone.classList.remove('active')
  }

  // ---- the file drop routing ----------------------------------------------

  async function routeFiles(files: readonly File[], composerEl: HTMLElement): Promise<void> {
    const settings = ctx.settings.snapshot()
    const tokenBudget = settings.context.tokenBudget
    const warnRatio = settings.context.warnPercent / 100

    // Folder drops walk the File System Access entries into the M43
    // planner — one budgeted context document instead of 100 attachments.
    const specs: IntakeItemSpec[] = []
    const imageBlobs = new Map<string, File>()
    for (const file of files) {
      specs.push({ name: file.name, mime: file.type || null, bytes: file.size, content: null })
      if (
        classifyIntake({ name: file.name, mime: file.type || null, bytes: file.size }).kind ===
        'image'
      ) {
        imageBlobs.set(file.name, file)
      }
    }

    if (files.length > 1) {
      const plan = planIntakeBatch(specs, { tokenBudget, warnRatio })
      notifyPlan(plan.accepted.length, plan.rejected, plan.totals.tokens, tokenBudget)
      const attachedImages: File[] = []
      for (const decision of plan.accepted) {
        if (decision.kind === 'image') {
          const file = imageBlobs.get(decision.name)
          if (!file) continue
          const cleaned = await cleanedImageFile(file, decision.name)
          if (cleaned) attachedImages.push(cleaned)
          continue
        }
        const file = files.find((f) => f.name === decision.name)
        if (!file) continue
        const text = await file.text()
        // M134: the tabular summarize transform (see the single-file path).
        const tabular = await planTabularAttach({ name: decision.name, text, tokenBudget })
        if (tabular.mode === 'summary') {
          await uploadAsTextFile(tabular.payload, composerEl, ctx.ui.notify, decision.name, {
            adapter,
          })
          continue
        }
        await uploadAsTextFile(text, composerEl, ctx.ui.notify, decision.name, { adapter })
      }
      if (attachedImages.length > 0) {
        if (!attachImageFiles(attachedImages)) {
          ctx.ui.notify({
            title: t`Image attach failed — the composer refused the files`,
            kind: 'error',
          })
        }
      }
      return
    }

    const file = files[0]
    if (!file) return
    const decision = classifyIntake({ name: file.name, mime: file.type || null, bytes: file.size })
    if (decision.action === 'reject') {
      ctx.ui.notify({ title: await rejectMessage(decision.reason, file.name), kind: 'warning' })
      return
    }
    if (decision.kind === 'image') {
      const cleaned = await cleanedImageFile(file, file.name)
      if (cleaned && attachImageFiles([cleaned])) {
        ctx.ui.notify({ title: t`Image attached: ${file.name}`, kind: 'success' })
      } else {
        ctx.ui.notify({
          title: t`Image attach failed — the composer refused the file`,
          kind: 'error',
        })
      }
      return
    }
    const text = await file.text()
    // M134: "Attach tabular data as schema + sample + statistics instead
    // of raw dumps" — a tabular file summarizes (flagged columns ride the
    // redaction plan) whenever the raw dump would dominate the budget; a
    // failed summary degrades to the raw attach verbatim.
    const tabular = await planTabularAttach({ name: file.name, text, tokenBudget })
    if (tabular.mode === 'summary') {
      await uploadAsTextFile(tabular.payload, composerEl, ctx.ui.notify, file.name, { adapter })
      void ctx.ui.notify({
        title:
          t`Data summarized: ${String(tabular.summary.rowCount)} rows, ${String(tabular.summaryTokens)} tokens instead of ${String(tabular.rawTokens)}` +
          (tabular.redactedColumns.length > 0
            ? ' · ' + String(tabular.redactedColumns.length) + ' redacted'
            : ''),
        kind: 'success',
      })
      return
    }
    await uploadAsTextFile(text, composerEl, ctx.ui.notify, file.name, { adapter })
  }

  /**
   * "Image compression and EXIF stripping": metadata is stripped at the
   * container level for every attached image; oversized JPEG/PNG bytes are
   * additionally re-encoded at the bitmap size (the canvas pass keeps the
   * pixels, drops the container bloat).
   */
  async function cleanedImageFile(file: File, name: string): Promise<File | null> {
    const buffer = new Uint8Array(await file.arrayBuffer())
    const stripped = stripImageExif(buffer)
    if (!stripped) return null
    const mime = file.type || 'image/png'
    let bytes = stripped.bytes
    let outMime = mime
    if (bytes.byteLength > 512 * 1024 && mime !== 'image/gif') {
      const blob = await reencodeImage(file, 'image/png')
      if (blob) {
        bytes = new Uint8Array(await blob.arrayBuffer())
        outMime = 'image/png'
      }
    }
    return new File([bytes], name, { type: outMime })
  }

  function notifyPlan(
    acceptedCount: number,
    rejected: readonly { name: string; reason: IntakeReason }[],
    tokens: number,
    budget: number
  ): void {
    void ctx.ui.notify({
      title: t`Drop plan: ${acceptedCount} attached, ${rejected.length} skipped · ${tokens} of ${budget} tokens`,
      kind: acceptedCount > 0 ? 'info' : 'warning',
    })
    const byReason = new Map<IntakeReason, string[]>()
    for (const entry of rejected) {
      const list = byReason.get(entry.reason) ?? []
      list.push(entry.name)
      byReason.set(entry.reason, list)
    }
    for (const [reason, names] of byReason) {
      const first = names[0] ?? ''
      const extra = names.length - 1
      const title =
        reason === 'budget'
          ? t`${first} and ${extra} more did not fit the token budget`
          : reason === 'archive-blocked'
            ? t`${first} and ${extra} more: archives are not attached by default`
            : reason === 'executable-blocked'
              ? t`${first} and ${extra} more: executables are not attached by default`
              : reason === 'too-large'
                ? t`${first} and ${extra} more: over the per-file size limit`
                : t`${first} and ${extra} more: unknown file type`
      void ctx.ui.notify({ title, kind: 'warning' })
    }
  }

  async function routeFolderDrop(
    items: readonly DataTransferItem[],
    composerEl: HTMLElement
  ): Promise<boolean> {
    const entries: WalkedEntry[] = []
    let sawDirectory = false
    for (const item of items) {
      const entry =
        typeof (item as unknown as { webkitGetAsEntry?: () => FileSystemEntry | null })
          .webkitGetAsEntry === 'function'
          ? (
              item as unknown as { webkitGetAsEntry: () => FileSystemEntry | null }
            ).webkitGetAsEntry()
          : null
      if (!entry) continue
      if (entry.isFile) {
        entries.push({
          fileEntry: entry as FileSystemFileEntry,
          path: entry.name,
          depth: 1,
        })
      } else if (entry.isDirectory) {
        sawDirectory = true
        await walkDirectory(entry as FileSystemDirectoryEntry, entry.name + '/', 1, entries)
      }
    }
    if (!sawDirectory) return false

    const settings = ctx.settings.snapshot()
    const files = new Map<string, File>()
    const folderSpecs: FolderEntrySpec[] = []
    for (const walked of entries) {
      const file = await entryFile(walked.fileEntry)
      if (!file) continue
      files.set(walked.path, file)
      folderSpecs.push({
        path: walked.path,
        depth: walked.depth,
        bytes: file.size,
        isFile: true,
        mime: file.type || null,
      })
    }
    const plan = planFolderIntake(folderSpecs)
    const paths = plan.candidates.map((c) => c.path)
    // Read each candidate at most once (the intake Files are one-shot in
    // tests and cheaper to hold once): the M43 io streams from this cache
    // and the M112 optimizer reuses the same feed (every candidate is read
    // by the planner before the budget check, so the feed is complete).
    const texts = new Map<string, string>()
    const io = {
      read: async (relPath: string, cap: number): Promise<string | null> => {
        let body = texts.get(relPath)
        if (body === undefined) {
          const file = files.get(relPath)
          if (!file) return null
          body = await file.text()
          texts.set(relPath, body)
        }
        return body.slice(0, cap)
      },
    }
    const bundle = await planContext(
      paths,
      {
        selections: [],
        includeGlobs: [],
        excludeGlobs: [],
        budgetTokens: settings.context.tokenBudget,
        maxFileBytes: 1024 * 1024,
        label: paths[0]?.split('/')[0] ?? 'folder',
      },
      io
    )
    // M112 (milestones/M112.md): a plan that had to budget-skip files rides
    // the context optimizer (relevance ranking + the compression ladder +
    // a per-change explanation) instead of blind whole-file skips; the kill
    // switch (`features.contextOptimizer`) or a clean plan keeps the M43
    // document untouched.
    const optimized = optimizeBundleForAttach({
      bundle,
      enabled: settings.features?.contextOptimizer ?? true,
      query: paths[0]?.split('/')[0] ?? '',
      candidates: paths.map((relPath) => ({
        id: relPath,
        path: relPath,
        content: texts.get(relPath) ?? '',
      })),
    })
    const folderName = paths[0]?.split('/')[0] ?? 'folder'
    const digest = await sha256Hex(optimized.doc)
    const fileName =
      'folder-' + folderName.replace(/[^a-zA-Z0-9._-]+/g, '-') + '-' + digest.slice(0, 8) + '.md'
    const attached = await uploadAsTextFile(optimized.doc, composerEl, ctx.ui.notify, fileName, {
      adapter,
    })
    if (attached && optimized.applied) {
      void ctx.ui.notify({
        title: t`Folder context optimized: ${optimized.beforeTokens} → ${optimized.afterTokens} tokens, ${optimized.excludedCount} excluded — every change is listed in the attachment`,
        kind: 'success',
      })
    } else if (attached) {
      void ctx.ui.notify({
        title: t`Folder context from ${folderName}: ${bundle.included.length} files, ${plan.skipped.length} skipped · ${bundle.totalTokens} tokens`,
        kind: 'success',
      })
    }
    return true
  }

  function onDrop(ev: DragEvent): void {
    if (!composer) return
    const transfer = ev.dataTransfer
    if (!transfer) return
    hideZone()
    const items = Array.from(transfer.items ?? [])
    const files = Array.from(transfer.files ?? [])
    if (files.length === 0 && items.length === 0) return
    ev.preventDefault()
    ev.stopPropagation()
    void (async () => {
      try {
        if (await routeFolderDrop(items, composer as HTMLElement)) return
        if (files.length > 0) await routeFiles(files, composer as HTMLElement)
      } catch (err: unknown) {
        ctx.log.warn('intake', 'drop routing failed', { error: String(err) })
        void ctx.ui.notify({
          title: t`Drop could not be attached — try the paperclip`,
          kind: 'error',
        })
      }
    })()
  }

  function onDragOver(ev: DragEvent): void {
    // The rescan rides the entry event: a composer that re-rendered since
    // init is re-found exactly when a drop is about to happen.
    rescan()
    if (!composer) return
    if (!Array.from(ev.dataTransfer?.types ?? []).includes('Files')) return
    ev.preventDefault()
    showZone()
  }

  function onDragLeave(ev: DragEvent): void {
    if (ev.relatedTarget && composer?.contains(ev.relatedTarget as Node)) return
    hideZone()
  }

  // ---- clipboard image paste normalization --------------------------------

  function onPaste(ev: ClipboardEvent): void {
    rescan()
    if (!composer) return
    const items = Array.from(ev.clipboardData?.items ?? [])
    const imageItems = items.filter(
      (item) => item.kind === 'file' && item.type.startsWith('image/')
    )
    if (imageItems.length === 0) return
    ev.preventDefault()
    ev.stopPropagation()
    void (async () => {
      const attached: File[] = []
      for (const item of imageItems) {
        const plan = planClipboardImage(item.type)
        if (!plan) continue
        const raw = item.getAsFile()
        if (!raw) continue
        let bytes = new Uint8Array(await raw.arrayBuffer())
        let mime = plan.targetMime
        if (plan.transform === 'reencode-png') {
          const blob = await reencodeImage(raw, 'image/png')
          if (!blob) {
            void ctx.ui.notify({ title: t`Clipboard image could not be normalized`, kind: 'error' })
            continue
          }
          bytes = new Uint8Array(await blob.arrayBuffer())
          mime = 'image/png'
        }
        const stripped = stripImageExif(bytes)
        if (!stripped) continue
        const stamp = buildScreenshotFileName(now()).replace('screenshot-', 'pasted-image-')
        attached.push(new File([stripped.bytes], stamp, { type: mime }))
      }
      if (attached.length > 0 && attachImageFiles(attached)) {
        void ctx.ui.notify({ title: t`Image attached from clipboard`, kind: 'success' })
      }
    })()
  }

  // ---- the region screenshot (capture → crop → annotate → attach) ---------

  interface CropState {
    selection: IntakeRect | null
    dragging: { startX: number; startY: number } | null
    annotations: IntakeAnnotation[]
    tool: IntakeAnnotationKind | null
    scale: number
  }

  let cropHost: HTMLDivElement | null = null
  let cropState: CropState | null = null

  async function openCropOverlay(dataUrl: string): Promise<void> {
    closeCropOverlay()
    cropState = { selection: null, dragging: null, annotations: [], tool: null, scale: 1 }
    const host = doc.createElement('div')
    host.setAttribute('data-vexel-ui', 'true')
    const root = host.attachShadow({ mode: 'open' })
    const style = doc.createElement('style')
    style.textContent = OVERLAY_CSS
    const overlay = doc.createElement('div')
    overlay.className = 'crop'
    overlay.setAttribute('role', 'dialog')
    overlay.setAttribute('aria-label', t`Screenshot crop`)

    const wrap = doc.createElement('div')
    wrap.className = 'stage-wrap'
    const stage = doc.createElement('div')
    stage.className = 'stage'
    const img = doc.createElement('img')
    img.src = dataUrl
    img.alt = t`Captured screenshot`
    const sel = doc.createElement('div')
    sel.className = 'sel'
    stage.append(img, sel)
    wrap.appendChild(stage)

    const tip = doc.createElement('div')
    tip.className = 'tip'
    tip.textContent = t`Drag to select a region, annotate, then attach`

    const bar = doc.createElement('div')
    bar.className = 'bar'
    const toolBtn = (kind: IntakeAnnotationKind, label: string): HTMLButtonElement => {
      const b = doc.createElement('button')
      b.type = 'button'
      b.textContent = label
      b.setAttribute('aria-pressed', 'false')
      b.addEventListener('click', () => {
        if (!cropState) return
        if (cropState.tool === kind) {
          cropState.tool = null
          b.setAttribute('aria-pressed', 'false')
          return
        }
        cropState.tool = kind
        for (const other of bar.querySelectorAll('button[data-tool]')) {
          other.setAttribute('aria-pressed', 'false')
        }
        b.setAttribute('aria-pressed', 'true')
      })
      b.dataset.tool = kind
      return b
    }
    const arrowBtn = toolBtn('arrow', t`Arrow`)
    const boxBtn = toolBtn('box', t`Box`)
    const blurBtn = toolBtn('blur', t`Blur`)
    const doneBtn = doc.createElement('button')
    doneBtn.type = 'button'
    doneBtn.textContent = t`Attach crop`
    const cancelBtn = doc.createElement('button')
    cancelBtn.type = 'button'
    cancelBtn.textContent = t`Cancel`
    cancelBtn.addEventListener('click', () => closeCropOverlay())
    const spacer = doc.createElement('div')
    spacer.className = 'spacer'
    bar.append(arrowBtn, boxBtn, blurBtn, spacer, doneBtn, cancelBtn)
    overlay.append(wrap, tip, bar)
    root.append(style, overlay)
    doc.body.appendChild(host)
    cropHost = host

    const toImageCoords = (clientX: number, clientY: number): IntakeRect => {
      const box = stage.getBoundingClientRect()
      const scale = img.naturalWidth > 0 && box.width > 0 ? img.naturalWidth / box.width : 1
      if (cropState) cropState.scale = scale
      return {
        x: (clientX - box.left) * scale,
        y: (clientY - box.top) * scale,
        width: 0,
        height: 0,
      }
    }

    // The capture's pixel size: the decoded natural size when it is in,
    // the rendered box otherwise, and the viewport prior before either is
    // measurable (decode latency, or realms without layout). Pointer math
    // must never depend on decode timing — the finalize pass crops at the
    // real selection against the real image.
    const dims = (): { w: number; h: number } => {
      const box = stage.getBoundingClientRect()
      return {
        w: img.naturalWidth || Math.round(box.width) || img.width || 1280,
        h: img.naturalHeight || Math.round(box.height) || img.height || 720,
      }
    }

    const paintSelection = (): void => {
      const state = cropState
      if (!state || !state.selection) {
        sel.classList.remove('mark')
        return
      }
      const box = stage.getBoundingClientRect()
      const scale = img.naturalWidth > 0 && box.width > 0 ? img.naturalWidth / box.width : 1
      const r = state.selection
      sel.style.left = String(r.x / scale) + 'px'
      sel.style.top = String(r.y / scale) + 'px'
      sel.style.width = String(r.width / scale) + 'px'
      sel.style.height = String(r.height / scale) + 'px'
      sel.classList.add('mark')
    }

    stage.addEventListener('pointerdown', (ev: PointerEvent) => {
      if (!cropState) return
      const at = toImageCoords(ev.clientX, ev.clientY)
      cropState.dragging = { startX: at.x, startY: at.y }
      if (typeof stage.setPointerCapture === 'function') {
        stage.setPointerCapture(ev.pointerId)
      }
    })
    stage.addEventListener('pointermove', (ev: PointerEvent) => {
      const state = cropState
      if (!state?.dragging) return
      const at = toImageCoords(ev.clientX, ev.clientY)
      const rect = {
        x: state.dragging.startX,
        y: state.dragging.startY,
        width: at.x - state.dragging.startX,
        height: at.y - state.dragging.startY,
      }
      const size = dims()
      const clamped = computeCropRect(size.w, size.h, rect)
      state.selection = clamped
      paintSelection()
    })
    stage.addEventListener('pointerup', () => {
      const state = cropState
      if (!state) return
      if (state.selection && state.tool) {
        // A tool press turns the committed selection into an annotation.
        state.annotations.push({ kind: state.tool, rect: state.selection })
        state.tool = null
        for (const other of bar.querySelectorAll('button[data-tool]')) {
          other.setAttribute('aria-pressed', 'false')
        }
      }
      state.dragging = null
    })

    doneBtn.addEventListener('click', () => {
      const state = cropState
      if (!state?.selection) {
        void ctx.ui.notify({ title: t`Drag a selection on the screenshot first`, kind: 'warning' })
        return
      }
      const selection = state.selection
      void (async () => {
        const startedAt = now()
        try {
          const rendered = await renderCrop(dataUrl, selection, state.annotations)
          if (!rendered) {
            void ctx.ui.notify({ title: t`Screenshot crop failed on this device`, kind: 'error' })
            return
          }
          const stripped = stripImageExif(rendered.bytes)
          const bytes = stripped ? stripped.bytes : rendered.bytes
          const fileName = buildScreenshotFileName(startedAt)
          // M130: the `imageIntake.ocr` opt-in routes the attach through
          // the preview card — recognized text (per-line confidence) plus
          // the annotated image, attach text and/or image, blur regions
          // excluded from the text AND destroyed in the pixels. The card
          // closes the crop overlay through onDone.
          if (getSettingsSnapshot().imageIntake.ocr === true) {
            const ocrPreview =
              ports?.ocrPreview ??
              (async (deps: OcrPreviewDeps): Promise<void> => {
                const mod = await import('./ocr-preview-card.ts')
                await mod.openOcrPreview(deps)
              })
            await ocrPreview({
              bytes,
              width: rendered.width,
              height: rendered.height,
              annotations: state.annotations,
              notify: ctx.ui.notify,
              attachImage: (file) => Boolean(composer) && attachImageFiles([file]),
              insertText: (text) => {
                if (!composer) return 'copied'
                if (composer instanceof HTMLTextAreaElement) {
                  composer.value = composer.value === '' ? text : composer.value + '\n\n' + text
                  composer.dispatchEvent(new Event('input', { bubbles: true }))
                } else {
                  composer.focus()
                  document.execCommand('insertText', false, text)
                }
                return 'inserted'
              },
              fileName,
              onDone: closeCropOverlay,
            })
            return
          }
          const file = new File([bytes], fileName, { type: 'image/png' })
          if (!composer || !attachImageFiles([file])) {
            void ctx.ui.notify({
              title: t`Image attach failed — the composer refused the file`,
              kind: 'error',
            })
            return
          }
          const elapsed = now() - startedAt
          // "Screenshots attach in < 1 s" — over-budget runs are logged for
          // the perf lab, never silent.
          if (elapsed > SCREENSHOT_ATTACH_BUDGET_MS) {
            ctx.log.warn('intake', 'screenshot attach over budget', {
              elapsedMs: elapsed,
              budgetMs: SCREENSHOT_ATTACH_BUDGET_MS,
            })
          }
          void ctx.ui.notify({
            title: t`Screenshot attached (${String(elapsed)} ms)`,
            kind: 'success',
          })
          closeCropOverlay()
        } catch (err: unknown) {
          ctx.log.warn('intake', 'crop finalize failed', { error: String(err) })
          void ctx.ui.notify({ title: t`Screenshot crop failed on this device`, kind: 'error' })
        }
      })()
    })

    const onEscape = (ev: KeyboardEvent): void => {
      if (ev.key === 'Escape') {
        ev.stopPropagation()
        closeCropOverlay()
      }
    }
    doc.addEventListener('keydown', onEscape, true)
    cleanupFns.push(() => doc.removeEventListener('keydown', onEscape, true))
  }

  function closeCropOverlay(): void {
    cropState = null
    cropHost?.remove()
    cropHost = null
  }

  function onShotClick(): void {
    void (async () => {
      const dataUrl = await capture('png')
      if (!dataUrl) {
        void ctx.ui.notify({
          title: t`Screenshot capture was denied — retry after interacting with the page`,
          kind: 'error',
        })
        return
      }
      await openCropOverlay(dataUrl)
    })()
  }

  // ---- wiring --------------------------------------------------------------

  function findComposer(): HTMLElement | null {
    const fromAdapter = adapter?.composer().value
    if (fromAdapter) return fromAdapter
    return doc.querySelector<HTMLElement>('textarea, [contenteditable="true"]')
  }

  const rescan = (): void => {
    const next = findComposer()
    if (next === composer) return
    unmountSurfaces()
    composer = next
    if (composer) mountSurfaces()
  }

  // Initial mount + EVENT-DRIVEN rescan (M10: features own no timers —
  // the composer can re-render, so the rescan rides the adapter's thread
  // mutations and the dragover/paste entries themselves, which always
  // precede the routing they feed).
  rescan()
  const unsubscribeTurns = adapter?.onTurnsChanged(rescan)

  /**
   * The intake scope: the composer plate's form (or the plate itself).
   * Doc-level CAPTURE listeners must never touch drops/pastes outside it —
   * the rest of the page stays the host's (and `stopPropagation` below is
   * exactly how the double-attach is prevented: our routing owns the
   * composer drop, the host never sees it).
   */
  function withinIntakeScope(target: Node | null): boolean {
    if (!composer) return false
    const plate = (adapter?.composer().value as HTMLElement | null | undefined) ?? composer
    const scope = plate.closest('form') ?? plate
    return scope.contains(target) || zoneHost.contains(target) || dockHost.contains(target)
  }

  function bind(type: string, fn: EventListener): void {
    const handler = (ev: Event): void => {
      if (!withinIntakeScope(ev.target as Node | null)) return
      fn(ev)
    }
    doc.addEventListener(type, handler, true)
    cleanupFns.push(() => doc.removeEventListener(type, handler, true))
  }

  bind('dragover', onDragOver as EventListener)
  bind('dragleave', onDragLeave as EventListener)
  bind('drop', onDrop as EventListener)
  bind('paste', onPaste as EventListener)
  shotBtn.addEventListener('click', onShotClick)
  cleanupFns.push(() => shotBtn.removeEventListener('click', onShotClick))
  cleanupFns.push(() => unsubscribeTurns?.())
  cleanupFns.push(closeCropOverlay)
  cleanupFns.push(unmountSurfaces)

  return () => {
    if (disposed) return
    disposed = true
    for (const fn of cleanupFns) fn()
  }
}

/**
 * The production crop renderer: decode → canvas crop at natural size →
 * the annotations (arrow/box/blur) → PNG bytes. Blur is the classic
 * pixelate (downscale the region, redraw it unsmoothed) — no
 * dependency, no reading back the whole image twice.
 */
async function renderCropWithCanvas(
  dataUrl: string,
  rect: IntakeRect,
  annotations: readonly IntakeAnnotation[]
): Promise<{ bytes: Uint8Array<ArrayBuffer>; width: number; height: number } | null> {
  const image = new Image()
  image.src = dataUrl
  await new Promise<void>((resolve, reject) => {
    if (image.complete && image.naturalWidth > 0) {
      resolve()
      return
    }
    image.addEventListener('load', () => resolve(), { once: true })
    image.addEventListener('error', () => reject(new Error('decode failed')), { once: true })
  })
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(rect.width))
  canvas.height = Math.max(1, Math.round(rect.height))
  const g = canvas.getContext('2d')
  if (!g) return null
  g.drawImage(image, rect.x, rect.y, rect.width, rect.height, 0, 0, canvas.width, canvas.height)
  for (const a of annotations) {
    const x = a.rect.x - rect.x
    const y = a.rect.y - rect.y
    const w = a.rect.width
    const h = a.rect.height
    if (a.kind === 'blur') {
      const tmp = document.createElement('canvas')
      const factor = Math.max(1, Math.round(Math.max(w, h) / 12))
      tmp.width = Math.max(1, Math.round(w / factor))
      tmp.height = Math.max(1, Math.round(h / factor))
      const tg = tmp.getContext('2d')
      if (tg) {
        tg.drawImage(canvas, x, y, w, h, 0, 0, tmp.width, tmp.height)
        g.imageSmoothingEnabled = false
        g.drawImage(tmp, 0, 0, tmp.width, tmp.height, x, y, w, h)
        g.imageSmoothingEnabled = true
      }
      continue
    }
    g.strokeStyle = '#ff5252'
    g.fillStyle = '#ff5252'
    g.lineWidth = 3
    if (a.kind === 'box') {
      g.strokeRect(x, y, w, h)
      continue
    }
    // arrow: shaft along the rect diagonal, head at the end point.
    g.beginPath()
    g.moveTo(x, y)
    g.lineTo(x + w, y + h)
    g.stroke()
    const angle = Math.atan2(h, w)
    const head = Math.max(10, Math.min(w, h) / 4)
    g.beginPath()
    g.moveTo(x + w, y + h)
    g.lineTo(
      x + w - head * Math.cos(angle - Math.PI / 7),
      y + h - head * Math.sin(angle - Math.PI / 7)
    )
    g.lineTo(
      x + w - head * Math.cos(angle + Math.PI / 7),
      y + h - head * Math.sin(angle + Math.PI / 7)
    )
    g.closePath()
    g.fill()
  }
  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob((b) => resolve(b), 'image/png')
  })
  if (!blob) return null
  return {
    bytes: new Uint8Array(await blob.arrayBuffer()),
    width: canvas.width,
    height: canvas.height,
  }
}
