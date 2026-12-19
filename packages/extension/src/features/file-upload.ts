import { AI_MODE_ANCHORS as A } from '../adapters/google-ai-mode/selectors.ts'
import { t } from '@lingui/core/macro'
import '../i18n'
import { DEFAULT_SETTINGS } from '../settings/schema'
import { getSettingsSnapshot } from '../settings/store'
import { decideOutboundScan, findingsSummary } from './secrets-scan'
import type { OutboundScanDecision } from './secrets-scan'
import { planPasteNaming } from './paste-detect'
import { mountPasteChip } from './paste-chip'
import {
  MAX_VERIFY_WAIT_MS,
  buildPasteFileName,
  planChunkInsert,
  planPasteChain,
  type PasteRoute,
} from './paste-plan'
import type { NotifyFn } from './notify'
import type { SiteAdapter } from '../adapters/types'
import type { FeatureContext } from './host'

/**
 * M39 (milestones/M39.md) — paste pipeline v2: never lose a paste.
 *
 * M39.md scope lines pinned here (quoted verbatim):
 *   "Composer and its upload input resolved through the adapter; verify the
 *    input belongs to the composer form."
 *   "Merge with existing `files` via `DataTransfer` to preserve attachments."
 *   "Attachment verification: observe an attachment chip/count change within
 *    1.5 s; otherwise restore the pasted text at the caret and notify."
 *   "Fallback chain: file input → synthetic drop → chunked text insert (with
 *    warning) → copy to clipboard and notify."
 *   "Unique naming with content hash short id; extension inference hook for
 *    M40."
 *   "Use `isContentEditable` and shadow-aware `composedPath()` targeting."
 *
 * What changed against the M0.3 pipeline (every BUG-05/06 regression class
 * stays covered by tests — see test/dom/file-upload.test.ts):
 * - the pipeline OWNS the text once it starts: the caller preventDefaults
 *   the paste and every route ends in a verified attachment, a caret
 *   restore or a clipboard copy — "no test scenario loses user text" is
 *   the acceptance contract (the M0.3 "let the paste through" hole let the
 *   host app still mangle an 8000-char paste);
 * - the composer and its upload input resolve THROUGH the M7 adapter when
 *   one is registered, and the input must belong to the composer's form —
 *   a page-level Lens input is unreachable by construction;
 * - a "successful" drop is verified: an attachment chip must appear within
 *   1.5 s (injectable window), otherwise the text is restored at the caret;
 * - names are `paste-<sha256 short id><ext>` — deterministic, no
 *   same-second collisions (BUG-05e class), with the M40 inference hook;
 * - targeting is shadow-aware: `composedPath()` finds the editable inside
 *   a shadow root, and the editable check is `isContentEditable`-based.
 */

/**
 * M4 (milestones/M4.md): the threshold is the `input.pasteThreshold` setting;
 * this constant keeps its identity as the DEFAULT (schema-driven, runtime
 * reads go through `getSettingsSnapshot()` in the paste handler).
 */
export const MAX_SAFE_LENGTH: number = DEFAULT_SETTINGS.input.pasteThreshold

/**
 * M0.3 (BUG-06): the composer is any editable element. The generic matcher
 * stays the adapter-free fallback; M39 adds the composedPath-aware
 * `resolvePasteTarget` for shadow roots and the adapter plate check.
 */
const EDITABLE_SELECTOR = A.genericEditable

export function resolvePromptInput(target: HTMLElement | null): HTMLElement | null {
  // Document/dispatch targets are not elements — no closest() to walk.
  if (!target || typeof target.closest !== 'function') return null
  if (target.closest('[data-vexel-ui]') || target.id?.startsWith('vexel-')) return null
  if (target.matches(EDITABLE_SELECTOR) || target.isContentEditable) {
    return target
  }
  return target.closest<HTMLElement>(EDITABLE_SELECTOR)
}

/**
 * M39: shadow-aware paste targeting — the real editable may sit inside a
 * shadow root, where `e.target` retargets to the host. `composedPath()`
 * (when the platform provides it) yields the inner nodes; the first
 * editable on the path wins.
 */
export function resolvePasteTarget(
  ev: Event,
  adapter?: SiteAdapter | undefined
): HTMLElement | null {
  const withPath = ev as { composedPath?: () => EventTarget[] }
  let path: EventTarget[] =
    typeof withPath.composedPath === 'function' ? (withPath.composedPath() ?? []) : []
  // An event that never dispatched has an empty path — fall back to target.
  if (path.length === 0 && ev.target) path = [ev.target]
  // Resolve the composer plate ONCE per paste: adapter.composer() queries the
  // page DOM, and the per-path-node containment check would repeat it.
  const plate = adapter?.composer().value ?? null
  for (const node of path) {
    if (node instanceof HTMLElement) {
      const resolved = resolvePromptInput(node)
      if (resolved && isWithinComposer(resolved, plate)) return resolved
    }
  }
  return null
}

export function getProjectedInputLength(inputEl: HTMLElement, incomingText: string): number {
  if (inputEl instanceof HTMLTextAreaElement || inputEl instanceof HTMLInputElement) {
    const currentLen = inputEl.value.length
    const start = inputEl.selectionStart ?? currentLen
    const end = inputEl.selectionEnd ?? currentLen
    const selectedLen = Math.max(0, end - start)
    return Math.max(0, currentLen - selectedLen) + incomingText.length
  }

  // textContent (not innerText): innerText forces a style/layout flush on the
  // host page, and this runs on EVERY paste in the composer. For a length
  // guard the unrendered text is the conservative answer (hidden text can
  // only make the estimate larger, never lose a paste).
  const currentText = inputEl.textContent ?? ''
  const currentLen = currentText.length
  let selectedLen = 0
  const selection = window.getSelection()
  if (
    selection &&
    selection.rangeCount > 0 &&
    selection.anchorNode &&
    inputEl.contains(selection.anchorNode)
  ) {
    selectedLen = selection.toString().length
  }
  return Math.max(0, currentLen - selectedLen) + incomingText.length
}

/** Monotonic suffix no longer needed — the hash id is collision-free. */

/**
 * M39: the composer's upload input, resolved THROUGH the adapter when one
 * is registered. Scope rules, in order:
 * 1. the adapter plate resolves → its FORM is the scope (the input must
 *    belong to the composer form — a page-level Lens input is unreachable);
 *    a plate without a form scopes to the plate itself;
 * 2. no adapter → the composer editable's own `closest('form')` (the M0.3
 *    BUG-05a fix, unchanged for generic pages).
 */
export function findComposerFileInput(
  composer: HTMLElement,
  adapter?: SiteAdapter | undefined
): HTMLInputElement | null {
  let scope: ParentNode | null = null
  if (adapter) {
    const plate = adapter.composer().value
    if (plate) {
      const form = plate.closest('form')
      scope = form ?? plate
    }
  }
  if (!scope) scope = composer.closest('form')
  if (!scope) return null
  const inputs = Array.from(scope.querySelectorAll<HTMLInputElement>(A.composerFileInput))
  return inputs.find((input) => !input.disabled) ?? null
}

/**
 * M39: adapter-composer containment — when the M7 adapter resolves a
 * composer plate, the paste target must sit inside the plate or its form
 * for the pipeline to own it; pastes elsewhere on the page are not the
 * composer's business. Without an adapter every editable is eligible
 * (generic pages, the M0.3 behavior).
 */
function isWithinComposer(target: HTMLElement, plate: HTMLElement | null): boolean {
  if (!plate) return true
  if (plate.contains(target)) return true
  const form = plate.closest('form')
  return form !== null && form.contains(target)
}

function dispatchAttachmentChange(input: HTMLInputElement): void {
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

/**
 * M40: remove a file-input-backed attachment by name (rebuild the
 * `DataTransfer` without it, merge semantics preserved). False when the
 * composer has no input or the name is not attached — the M41 attachment
 * manager reuses this seam for its Remove action.
 */
export function removeAttachedFile(
  composer: HTMLElement,
  fileName: string,
  adapter?: SiteAdapter | undefined
): boolean {
  const input = findComposerFileInput(composer, adapter)
  if (!input) return false
  const files = Array.from(input.files ?? [])
  if (!files.some((file) => file.name === fileName)) return false
  const dataTransfer = new DataTransfer()
  for (const file of files) {
    if (file.name !== fileName) dataTransfer.items.add(file)
  }
  try {
    input.files = dataTransfer.files
  } catch {
    return false
  }
  dispatchAttachmentChange(input)
  return true
}

/**
 * M40: rename a file-input-backed attachment in place — same bytes, new
 * name (`content` is the pipeline's original paste; the attached file was
 * created from it). False when the composer has no input or the name is
 * not attached (host-owned chips are not renameable from here).
 */
export function renameAttachedFile(
  composer: HTMLElement,
  oldName: string,
  newName: string,
  content: string,
  adapter?: SiteAdapter | undefined
): boolean {
  const input = findComposerFileInput(composer, adapter)
  if (!input) return false
  const files = Array.from(input.files ?? [])
  const index = files.findIndex((file) => file.name === oldName)
  if (index === -1) return false
  const dataTransfer = new DataTransfer()
  files.forEach((file, at) => {
    dataTransfer.items.add(at === index ? new File([content], newName, { type: file.type }) : file)
  })
  try {
    input.files = dataTransfer.files
  } catch {
    return false
  }
  dispatchAttachmentChange(input)
  return true
}

/** Stage 1: assign `content` onto the composer's own file input (merged). */
async function attachViaFileInput(
  content: string,
  composer: HTMLElement,
  adapter: SiteAdapter | undefined,
  notify: NotifyFn,
  customFileName?: string
): Promise<boolean> {
  const input = findComposerFileInput(composer, adapter)
  if (!input) return false
  const fileName = customFileName ?? (await buildPasteFileName(content))
  const file = new File([content], fileName, { type: 'text/plain' })
  const dataTransfer = new DataTransfer()
  dataTransfer.items.add(file)
  // M39 (BUG-05b preserved): merge — keep attachments the user already added.
  for (const existing of Array.from(input.files ?? [])) {
    dataTransfer.items.add(existing)
  }
  try {
    input.files = dataTransfer.files
  } catch {
    // The input refused the assignment (host hardening) — next route.
    return false
  }
  dispatchAttachmentChange(input)
  const attached = (input.files?.length ?? 0) > 0
  if (attached) {
    notify({ title: t`Attached file: ${fileName}`, kind: 'success' })
  }
  return attached
}

/**
 * The M0.3 attach seam (file input → verified-prevented drop), now with
 * M39 hash naming and adapter scoping. The palette's attach flow and the
 * code-save surfaces call this; the never-lose-a-paste pipeline around
 * them is `runPastePipeline`/`interceptLargePaste`.
 */
export async function uploadAsTextFile(
  content: string,
  inputTarget: HTMLElement,
  notify: NotifyFn,
  customFileName?: string,
  opts?: { adapter?: SiteAdapter | undefined }
): Promise<boolean> {
  const fileName = customFileName ?? (await buildPasteFileName(content))
  if (await attachViaFileInput(content, inputTarget, opts?.adapter, notify, fileName)) {
    return true
  }
  // M0.3 (BUG-05c preserved): a drop is a success only when it is accepted.
  const dropped = dispatchSyntheticDrop(inputTarget, content, fileName)
  if (dropped) {
    notify({ title: t`Attached file: ${fileName}`, kind: 'success' })
  }
  return dropped
}

/** Stage 2: the synthetic drop — verified by chip evidence, not by hope. */
function dispatchSyntheticDrop(composer: HTMLElement, content: string, fileName: string): boolean {
  const file = new File([content], fileName, { type: 'text/plain' })
  const dataTransfer = new DataTransfer()
  dataTransfer.items.add(file)
  for (const eventName of ['dragenter', 'dragover'] as const) {
    composer.dispatchEvent(
      new DragEvent(eventName, {
        bubbles: true,
        cancelable: true,
        dataTransfer,
      })
    )
  }
  const dropEvent = new DragEvent('drop', {
    bubbles: true,
    cancelable: true,
    dataTransfer,
  })
  composer.dispatchEvent(dropEvent)
  return dropEvent.defaultPrevented
}

/**
 * M39: "observe an attachment chip/count change within 1.5 s". A live
 * MutationObserver watches the attachment chips; growth past the baseline
 * verifies the drop. Self-disconnecting — never a poller. The ctor
 * resolves from the global or the realm's window (the observer-hub port
 * pattern); without either, the drop simply stays unverified and the
 * insert restore keeps the text alive.
 */
function waitForChipEvidence(baseline: number, windowMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const realm = globalThis as unknown as { MutationObserver?: typeof MutationObserver }
    const Ctor =
      realm.MutationObserver ??
      (globalThis.window as unknown as { MutationObserver?: typeof MutationObserver } | undefined)
        ?.MutationObserver
    if (!Ctor) {
      resolve(false)
      return
    }
    let settled = false
    const finish = (verified: boolean): void => {
      if (settled) return
      settled = true
      observer.disconnect()
      window.clearTimeout(timer)
      resolve(verified)
    }
    const chipCount = (): number => document.querySelectorAll(A.attachmentsList).length
    const observer = new Ctor((() => {
      if (chipCount() > baseline) finish(true)
    }) as MutationCallback)
    observer.observe(document.documentElement, { childList: true, subtree: true })
    const timer = window.setTimeout(() => finish(false), windowMs)
  })
}

/**
 * Stage 3: insert the text at the composer's caret, chunk by chunk. The
 * injected port overrides this for fault-injection tests.
 */
function defaultInsertAtCaret(composer: HTMLElement, text: string): boolean {
  if (composer instanceof HTMLTextAreaElement || composer instanceof HTMLInputElement) {
    const start = composer.selectionStart ?? composer.value.length
    const end = composer.selectionEnd ?? start
    composer.value = composer.value.slice(0, start) + text + composer.value.slice(end)
    try {
      composer.setSelectionRange(start + text.length, start + text.length)
    } catch {
      // Selection not settable on this control type — the text is in.
    }
    composer.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  }
  const doc = composer.ownerDocument
  composer.focus()
  const selection = window.getSelection()
  if (typeof doc.execCommand === 'function') {
    const ok = doc.execCommand('insertText', false, text)
    if (ok) {
      composer.dispatchEvent(new Event('input', { bubbles: true }))
      return true
    }
  }
  // Range fallback: park the caret at the end and drop a text node.
  const range = doc.createRange?.()
  if (range && selection) {
    range.selectNodeContents(composer)
    range.collapse(false)
    selection.removeAllRanges()
    selection.addRange(range)
    const node = doc.createTextNode(text)
    range.insertNode(node)
    composer.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  }
  return false
}

export interface PastePipelinePorts {
  /** The chip-evidence window (tests shrink it; production: 1.5 s). */
  verifyWindowMs?: number
  /** Clipboard port override (tests); default: navigator.clipboard. */
  writeClipboard?: (text: string) => Promise<boolean>
  /** Insert port override (tests); default: the caret insertion above. */
  insertAtCaret?: (composer: HTMLElement, text: string) => boolean
}

export interface PastePipelineOptions extends PastePipelinePorts {
  adapter?: SiteAdapter | undefined
  /**
   * M40: the pre-planned name (`planPasteNaming`) — when absent the
   * pipeline falls back to the M39 `paste-<8hex>.txt` scheme.
   */
  fileName?: string
}

export type PasteVerdict = 'attached' | 'restored' | 'failed'

export interface PastePipelineResult {
  /** The route that produced the verdict (diagnostics-facing). */
  route: PasteRoute
  verdict: PasteVerdict
}

/**
 * The M39 pipeline: try the canonical chain until one route VERIFIES.
 * Every non-verified outcome keeps the text alive for the next route; the
 * clipboard stage is the last resort and the caret insert is retried once
 * after a clipboard refusal — "no test scenario loses user text".
 */
export async function runPastePipeline(
  content: string,
  composer: HTMLElement,
  notify: NotifyFn,
  opts?: PastePipelineOptions
): Promise<PastePipelineResult> {
  const insertAtCaret = opts?.insertAtCaret ?? defaultInsertAtCaret
  const writeClipboard = opts?.writeClipboard ?? defaultWriteClipboard
  const verifyWindowMs = opts?.verifyWindowMs ?? MAX_VERIFY_WAIT_MS

  const chain = planPasteChain({
    fileInputAvailable: findComposerFileInput(composer, opts?.adapter) !== null,
    insertPossible: true,
  })

  for (const route of chain) {
    if (route === 'file-input') {
      if (await attachViaFileInput(content, composer, opts?.adapter, notify, opts?.fileName)) {
        return { route, verdict: 'attached' }
      }
      continue
    }
    if (route === 'drop') {
      const fileName = opts?.fileName ?? (await buildPasteFileName(content))
      const prevented = dispatchSyntheticDrop(composer, content, fileName)
      if (!prevented) continue
      // M39: the drop is only attached when attachment evidence appears
      // within the window; otherwise the text is restored below.
      const verified = await waitForChipEvidence(
        document.querySelectorAll(A.attachmentsList).length,
        verifyWindowMs
      )
      if (verified) {
        notify({ title: t`Attached file: ${fileName}`, kind: 'success' })
        return { route, verdict: 'attached' }
      }
      notify({ title: t`Attachment not confirmed — keeping the text`, kind: 'warning' })
      continue
    }
    if (route === 'insert') {
      if (insertChunked(composer, content, notify, insertAtCaret)) {
        return { route, verdict: 'restored' }
      }
      continue
    }
    // clipboard — the last resort.
    const copied = await writeClipboard(content)
    if (copied) {
      notify({
        title: t`Paste copied to clipboard — the composer did not accept it`,
        kind: 'warning',
      })
      return { route, verdict: 'restored' }
    }
    // Clipboard refused: one forced insert attempt (the caps were a
    // preflight; the composer may have re-attached meanwhile).
    if (insertChunked(composer, content, notify, insertAtCaret)) {
      return { route: 'insert', verdict: 'restored' }
    }
    notify({
      title: t`Paste could not be delivered — copy it again from the source`,
      kind: 'error',
    })
    return { route, verdict: 'failed' }
  }
  return { route: 'clipboard', verdict: 'failed' }
}

async function defaultWriteClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    // Clipboard denied/unavailable — the forced insert retry follows.
    return false
  }
}

function insertChunked(
  composer: HTMLElement,
  content: string,
  notify: NotifyFn,
  insertAtCaret: (composer: HTMLElement, text: string) => boolean
): boolean {
  const plan = planChunkInsert(content)
  let inserted = 0
  for (const chunk of plan.chunks) {
    if (!insertAtCaret(composer, chunk)) break
    inserted += chunk.length
  }
  if (inserted === 0) return false
  // M39: the chunked insert carries a warning — it is a degradation, not a
  // silent one. Partial inserts restore what landed.
  if (inserted < content.length) {
    notify({ title: t`Large paste restored partially as text`, kind: 'warning' })
  } else {
    notify({ title: t`Large paste kept as text in the composer`, kind: 'warning' })
  }
  return true
}

/**
 * The paste-interception decision (BUG-05d, M0.3 — refined by M39):
 * `'attached'` means an attachment surface verifiably accepted the file;
 * `'restored'` means the text was restored at the caret or copied to the
 * clipboard; `'kept'` means the outbound scan refused the attach — the
 * caller lets the paste flow through as text (a secret never becomes an
 * outbound file).
 */
export async function interceptLargePaste(
  inputTarget: HTMLElement,
  pastedText: string,
  notify: NotifyFn,
  opts?: PastePipelineOptions
): Promise<PasteVerdict | 'kept'> {
  return interceptWithDecision(inputTarget, pastedText, notify, opts)
}

async function interceptWithDecision(
  inputTarget: HTMLElement,
  pastedText: string,
  notify: NotifyFn,
  opts?: PastePipelineOptions & { decision?: OutboundScanDecision }
): Promise<PasteVerdict | 'kept'> {
  const insertAtCaret = opts?.insertAtCaret ?? defaultInsertAtCaret
  const decision =
    opts?.decision ?? decideOutboundScan(pastedText, getSettingsSnapshot().secrets.scanMode)
  if (!decision.proceed) {
    notify({
      title: t`Send blocked — possible secrets: ${findingsSummary(decision.findings)}`,
      kind: 'error',
    })
    return 'kept'
  }
  // M40 ("Threshold per setting"): the smart-paste naming decision runs
  // before the pipeline so every route attaches under the SAME planned
  // name. Below the confidence threshold (or at 0 = off) the M39 .txt
  // scheme wins; detection still drives the chip's type badge either way.
  const naming = await planPasteNaming(
    decision.content,
    getSettingsSnapshot().input.smartPasteConfidence
  )
  const result = await runPastePipeline(decision.content, inputTarget, notify, {
    ...opts,
    fileName: naming.name,
  })
  if (result.verdict === 'attached') {
    if (decision.findings.length > 0) {
      notify({
        title: t`Possible secrets detected: ${findingsSummary(decision.findings)}`,
        kind: 'info',
      })
    }
    // M40: "Preview chip with first lines, size, tokens, rename and
    // remove" — the chip holds the undo window ("offer 'paste inline
    // anyway' within the undo window"). Undo restores the EXACT original
    // text (the acceptance criterion); removal falls back to a warning
    // when the host owns the chip (drop route), but the text is restored
    // regardless — a paste is never lost (BUG-05d invariant).
    const undo = (): boolean => {
      const removed = removeAttachedFile(inputTarget, naming.name, opts?.adapter)
      if (!removed) {
        notify({
          title: t`Attachment not removed — the host owns this chip`,
          kind: 'warning',
        })
      }
      const restored = insertAtCaret(inputTarget, decision.content)
      if (restored) notify({ title: t`Paste restored to the composer`, kind: 'info' })
      return restored
    }
    const pasteInline = (): boolean => {
      removeAttachedFile(inputTarget, naming.name, opts?.adapter)
      const inserted = insertAtCaret(inputTarget, decision.content)
      if (inserted) notify({ title: t`Pasted inline — attachment removed`, kind: 'info' })
      return inserted
    }
    const chip = mountPasteChip(
      {
        fileName: naming.name,
        detection: naming.detection,
        content: decision.content,
        findings: decision.findings,
      },
      {
        undo,
        pasteInline,
        rename: (next) =>
          renameAttachedFile(inputTarget, naming.name, next, decision.content, opts?.adapter),
        remove: () => {
          const removed = removeAttachedFile(inputTarget, naming.name, opts?.adapter)
          if (removed) notify({ title: t`Attachment removed`, kind: 'info' })
          return removed
        },
      }
    )
    void chip
  }
  return result.verdict
}

/**
 * M6 (milestones/M6.md): the paste capability is a registered feature.
 * M39: the init receives the whole FeatureContext — the adapter feeds the
 * composer targeting, and the M18 scan decision runs synchronously BEFORE
 * the paste is prevented (a blocked paste is never intercepted; an
 * intercepted paste is always restored by the pipeline).
 */
export function initPasteInterception(ctx: FeatureContext): () => void {
  const notify = ctx.ui.notify
  const onPaste = (e: ClipboardEvent): void => {
    const promptInput =
      resolvePasteTarget(e, ctx.adapter) ?? resolvePromptInput(e.target as HTMLElement | null)
    if (!promptInput) return
    const pasted = e.clipboardData?.getData('text/plain') || ''
    if (!pasted) return
    // M40: "Large-binary and image paste routed to M48" — a clipboard
    // carrying files/images is rich intake; the host handles it and this
    // pipeline never intercepts it (no preventDefault on this path).
    const clipboardFiles = e.clipboardData?.files
    if (clipboardFiles && clipboardFiles.length > 0) return
    // M4: the threshold is the `input.pasteThreshold` setting (default: the
    // historical MAX_SAFE_LENGTH = 8000) — read live on every paste.
    const threshold = getSettingsSnapshot().input.pasteThreshold
    if (getProjectedInputLength(promptInput, pasted) <= threshold) return
    // M18: the scan decision is sync — 'block' lets the paste flow through
    // untouched, so a secret never becomes an outbound file.
    const decision = decideOutboundScan(pasted, getSettingsSnapshot().secrets.scanMode)
    if (!decision.proceed) {
      notify({
        title: t`Send blocked — possible secrets: ${findingsSummary(decision.findings)}`,
        kind: 'error',
      })
      return
    }
    // M39: preventDefault is safe from here — every pipeline route ends in
    // a verified attachment, a caret restore or a clipboard copy.
    e.preventDefault()
    e.stopPropagation()
    void interceptWithDecision(promptInput, pasted, notify, { adapter: ctx.adapter, decision })
  }
  document.addEventListener('paste', onPaste, true)
  return () => {
    document.removeEventListener('paste', onPaste, true)
  }
}
