/**
 * M62 (milestones/M62.md) — Copy v2: turn, answer, code and prompt-ready
 * copy. The acceptance criteria pinned here, quoted verbatim from
 * milestones/M62.md:
 *
 *   "Copied Markdown renders identically to the source in a reference
 *    renderer."
 *   "No UI chrome text included."
 *   "Works with virtualized turns."
 *
 * Scope tasks encoded: "Clean Markdown conversion handling tables, lists,
 * citations and nested code" (golden fixtures), "'Copy as context' using
 * core formats" (the M47 attachment block), "Size notification and
 * large-copy handling via Clipboard API fallbacks" (the write-plan
 * decision table), "Keyboard shortcuts" (the registry + schema leaves),
 * "Action menu per turn from the rail and hover affordance" (the action
 * decision table; the DOM menu is covered by copy-actions.dom.test.ts).
 *
 * The test plan's "Golden Markdown fixtures" rule: every expectation below
 * is a byte-exact fixture, so the conversion is pinned against a reference
 * rendering rather than re-derived assertions.
 */
import { describe, expect, it } from 'vitest'
import { DEFAULT_BINDINGS, findConflicts, isReservedCombo, parseCombo } from '@vexel/core'
import {
  formatFileAttachment,
  unfence,
  maxBacktickRun,
  validateFormattedAttachment,
} from '@vexel/core'
import {
  clipboardWritePlan,
  copyAsContext,
  copySizeKb,
  LARGE_COPY_CHARS,
  planCopyActions,
  turnToMarkdown,
  type CopyTurnSource,
} from '../../src/features/copy-model'
import { DEFAULT_SETTINGS } from '../../src/settings/schema'

const BT = '`'

function turn(overrides: Partial<CopyTurnSource>): CopyTurnSource {
  return {
    ordinal: 2,
    detached: false,
    prompt: 'How do I set up vite?',
    blocks: [],
    ...overrides,
  }
}

describe('M62 — clean Markdown conversion (golden fixtures)', () => {
  it('converts headings, text, lists, tables, citations and nested code byte-exact', () => {
    const source = turn({
      blocks: [
        { kind: 'heading', text: 'Setup', level: 2 },
        { kind: 'text', text: 'Install the dependencies first.' },
        { kind: 'list', text: 'npm install\npnpm install' },
        { kind: 'table', text: 'name | version\nvite | 5.1.0' },
        { kind: 'citation', text: 'Vite guide', href: 'https://vite.dev/guide/' },
        { kind: 'code', text: 'const x = 1', language: 'ts' },
      ],
    })
    expect(turnToMarkdown(source, 'answer')).toBe(
      [
        '## Setup',
        '',
        'Install the dependencies first.',
        '',
        '- npm install',
        '- pnpm install',
        '',
        '| name | version |',
        '| --- | --- |',
        '| vite | 5.1.0 |',
        '',
        '- [Vite guide](https://vite.dev/guide/)',
        '',
        BT + BT + BT + 'ts\nconst x = 1\n' + BT + BT + BT,
      ].join('\n')
    )
  })

  it('nested code fences grow past any backtick run inside the code (BUG-13 rule)', () => {
    const source = turn({
      blocks: [{ kind: 'code', text: '````md\n# nested\n````\ndone', language: '' }],
    })
    const md = turnToMarkdown(source, 'answer')
    const body = md.slice(md.indexOf('\n') + 1, md.lastIndexOf('\n'))
    expect(unfence(md)).toBe(body)
    const openRun = /^(`{3,})/.exec(md)?.[1]?.length ?? 0
    expect(openRun).toBeGreaterThan(maxBacktickRun('````md\n# nested\n````\ndone'))
  })

  it('a full turn renders prompt + answer; answer-only and prompt-only parts exist', () => {
    const source = turn({
      prompt: 'What is the fix?',
      blocks: [{ kind: 'text', text: 'Use the adapter seam.' }],
    })
    expect(turnToMarkdown(source, 'turn')).toBe('What is the fix?\n\nUse the adapter seam.')
    expect(turnToMarkdown(source, 'answer')).toBe('Use the adapter seam.')
    expect(turnToMarkdown(source, 'prompt')).toBe('What is the fix?')
  })

  it('acceptance: "Works with virtualized turns" — a detached index-backed turn converts', () => {
    const detached = turn({
      ordinal: 41,
      detached: true,
      prompt: null,
      blocks: [{ kind: 'text', text: 'detached turn restored from the M59 index' }],
    })
    expect(turnToMarkdown(detached, 'answer')).toBe('detached turn restored from the M59 index')
    expect(turnToMarkdown(detached, 'turn')).toBe('detached turn restored from the M59 index')
  })

  it('acceptance: "No UI chrome text included" — the model carries no chrome', () => {
    const source = turn({
      blocks: [
        { kind: 'text', text: 'real content' },
        { kind: 'code', text: 'true && false', language: 'js' },
      ],
    })
    const md = turnToMarkdown(source, 'answer')
    // Chrome strings the old DOM scraper had to strip ("Copy code" buttons,
    // feedback chips, toolbars) can never reappear: the converter reads the
    // model, not the DOM.
    for (const chrome of ['Copy code', 'Feedback', 'Regenerate', 'Good response', 'Bad response']) {
      expect(md.includes(chrome)).toBe(false)
    }
    // Empty/unknown blocks are skipped, never stringified as chrome.
    const sparse = turn({
      blocks: [
        { kind: 'text', text: '' },
        { kind: 'text', text: 'kept' },
      ],
    })
    expect(turnToMarkdown(sparse, 'answer')).toBe('kept')
  })
})

describe('M62 — the per-turn action menu decision table', () => {
  it('offers answer/context for a turn head with content, prompt actions only with a prompt', () => {
    expect(planCopyActions({ hasPrompt: true, hasAnswer: true, hasCode: false })).toEqual([
      'copy-turn',
      'copy-answer',
      'copy-prompt',
      'copy-context',
    ])
    expect(planCopyActions({ hasPrompt: false, hasAnswer: true, hasCode: false })).toEqual([
      'copy-turn',
      'copy-answer',
      'copy-context',
    ])
    expect(planCopyActions({ hasPrompt: false, hasAnswer: false, hasCode: false })).toEqual([])
  })

  it('a code block entry offers the raw code copy and the context copy', () => {
    expect(planCopyActions({ hasPrompt: false, hasAnswer: false, hasCode: true })).toEqual([
      'copy-code',
      'copy-context',
    ])
  })
})

describe('M62 — "Copy as context" using core formats', () => {
  it('wraps the turn through the M47 attachment block (collision-safe fence)', () => {
    const result = copyAsContext({ ordinal: 7, markdown: 'const tricky = `nested`\n' })
    expect(result.relPath).toBe('vexel-turn-0007.md')
    expect(result.truncated).toBe(false)
    expect(result.omittedLines).toBe(0)
    // The markdown format is the `#### File:` header over the fenced body —
    // the exact shape the M43 planner attaches.
    expect(result.content.startsWith('#### File: vexel-turn-0007.md\n')).toBe(true)
    const fenced = result.content.slice(result.content.indexOf('\n') + 1)
    // Byte-exact round-trip: the body (trailing newline included) survives.
    expect(unfence(fenced)).toBe('const tricky = `nested`\n')
  })

  it('supports the xml and plain formats and the line-number gutter', () => {
    const xml = copyAsContext({ ordinal: 1, markdown: 'alpha' }, { format: 'xml' })
    expect(xml.content).toContain('<file path="vexel-turn-0001.md">')
    const plain = copyAsContext({ ordinal: 1, markdown: 'alpha\nbeta' }, { format: 'plain' })
    expect(plain.content.startsWith('==== vexel-turn-0001.md ====\n')).toBe(true)
    const gutter = copyAsContext({ ordinal: 1, markdown: 'alpha\nbeta' }, { lineNumbers: true })
    expect(gutter.content).toContain('1 | alpha')
    // Every format passes the M47 structural validity test.
    for (const format of ['markdown', 'xml', 'plain'] as const) {
      const attachment = formatFileAttachment(
        { relPath: 'vexel-turn-0001.md', content: 'alpha' },
        { format }
      )
      expect(validateFormattedAttachment(attachment)).toBe(true)
    }
  })

  it('large answers truncate through the core marker, not silently', () => {
    const lines = Array.from({ length: 50 }, (_, i) => 'line ' + String(i))
    const result = copyAsContext({ ordinal: 3, markdown: lines.join('\n') }, { maxLines: 5 })
    expect(result.truncated).toBe(true)
    expect(result.omittedLines).toBe(45)
    expect(result.content).toContain('[… 45 lines omitted …]')
  })
})

describe('M62 — clipboard fallbacks and the size notification', () => {
  it('prefers the async Clipboard API, falls back, then reports unavailable', () => {
    expect(clipboardWritePlan({ asyncClipboard: true, execCommand: false }, 100).strategy).toBe(
      'async-clipboard'
    )
    expect(clipboardWritePlan({ asyncClipboard: false, execCommand: true }, 100).strategy).toBe(
      'exec-command-fallback'
    )
    expect(clipboardWritePlan({ asyncClipboard: false, execCommand: false }, 100).strategy).toBe(
      'unavailable'
    )
  })

  it('flags large copies so the surface can size-notify (large-copy handling)', () => {
    expect(LARGE_COPY_CHARS).toBeGreaterThan(0)
    expect(clipboardWritePlan({ asyncClipboard: true, execCommand: true }, 10).large).toBe(false)
    expect(
      clipboardWritePlan({ asyncClipboard: true, execCommand: true }, LARGE_COPY_CHARS + 1).large
    ).toBe(true)
  })

  it('sizes in KB with one decimal (the same rounding the thread export uses)', () => {
    expect(copySizeKb(0)).toBe(0)
    expect(copySizeKb(999)).toBe(1)
    expect(copySizeKb(1500)).toBe(1.5)
    expect(copySizeKb(12540)).toBe(12.5)
  })
})

describe('M62 — keyboard shortcuts (registry + settings leaves)', () => {
  it('registers the copy-turn and copy-as-context bindings as remappable globals', () => {
    for (const id of ['thread.copyTurn', 'thread.copyContext']) {
      const binding = DEFAULT_BINDINGS.find((b) => b.id === id)
      expect(binding, 'missing binding ' + id).toBeTruthy()
      expect(binding?.when).toBe('global')
      expect(binding?.remappable).toBe(true)
      const combo = parseCombo(binding!.combo)
      expect(combo).not.toBeNull()
      expect(isReservedCombo(combo!)).toBe(false)
    }
    expect(findConflicts(DEFAULT_BINDINGS)).toEqual([])
  })

  it('exposes the matching remappable settings leaves with the same defaults', () => {
    expect(DEFAULT_SETTINGS.shortcuts.copyTurn).toBe('Alt+Shift+C')
    expect(DEFAULT_SETTINGS.shortcuts.copyContext).toBe('Alt+Shift+X')
    const defaults = DEFAULT_BINDINGS.find((b) => b.id === 'thread.copyTurn')
    const context = DEFAULT_BINDINGS.find((b) => b.id === 'thread.copyContext')
    expect(defaults?.combo).toBe(DEFAULT_SETTINGS.shortcuts.copyTurn)
    expect(context?.combo).toBe(DEFAULT_SETTINGS.shortcuts.copyContext)
  })
})
