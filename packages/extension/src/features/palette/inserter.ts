/**
 * M34 (milestones/M34.md) — the single Inserter service.
 *
 * "Effect handlers inject content via a single `Inserter` service
 *  (attachments vs inline text)."
 *
 * One decision table for every palette insert (skills, refs, packed folders,
 * git diffs, files) replacing the three drifting paths the closure carried:
 *  1. No reachable composer → clipboard fallback (never lose the payload).
 *  2. Attachment: content above `input.pasteThreshold` (M4 setting) or a
 *     code extension (.ts/.rs/.mjs) → file upload seam (file-upload.ts).
 *  3. Inline text: textarea append (double newline) / insertText for
 *     contenteditable.
 * The inline-trigger strip (BUG-19 handshake) happens exactly once, before
 * any insert, driven by the machine's `charsToStrip`.
 */
import type { NotifyFn } from '../notify.ts'

export interface InserterDeps {
  /** The composer the palette currently targets (null → clipboard). */
  activeInput(): HTMLElement | null
  removeTriggerChars(editable: HTMLElement, count: number): void
  uploadAsTextFile(content: string, target: HTMLElement, notify: NotifyFn, fileName: string): void
  /** M4 setting: `input.pasteThreshold`. */
  pasteThreshold: number
  notify: NotifyFn
  clipboard: { writeText(text: string): void | Promise<void> }
}

export type InsertOutcome = 'inserted' | 'attached' | 'copied'

const ATTACH_EXTENSIONS = ['.ts', '.rs', '.mjs']

function shouldAttach(content: string, fileName: string, pasteThreshold: number): boolean {
  if (content.length > pasteThreshold) return true
  return ATTACH_EXTENSIONS.some((ext) => fileName.endsWith(ext))
}

export type Inserter = ReturnType<typeof createInserter>

export function createInserter(deps: InserterDeps) {
  function attach(content: string, fileName: string, charsToStrip: number): InsertOutcome {
    const target = deps.activeInput()
    if (!target) return copy(content, fileName)
    if (charsToStrip > 0) deps.removeTriggerChars(target, charsToStrip)
    deps.uploadAsTextFile(content, target, deps.notify, fileName)
    return 'attached'
  }

  function copy(content: string, toastMsg: string): InsertOutcome {
    void deps.clipboard.writeText(content)
    deps.notify({ title: toastMsg + ' (copied)', kind: 'success' })
    return 'copied'
  }

  /**
   * The former injectContent(): threshold/extension routing first, then the
   * composer-specific inline insertion. Returns where the payload landed.
   */
  function insertInline(
    content: string,
    fileName: string,
    toastMsg: string,
    charsToStrip: number
  ): InsertOutcome {
    const target = deps.activeInput()
    if (!target) return copy(content, toastMsg)
    if (charsToStrip > 0) deps.removeTriggerChars(target, charsToStrip)
    if (shouldAttach(content, fileName, deps.pasteThreshold)) {
      deps.uploadAsTextFile(content, target, deps.notify, fileName)
      return 'attached'
    }
    if (target.tagName === 'TEXTAREA') {
      const ta = target as HTMLTextAreaElement
      const prefix = ta.value ? ta.value + '\n\n' : ''
      ta.value = prefix + content
      ta.dispatchEvent(new Event('input', { bubbles: true }))
    } else {
      document.execCommand('insertText', false, content)
    }
    deps.notify({ title: toastMsg, kind: 'info' })
    return 'inserted'
  }

  return { insertInline, attach }
}
