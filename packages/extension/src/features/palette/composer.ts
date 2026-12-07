/**
 * M34 (milestones/M34.md) — composer text plumbing shared by the wrapper
 * and the Inserter.
 *
 * The trigger-strip handshake (BUG-19: remove exactly the inline trigger
 * text before an insert) and the before-cursor read that feeds the trigger
 * matcher live here — one small module per surface instead of the closure's
 * 1.5k lines. TEXTAREA and contenteditable paths mirror the v0.4 behavior
 * character for character (golden-script parity).
 */

export function getTextBeforeCursor(editable: HTMLElement): string {
  if (editable.tagName === 'TEXTAREA') {
    const ta = editable as HTMLTextAreaElement
    return ta.value.slice(0, ta.selectionStart ?? ta.value.length)
  }
  const sel = window.getSelection()
  if (!sel || sel.rangeCount === 0) return editable.textContent || ''
  const range = sel.getRangeAt(0).cloneRange()
  range.selectNodeContents(editable)
  range.setEnd(sel.getRangeAt(0).endContainer, sel.getRangeAt(0).endOffset)
  return range.toString()
}

export function removeTriggerChars(editable: HTMLElement, count: number): void {
  if (count <= 0) return
  if (editable.tagName === 'TEXTAREA') {
    const ta = editable as HTMLTextAreaElement
    const pos = ta.selectionStart ?? ta.value.length
    const start = Math.max(0, pos - count)
    ta.value = ta.value.slice(0, start) + ta.value.slice(pos)
    ta.selectionStart = ta.selectionEnd = start
    ta.dispatchEvent(new Event('input', { bubbles: true }))
    return
  }
  editable.focus()
  const sel = window.getSelection()
  if (!sel || sel.rangeCount === 0) return
  const range = sel.getRangeAt(0)
  if (range.endContainer.nodeType === Node.TEXT_NODE) {
    const textNode = range.endContainer as Text
    const start = Math.max(0, range.endOffset - count)
    textNode.deleteData(start, range.endOffset - start)
    const newRange = document.createRange()
    newRange.setStart(textNode, start)
    newRange.collapse(true)
    sel.removeAllRanges()
    sel.addRange(newRange)
    editable.dispatchEvent(new Event('input', { bubbles: true }))
  }
}

export function resolveEditable(target: EventTarget | null): HTMLElement | null {
  const node = target as HTMLElement | null
  if (!node) return null
  if (node.tagName === 'TEXTAREA') return node
  const ce = node.closest('[contenteditable="true"]') as HTMLElement | null
  if (ce) return ce
  return node.isContentEditable ? node : null
}

export function findVisibleInput(): HTMLElement | null {
  const inputs = document.querySelectorAll('textarea, [contenteditable="true"]')
  for (let i = 0; i < inputs.length; i++) {
    const el = inputs.item(i) as HTMLElement
    if (el.offsetParent !== null) return el
  }
  return null
}
