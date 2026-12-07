/**
 * M39 (milestones/M39.md) — the paste pipeline v2 pure plan.
 *
 * M39.md scope lines pinned here (quoted verbatim):
 *   "Fallback chain: file input → synthetic drop → chunked text insert
 *    (with warning) → copy to clipboard and notify."
 *   "Unique naming with content hash short id; extension inference hook
 *    for M40."
 *   "Attachment verification: observe an attachment chip/count change
 *    within 1.5 s; otherwise restore the pasted text at the caret and
 *    notify."
 *
 * M39.md acceptance criteria pinned here (quoted verbatim):
 *   - "No test scenario loses user text."
 *   - "Existing attachments survive a large paste."
 *   - "Wrong-input (Lens) targeting impossible."
 *
 * The module is PURE (no DOM, no chrome.*): `features/file-upload.ts`
 * executes the plan against the live page; this file pins the plan
 * itself — the canonical chain order, the hash naming and the M40
 * extension-inference hook.
 */
import { describe, expect, it } from 'vitest'
import {
  CHUNK_INSERT_SIZE,
  MAX_VERIFY_WAIT_MS,
  buildPasteFileName,
  inferPasteExtension,
  planChunkInsert,
  planPasteChain,
} from '../../src/features/paste-plan'

describe('M39 — the canonical fallback chain', () => {
  it('the full chain is file input → drop → insert → clipboard', () => {
    expect(planPasteChain({ fileInputAvailable: true, insertPossible: true })).toEqual([
      'file-input',
      'drop',
      'insert',
      'clipboard',
    ])
  })

  it('no composer file input skips straight to the drop', () => {
    expect(planPasteChain({ fileInputAvailable: false, insertPossible: true })).toEqual([
      'drop',
      'insert',
      'clipboard',
    ])
  })

  it('a non-editable target cannot insert — the chain prunes insert and reaches clipboard', () => {
    expect(planPasteChain({ fileInputAvailable: false, insertPossible: false })).toEqual([
      'drop',
      'clipboard',
    ])
  })

  it('the verification window is the plan-pinned 1.5 s', () => {
    expect(MAX_VERIFY_WAIT_MS).toBe(1500)
  })
})

describe('M39 — unique naming with a content-hash short id', () => {
  it('names are paste-<8 hex><ext>', async () => {
    const name = await buildPasteFileName('some pasted body')
    expect(name).toMatch(/^paste-[0-9a-f]{8}\.txt$/)
  })

  it('the same content maps to the same name — no timestamp collisions', async () => {
    const a = await buildPasteFileName('identical body')
    const b = await buildPasteFileName('identical body')
    expect(a).toBe(b)
  })

  it('different content maps to different names (BUG-05e class is gone)', async () => {
    const a = await buildPasteFileName('one')
    const b = await buildPasteFileName('two')
    expect(a).not.toBe(b)
  })

  it('an explicit extension overrides the inference hook', async () => {
    const name = await buildPasteFileName('body', { extension: '.md' })
    expect(name.endsWith('.md')).toBe(true)
  })
})

describe('M39 — the extension-inference hook (M40 fills the map)', () => {
  it('infers from a fenced language tag', () => {
    expect(inferPasteExtension('```python\nprint(1)\n```')).toBe('.py')
    expect(inferPasteExtension('```js\nconst x = 1\n```')).toBe('.js')
    expect(inferPasteExtension('```ts\nconst x = 1\n```')).toBe('.ts')
    expect(inferPasteExtension('```sh\nls -la\n```')).toBe('.sh')
    expect(inferPasteExtension('```json\n{"a":1}\n```')).toBe('.json')
  })

  it('falls back to .txt for prose and unknown languages', () => {
    expect(inferPasteExtension('plain prose without a fence')).toBe('.txt')
    expect(inferPasteExtension('```cobol\nMOVE 1 TO X\n```')).toBe('.txt')
    expect(inferPasteExtension('')).toBe('.txt')
  })
})

describe('M39 — the chunked-insert plan', () => {
  it('splits a 100k body into bounded chunks that rejoin losslessly', () => {
    const text = 'x'.repeat(100_000)
    const plan = planChunkInsert(text)
    expect(plan.count).toBe(3)
    expect(plan.chunks.map((c) => c.length)).toEqual([CHUNK_INSERT_SIZE, CHUNK_INSERT_SIZE, 20_000])
    expect(plan.chunks.join('')).toBe(text)
  })

  it('a short body stays a single chunk', () => {
    const plan = planChunkInsert('short body')
    expect(plan.count).toBe(1)
    expect(plan.chunks.join('')).toBe('short body')
  })

  it('an empty body is one empty chunk (never zero, never a crash)', () => {
    const plan = planChunkInsert('')
    expect(plan.count).toBe(1)
    expect(plan.chunks.join('')).toBe('')
  })

  it('chunk boundaries respect a caller-supplied size', () => {
    const plan = planChunkInsert('abcdefghij', 4)
    expect(plan.chunks).toEqual(['abcd', 'efgh', 'ij'])
  })
})
