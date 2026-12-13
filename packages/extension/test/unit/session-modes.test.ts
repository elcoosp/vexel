/**
 * session-modes — the M93 pure session-mode semantics (unit tests).
 *
 * milestones/M93.md scope, quoted verbatim:
 *   - "Mode definitions as skills with `mode: true`."
 *   - "Instruction placement strategy (first message vs each message)
 *      documented and configurable."
 *   - "Mode memory per thread."
 *   - "Guard against mode text leaking into exports unless chosen."
 *
 * Acceptance criteria pinned here (quoted where the test enforces them):
 *   - "Mode applied consistently across turns." → the compose decision
 *     table: `every-message` prefixes EVERY ordinal, `first-message`
 *     prefixes ordinal 0 only — and nothing else.
 *   - "Export option excludes mode text." → stripModePreface removes the
 *     composed preface block and leaves every other prompt byte-identical;
 *     the render pipeline's promptTransform seam carries it into the M61
 *     export.
 *
 * Pure logic only (no chrome.*, no DOM — the prompt-template.ts
 * discipline): the picker options, the placement strategy, the per-thread
 * memory and the export guard are pinned here; the DOM bar is pinned by
 * the dom project.
 */
import { describe, expect, it } from 'vitest'
import {
  collectSessionModes,
  composeModePrompt,
  DEFAULT_MODE_PLACEMENT,
  forgetThreadMode,
  modePickerOptions,
  MODE_PREFACE_CLOSE,
  modePrefaceOpen,
  nextPrefaceOrdinal,
  rememberThreadMode,
  resolveThreadMode,
  stripModePreface,
  threadKeyFromUrl,
  type ModePlacement,
  type SessionModeDefinition,
  type ThreadModeMemory,
} from '../../src/features/session-modes'
import { BUILTIN_SESSION_MODE_DOCS } from '../../src/features/session-modes-bar'
import { parseSkillV2 } from '@vexel/core'
import {
  filterExportBlocks,
  type ExportOptions,
  type ExportTurn,
} from '../../src/features/export/render'

/** The built-in mode definitions, parsed once for the whole suite. */
function builtinModes(): SessionModeDefinition[] {
  return collectSessionModes(BUILTIN_SESSION_MODE_DOCS)
}

// ---------------------------------------------------------------------------
// Mode definitions as skills with `mode: true`
// ---------------------------------------------------------------------------

describe('M93 — mode definitions are skills with mode: true', () => {
  it('collects the built-in modes out of skills-v2 documents', () => {
    const modes = builtinModes()
    expect(modes.map((m) => m.id)).toEqual(['architect-mode', 'debugger-mode', 'reviewer-mode'])
    for (const mode of modes) {
      expect(mode.instructions.trim()).not.toBe('')
      expect(mode.description.trim()).not.toBe('')
    }
  })

  it('ignores skills without mode: true and fail-closed parses', () => {
    const plain = [
      '---',
      'name: plain-skill',
      'description: An ordinary skill, not a mode.',
      '---',
      '',
      'Body.',
    ].join('\n')
    const broken = '---\nname: broken-mode\ndescription: no boolean mode\nmode: yes\n---\nbody'
    const docs = [
      ...BUILTIN_SESSION_MODE_DOCS,
      { raw: plain },
      { raw: broken, fallbackName: 'broken-mode' },
    ]
    expect(collectSessionModes(docs).map((m) => m.id)).toEqual([
      'architect-mode',
      'debugger-mode',
      'reviewer-mode',
    ])
  })

  it('dedupes by id, first definition wins', () => {
    const second = [
      '---',
      'name: architect-mode',
      'description: A duplicate declaration.',
      'mode: true',
      '---',
      '',
      'Other instructions.',
    ].join('\n')
    const modes = collectSessionModes([{ raw: BUILTIN_SESSION_MODE_DOCS[0].raw }, { raw: second }])
    expect(modes).toHaveLength(1)
    expect(modes[0].instructions).not.toBe('Other instructions.')
  })

  it('exposes picker options sorted by label with the Off sentinel supplied by the UI', () => {
    const modes = builtinModes()
    const options = modePickerOptions(modes)
    expect(options.map((o) => o.id)).toEqual(['architect-mode', 'debugger-mode', 'reviewer-mode'])
    for (const option of options) expect(option.label.length).toBeGreaterThan(0)
  })

  it('built-in mode documents parse clean through parseSkillV2 with mode: true', () => {
    for (const doc of BUILTIN_SESSION_MODE_DOCS) {
      const parsed = parseSkillV2(doc.raw, doc.fallbackName ?? '')
      if (!parsed.ok)
        throw new Error('builtin mode failed to parse: ' + JSON.stringify(parsed.violations))
      expect(parsed.meta.mode).toBe(true)
    }
  })
})

// ---------------------------------------------------------------------------
// The placement strategy — "Mode applied consistently across turns"
// ---------------------------------------------------------------------------

describe('M93 — the placement strategy composes consistently across turns', () => {
  const MODE = { id: 'architect-mode', instructions: 'Think in systems and trade-offs.' }
  const preface = modePrefaceOpen(MODE.id)

  it('every-message prefixes ordinal 0 AND ordinal 1 (and beyond)', () => {
    for (const ordinal of [0, 1, 7]) {
      const composed = composeModePrompt(MODE, 'every-message', ordinal, 'Fix the bug.')
      expect(composed.prefixed).toBe(true)
      expect(composed.text.startsWith(preface)).toBe(true)
      expect(composed.text.endsWith('Fix the bug.')).toBe(true)
    }
  })

  it('first-message prefixes ordinal 0 only', () => {
    const first = composeModePrompt(MODE, 'first-message', 0, 'Fix the bug.')
    expect(first.prefixed).toBe(true)
    const second = composeModePrompt(MODE, 'first-message', 1, 'Now the tests.')
    expect(second.prefixed).toBe(false)
    expect(second.text).toBe('Now the tests.')
  })

  it('keeps the user text byte-identical after the preface separator', () => {
    const userText = 'Line one\n\nLine two with `code`.'
    const composed = composeModePrompt(MODE, 'every-message', 0, userText)
    // block = open + '\n' + instructions + '\n' + close; the separator is '\n\n'.
    const prefaceLength =
      preface.length + 1 + MODE.instructions.length + 1 + MODE_PREFACE_CLOSE.length + 2
    expect(composed.text.slice(prefaceLength)).toBe(userText)
  })

  it('the preface wraps the instructions between machine-matchable markers', () => {
    const composed = composeModePrompt(MODE, 'every-message', 0, '')
    expect(composed.text).toContain('[[vexel-mode:architect-mode]]')
    expect(composed.text).toContain(MODE.instructions)
    expect(composed.text).toContain(MODE_PREFACE_CLOSE)
  })

  it('the default placement is first-message', () => {
    expect(DEFAULT_MODE_PLACEMENT).toBe<ModePlacement>('first-message')
  })
})

// ---------------------------------------------------------------------------
// The export guard — "Export option excludes mode text"
// ---------------------------------------------------------------------------

describe('M93 — the export guard strips the mode preface', () => {
  const MODE = { id: 'reviewer-mode', instructions: 'Review with high rigor.' }

  it('strips a composed preface and keeps the user text', () => {
    const composed = composeModePrompt(MODE, 'every-message', 0, 'Please review the diff.')
    expect(stripModePreface(composed.text)).toBe('Please review the diff.')
  })

  it('leaves prompts without a preface byte-identical', () => {
    const plain = 'An ordinary prompt [[with brackets]] inside.'
    expect(stripModePreface(plain)).toBe(plain)
  })

  it('maps an preface-only prompt to empty (the renderer nulls it)', () => {
    const composed = composeModePrompt(MODE, 'every-message', 0, '')
    expect(stripModePreface(composed.text)).toBe('')
  })

  it('strips prefaces of ANY active mode id from a thread export', () => {
    const switched = composeModePrompt(
      { id: 'debugger-mode', instructions: 'x' },
      'every-message',
      0,
      'body'
    )
    expect(stripModePreface(switched.text)).toBe('body')
  })
})

// ---------------------------------------------------------------------------
// Mode memory per thread
// ---------------------------------------------------------------------------

describe('M93 — mode memory is per thread', () => {
  const key = (name: string): string => 'example.com/chat/' + name

  it('remembers, resolves and forgets a mode for one thread key', () => {
    let memory: ThreadModeMemory = {}
    expect(resolveThreadMode(memory, key('a'))).toBeNull()
    memory = rememberThreadMode(memory, key('a'), 'architect-mode', 'every-message')
    expect(resolveThreadMode(memory, key('a'))).toEqual({
      modeId: 'architect-mode',
      placement: 'every-message',
      appliedTurns: 0,
    })
    memory = forgetThreadMode(memory, key('a'))
    expect(resolveThreadMode(memory, key('a'))).toBeNull()
    expect(memory).toEqual({})
  })

  it('keeps two threads independent', () => {
    let memory: ThreadModeMemory = {}
    memory = rememberThreadMode(memory, key('a'), 'architect-mode', 'first-message')
    memory = rememberThreadMode(memory, key('b'), 'reviewer-mode', 'every-message', 2)
    expect(resolveThreadMode(memory, key('a'))?.modeId).toBe('architect-mode')
    expect(resolveThreadMode(memory, key('b'))).toEqual({
      modeId: 'reviewer-mode',
      placement: 'every-message',
      appliedTurns: 2,
    })
  })

  it('re-selecting the same mode with a different placement replaces the entry', () => {
    let memory: ThreadModeMemory = {}
    memory = rememberThreadMode(memory, key('a'), 'architect-mode', 'first-message', 3)
    memory = rememberThreadMode(memory, key('a'), 'architect-mode', 'every-message')
    expect(resolveThreadMode(memory, key('a'))).toEqual({
      modeId: 'architect-mode',
      placement: 'every-message',
      appliedTurns: 0,
    })
  })

  it('resolving an unknown thread returns null without mutating the memory', () => {
    const memory = rememberThreadMode({}, key('a'), 'architect-mode', 'first-message')
    expect(resolveThreadMode(memory, key('missing'))).toBeNull()
    expect(Object.keys(memory)).toEqual([key('a')])
  })
})

// ---------------------------------------------------------------------------
// The thread key — mode memory keyed on the conversation URL
// ---------------------------------------------------------------------------

describe('M93 — threadKeyFromUrl keys memory on the conversation', () => {
  it('keeps origin + path, drops query and hash', () => {
    expect(threadKeyFromUrl('https://example.com/chat/abc?hl=en#top')).toBe('example.com/chat/abc')
    expect(threadKeyFromUrl('https://example.com/chat/abc?hl=en')).toBe('example.com/chat/abc')
  })

  it('keeps an empty path as "/"', () => {
    expect(threadKeyFromUrl('https://example.com/')).toBe('example.com/')
  })

  it('answers null for non-http(s) and unusable input', () => {
    expect(threadKeyFromUrl('about:blank')).toBeNull()
    expect(threadKeyFromUrl('chrome-extension://abc/vault.html')).toBeNull()
    expect(threadKeyFromUrl('')).toBeNull()
    expect(threadKeyFromUrl(null)).toBeNull()
    expect(threadKeyFromUrl(undefined)).toBeNull()
    expect(threadKeyFromUrl('not a url at all')).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// The render seam — the M61 export pipeline carries the guard
// ---------------------------------------------------------------------------

describe('M93 — the render pipeline applies the prompt transform', () => {
  const MODE = { id: 'architect-mode', instructions: 'Think in systems.' }

  const turn = (prompt: string | null): ExportTurn => ({
    ordinal: 0,
    prompt,
    blocks: [{ kind: 'text', text: 'Answer.' }],
    attachments: [],
    complete: true,
  })

  const options = (transform: ((prompt: string) => string) | undefined): ExportOptions => ({
    format: 'markdown',
    selectedTurns: 'all',
    includeCode: true,
    includeAttachments: true,
    includeCitations: true,
    promptTransform: transform,
  })

  it('strips the preface through the transform', () => {
    const composed = composeModePrompt(MODE, 'every-message', 0, 'Ship the page.')
    const out = filterExportBlocks(turn(composed.text), options(stripModePreface))
    expect(out.prompt).toBe('Ship the page.')
  })

  it('maps a preface-only prompt to null (no phantom prompt line)', () => {
    const composed = composeModePrompt(MODE, 'every-message', 0, '')
    const out = filterExportBlocks(turn(composed.text), options(stripModePreface))
    expect(out.prompt).toBeNull()
  })

  it('leaves the prompt untouched without a transform', () => {
    const out = filterExportBlocks(turn('ordinary'), options(undefined))
    expect(out.prompt).toBe('ordinary')
  })
})

// ---------------------------------------------------------------------------
// The next-preface ordinal the bar composes with
// ---------------------------------------------------------------------------

describe('M93 — the next preface ordinal rides the memory entry', () => {
  it('starts at 0 and advances with each applied preface', () => {
    let memory: ThreadModeMemory = {}
    memory = rememberThreadMode(memory, 'k', 'architect-mode', 'every-message')
    expect(nextPrefaceOrdinal(resolveThreadMode(memory, 'k'))).toBe(0)
    memory = rememberThreadMode(memory, 'k', 'architect-mode', 'every-message', 3)
    expect(nextPrefaceOrdinal(resolveThreadMode(memory, 'k'))).toBe(3)
  })

  it('answers 0 when no mode is active', () => {
    expect(nextPrefaceOrdinal(null)).toBe(0)
  })
})
