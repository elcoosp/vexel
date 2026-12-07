/**
 * M34 (milestones/M34.md) — the single Inserter service.
 *
 * Scope line pinned here (quoted verbatim):
 *   "Effect handlers inject content via a single `Inserter` service
 *    (attachments vs inline text)."
 *
 * The old closure had three injection paths (injectContent, the pack flow,
 * the file flow) drifting apart; the Inserter owns the one decision table:
 * attachment (paste threshold / code extensions) vs inline text vs the
 * clipboard fallback when no composer is reachable.
 */
import { describe, expect, it, vi } from 'vitest'
import { createInserter } from '../../src/features/palette/inserter'

/** A DOM-free textarea stand-in: the Inserter only writes value + focus. */
function textArea(value = ''): HTMLTextAreaElement {
  return {
    tagName: 'TEXTAREA',
    value,
    focus: (): void => {},
    dispatchEvent: (): boolean => true,
  } as unknown as HTMLTextAreaElement
}

function makeDeps(over: Record<string, unknown> = {}) {
  const uploads: Array<{ content: string; name: string }> = []
  const ta = textArea('existing prompt')
  const deps = {
    activeInput: (): HTMLElement | null => ta,
    removeTriggerChars: vi.fn(),
    uploadAsTextFile: (
      content: string,
      _target: HTMLElement,
      _notify: unknown,
      name: string
    ): void => {
      uploads.push({ content, name })
    },
    pasteThreshold: 8000,
    notify: vi.fn(),
    clipboard: { writeText: vi.fn() },
    ...over,
  } as Parameters<typeof createInserter>[0]
  return { deps, uploads, ta }
}

describe('M34 — Inserter decision table (attachments vs inline text)', () => {
  it('inline text under the threshold lands in the composer with the toast', () => {
    const { deps, ta } = makeDeps()
    const inserter = createInserter(deps)
    const res = inserter.insertInline('Short note', 'note.md', 'Skill "note" added', 0)
    expect(res).toBe('inserted')
    expect(ta.value).toBe('existing prompt\n\nShort note')
    expect(deps.notify).toHaveBeenCalledWith({ title: 'Skill "note" added', kind: 'info' })
  })

  it('content above the paste threshold becomes a file attachment', () => {
    const { deps, uploads } = makeDeps()
    const inserter = createInserter(deps)
    const big = 'x'.repeat(8001)
    const res = inserter.insertInline(big, 'repo.md', 'packed', 0)
    expect(res).toBe('attached')
    expect(uploads).toEqual([{ content: big, name: 'repo.md' }])
  })

  it('code extensions always attach regardless of size', () => {
    const { deps, uploads } = makeDeps()
    const inserter = createInserter(deps)
    expect(inserter.insertInline('export {}', 'a.ts', 'added', 0)).toBe('attached')
    expect(inserter.insertInline('fn main() {}', 'a.rs', 'added', 0)).toBe('attached')
    expect(inserter.insertInline('console.log(1)', 'a.mjs', 'added', 0)).toBe('attached')
    expect(uploads).toHaveLength(3)
  })

  it('the inline trigger is stripped exactly once, before any insert', () => {
    const { deps } = makeDeps()
    const inserter = createInserter(deps)
    inserter.insertInline('body', 'note.md', 'added', 4)
    expect(deps.removeTriggerChars).toHaveBeenCalledTimes(1)
    expect(deps.removeTriggerChars).toHaveBeenCalledWith(expect.anything(), 4)
  })

  it('without a reachable composer the payload degrades to the clipboard', () => {
    const { deps } = makeDeps({ activeInput: () => null })
    const inserter = createInserter(deps)
    const res = inserter.insertInline('orphan', 'note.md', 'Skill added', 0)
    expect(res).toBe('copied')
    expect(deps.clipboard.writeText).toHaveBeenCalledWith('orphan')
    expect(deps.notify).toHaveBeenCalledWith({ title: 'Skill added (copied)', kind: 'success' })
  })

  it('attach() is the explicit attachment path (pack/git-diff/file flows)', () => {
    const { deps, uploads } = makeDeps()
    const inserter = createInserter(deps)
    expect(inserter.attach('diff content', 'git-diff.md (~120 tok)', 3)).toBe('attached')
    expect(uploads).toEqual([{ content: 'diff content', name: 'git-diff.md (~120 tok)' }])
    expect(deps.removeTriggerChars).toHaveBeenCalledWith(expect.anything(), 3)
  })
})
