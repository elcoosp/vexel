import { AI_MODE_ANCHORS as A } from '../adapters/google-ai-mode/selectors.ts'
import { t } from '@lingui/core/macro'
import '../i18n'
import { DEFAULT_SETTINGS } from '../settings/schema'
import { getSettingsSnapshot } from '../settings/store'
import { decideOutboundScan, findingsSummary } from './secrets-scan'
import type { NotifyFn } from './notify'

/**
 * M4 (milestones/M4.md): the threshold is the `input.pasteThreshold` setting;
 * this constant keeps its identity as the DEFAULT (schema-driven, runtime
 * reads go through `getSettingsSnapshot()` in content.ts).
 */
export const MAX_SAFE_LENGTH: number = DEFAULT_SETTINGS.input.pasteThreshold

/**
 * M0.3 (milestones/M0.md, BUG-06): the composer is any editable element —
 * `contenteditable="true"`, `contenteditable="plaintext-only"`,
 * `contenteditable=""` (empty), a textarea or a text input. The old selector
 * only knew `"true"`, so large pastes silently bypassed the feature on
 * composers using the other variants.
 */
// M7: the generic composer editable set is an adapter anchor (BUG-06
// variants live in the selectors table).
const EDITABLE_SELECTOR = A.genericEditable

export function resolvePromptInput(target: HTMLElement | null): HTMLElement | null {
  if (!target) return null
  if (target.closest('[data-vexel-ui]') || target.id?.startsWith('vexel-')) return null
  if (target.matches(EDITABLE_SELECTOR)) {
    return target
  }
  return target.closest<HTMLElement>(EDITABLE_SELECTOR)
}

export function getProjectedInputLength(inputEl: HTMLElement, incomingText: string): number {
  if (inputEl instanceof HTMLTextAreaElement || inputEl instanceof HTMLInputElement) {
    const currentLen = inputEl.value.length
    const start = inputEl.selectionStart ?? currentLen
    const end = inputEl.selectionEnd ?? currentLen
    const selectedLen = Math.max(0, end - start)
    return Math.max(0, currentLen - selectedLen) + incomingText.length
  }

  const currentText = inputEl.innerText || inputEl.textContent || ''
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

/** Monotonic suffix so same-second pastes never collide (BUG-05e). */
let pasteSequence = 0

function buildAttachmentFileName(): string {
  pasteSequence += 1
  const stamp = new Date().toISOString().slice(0, 23).replace(/[:T]/g, '-')
  return 'prompt-' + stamp + '-' + (pasteSequence % 1000).toString().padStart(3, '0') + '.txt'
}

/**
 * The composer's own attachment input (BUG-05a): the file input inside the
 * prompt's form. Picking the first `input[type=file]` on the page used to
 * target Google's Lens/image-search input.
 */
function findComposerFileInput(inputTarget: HTMLElement): HTMLInputElement | null {
  const form = inputTarget.closest('form')
  if (!form) return null
  const inputs = Array.from(form.querySelectorAll<HTMLInputElement>(A.composerFileInput))
  return inputs.find((input) => !input.disabled) ?? null
}

function dispatchAttachmentChange(input: HTMLInputElement): void {
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

/**
 * Attach `content` as a text file (BUG-05). Returns whether an attachment
 * surface verifiably accepted the file:
 * - the composer's file input grew by one (existing files are MERGED, never
 *   replaced — BUG-05b), or
 * - the drag fallback was accepted (the drop listener `preventDefault`ed —
 *   BUG-05c: an unverified drop no longer reports success).
 * Callers must only `preventDefault` the paste when this returns true
 * (BUG-05d) — otherwise the paste flows into the composer as text and is
 * never lost.
 */
export function uploadAsTextFile(
  content: string,
  inputTarget: HTMLElement,
  notify: NotifyFn,
  customFileName?: string
): boolean {
  const fileName = customFileName || buildAttachmentFileName()
  const file = new File([content], fileName, { type: 'text/plain' })

  const dataTransfer = new DataTransfer()
  dataTransfer.items.add(file)

  const formattedLen = content.length.toLocaleString()
  const composerInput = findComposerFileInput(inputTarget)

  if (composerInput) {
    const previous = composerInput.files?.length ?? 0
    // Merge: keep attachments the user already added (BUG-05b).
    for (const existing of Array.from(composerInput.files ?? [])) {
      dataTransfer.items.add(existing)
    }
    try {
      composerInput.files = dataTransfer.files
    } catch {
      return false
    }
    dispatchAttachmentChange(composerInput)
    if ((composerInput.files?.length ?? 0) > previous) {
      notify({ title: t`Attached file: ${fileName} (${formattedLen} chars)`, kind: 'success' })
      return true
    }
    return false
  }

  const dropEvent = new DragEvent('drop', {
    bubbles: true,
    cancelable: true,
    dataTransfer,
  })
  for (const eventName of ['dragenter', 'dragover'] as const) {
    inputTarget.dispatchEvent(
      new DragEvent(eventName, {
        bubbles: true,
        cancelable: true,
        dataTransfer,
      })
    )
  }
  inputTarget.dispatchEvent(dropEvent)
  if (dropEvent.defaultPrevented) {
    notify({ title: t`Attached file: ${fileName} (${formattedLen} chars)`, kind: 'success' })
    return true
  }
  return false
}

/**
 * The paste-interception decision (BUG-05d): called by content.ts BEFORE it
 * decides to `preventDefault`. `'attached'` means an attachment surface
 * verifiably accepted the text file (paste is prevented by the caller);
 * `'kept'` means nothing accepted it — the caller lets the paste through so
 * the user's text is never lost.
 *
 * M18 (milestones/M18.md): the pasted text is scanned with the
 * `secrets.scanMode` setting BEFORE it becomes a file. warn attaches with a
 * warning toast, redact attaches the redacted document, block refuses the
 * attach — the paste flows into the composer as text instead, so a secret
 * never becomes an outbound file and the paste itself is never lost.
 */
export function interceptLargePaste(
  inputTarget: HTMLElement,
  pastedText: string,
  notify: NotifyFn
): 'attached' | 'kept' {
  const decision = decideOutboundScan(pastedText, getSettingsSnapshot().secrets.scanMode)
  if (!decision.proceed) {
    notify({
      title: t`Send blocked — possible secrets: ${findingsSummary(decision.findings)}`,
      kind: 'error',
    })
    return 'kept'
  }
  const attached = uploadAsTextFile(decision.content, inputTarget, notify)
  if (!attached) {
    // M33: the paste itself is never lost — the toast carries a Retry
    // action that re-attempts the attachment (the composer still holds the
    // text; the composer paste flows through).
    notify({
      title: t`Paste kept as text — attachment failed`,
      kind: 'error',
      actions: [
        {
          label: t`Retry`,
          run: () => {
            // uploadAsTextFile announces its own success; a second failure
            // re-raises the kept-as-text error.
            if (!uploadAsTextFile(decision.content, inputTarget, notify)) {
              notify({ title: t`Paste kept as text — attachment failed`, kind: 'error' })
            }
          },
        },
      ],
    })
    return 'kept'
  }
  if (decision.findings.length > 0) {
    notify({
      title: t`Possible secrets detected: ${findingsSummary(decision.findings)}`,
      kind: 'info',
    })
  }
  return 'attached'
}

/**
 * M6 (milestones/M6.md): the paste capability is a registered feature —
 * the init moved here from content.ts (M6 acceptance: "content.ts contains
 * no feature-specific logic") and returns a full Disposable.
 */
export function initPasteInterception(notify: NotifyFn): () => void {
  // BUG-05d (M0.3): the paste is prevented only AFTER an attachment surface
  // verifiably accepted the file. Otherwise the paste flows through and the
  // user's text is never lost.
  const onPaste = (e: ClipboardEvent): void => {
    const promptInput = resolvePromptInput(e.target as HTMLElement | null)
    if (!promptInput) return
    const pasted = e.clipboardData?.getData('text/plain') || ''
    if (!pasted) return
    // M4: the threshold is the `input.pasteThreshold` setting (default: the
    // historical MAX_SAFE_LENGTH = 8000) — read live on every paste.
    const threshold = getSettingsSnapshot().input.pasteThreshold
    if (getProjectedInputLength(promptInput, pasted) > threshold) {
      if (interceptLargePaste(promptInput, pasted, notify) === 'attached') {
        e.preventDefault()
        e.stopPropagation()
      }
    }
  }
  document.addEventListener('paste', onPaste, true)
  return () => {
    document.removeEventListener('paste', onPaste, true)
  }
}
