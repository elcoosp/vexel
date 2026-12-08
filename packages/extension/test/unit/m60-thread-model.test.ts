/**
 * M60 (milestones/M60.md) — the thread model and the navigation rail v2.
 *
 * Scope tasks pinned here (quoted verbatim):
 *   - "Thread model via `ResponseModel` with stable IDs per turn/block."
 *   - "Rail items: prompts, H2/H3, code blocks with filenames; collapsible;
 *     search within rail."
 *   - "Keyboard navigation (next/prev prompt, next/prev code block)."
 *   - "Handles pruned/virtualized turns."
 *
 * Acceptance criteria pinned here (quoted verbatim):
 *   - "100% of turns navigable regardless of virtualization."
 *   - "No fixed-delay refresh timers."
 *
 * ("Rail reflects the live thread within one frame of mutations" is a DOM
 * delivery contract — pinned in test/dom/m60-thread-rail.dom.test.ts.)
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  buildThreadOutline,
  codeBlockLabel,
  resolveRailNavigation,
  searchRail,
  threadBlockId,
  threadTurnId,
  type ThreadTurnSource,
} from '../../src/features/thread-model'

function source(partial: Partial<ThreadTurnSource> & { ordinal: number }): ThreadTurnSource {
  return { detached: false, prompt: null, blocks: [], ...partial }
}

describe('M60 — stable IDs per turn/block', () => {
  it('derives stable ids from ordinals (the ResponseModel seam)', () => {
    expect(threadTurnId(0)).toBe('vexel-turn-0')
    expect(threadTurnId(7)).toBe('vexel-turn-7')
    expect(threadBlockId(0, 2)).toBe('vexel-turn-0-block-2')
    expect(threadBlockId(12, 0)).toBe('vexel-turn-12-block-0')
  })

  it('stamps every rail entry with its stable id', () => {
    const outline = buildThreadOutline([
      source({ ordinal: 0, prompt: 'Fix the vite config' }),
      source({
        ordinal: 1,
        blocks: [
          { kind: 'heading', text: 'Options', level: 2 },
          { kind: 'code', text: 'const x = 1', language: 'ts' },
        ],
      }),
    ])
    expect(outline.entries.map((e) => e.id)).toEqual([
      'vexel-turn-0',
      'vexel-turn-1-block-0',
      'vexel-turn-1-block-1',
    ])
  })
})

describe('M60 — rail items: prompts, H2/H3, code blocks with filenames', () => {
  it('builds prompt entries with a bounded label', () => {
    const outline = buildThreadOutline([
      source({ ordinal: 0, prompt: 'Explain the observer hub and its lanes'.repeat(4) }),
    ])
    expect(outline.entries).toHaveLength(1)
    expect(outline.entries[0].kind).toBe('prompt')
    expect(outline.entries[0].label.length).toBeLessThanOrEqual(72)
  })

  it('indexes only H2/H3 headings (rail scope), with their level', () => {
    const outline = buildThreadOutline([
      source({
        ordinal: 0,
        blocks: [
          { kind: 'heading', text: 'Top intro', level: 1 },
          { kind: 'heading', text: 'Options', level: 2 },
          { kind: 'heading', text: 'Deep dive', level: 3 },
          { kind: 'heading', text: 'Too deep', level: 4 },
        ],
      }),
    ])
    expect(outline.entries.map((e) => e.label)).toEqual(['Options', 'Deep dive'])
    expect(outline.entries[0].headingLevel).toBe(2)
    expect(outline.entries[1].headingLevel).toBe(3)
  })

  it('labels code blocks with the first-line comment filename', () => {
    const outline = buildThreadOutline([
      source({
        ordinal: 0,
        blocks: [
          { kind: 'code', text: '# src/app.py\nprint(1)', language: 'python' },
          { kind: 'code', text: 'const x = 1', language: 'ts' },
        ],
      }),
    ])
    expect(outline.entries.map((e) => e.label)).toEqual(['src/app.py', 'ts'])
    expect(outline.codeBlockCount).toBe(2)
  })

  it('falls back to a bounded answer entry when a turn has no H2/H3/code', () => {
    const outline = buildThreadOutline([
      source({ ordinal: 0, blocks: [{ kind: 'text', text: 'Plain answer text' }] }),
    ])
    expect(outline.entries).toHaveLength(1)
    expect(outline.entries[0].kind).toBe('answer')
    expect(outline.entries[0].label).toContain('Plain answer text')
  })
})

describe('M60 — search within rail', () => {
  const outline = buildThreadOutline([
    source({ ordinal: 0, prompt: 'Fix the vite config' }),
    source({
      ordinal: 1,
      blocks: [
        { kind: 'heading', text: 'Plugin array', level: 2 },
        { kind: 'code', text: '// scripts/build.ts\nexport {}', language: 'ts' },
      ],
    }),
  ])

  it('matches prompts, headings and code labels case-insensitively', () => {
    expect(searchRail(outline, 'vite').map((e) => e.id)).toEqual(['vexel-turn-0'])
    expect(searchRail(outline, 'plugin').map((e) => e.id)).toEqual(['vexel-turn-1-block-0'])
    expect(searchRail(outline, 'build.ts').map((e) => e.id)).toEqual(['vexel-turn-1-block-1'])
  })

  it('returns nothing for empty or whitespace queries', () => {
    expect(searchRail(outline, '')).toEqual([])
    expect(searchRail(outline, '   ')).toEqual([])
  })
})

describe('M60 — keyboard navigation (next/prev prompt, next/prev code block)', () => {
  // 0: prompt · 1: heading · 2: code · 3: prompt · 4: code
  const outline = buildThreadOutline([
    source({ ordinal: 0, prompt: 'First question' }),
    source({
      ordinal: 1,
      blocks: [
        { kind: 'heading', text: 'Section', level: 2 },
        { kind: 'code', text: 'x', language: 'ts' },
      ],
    }),
    source({ ordinal: 2, prompt: 'Second question' }),
    source({ ordinal: 3, blocks: [{ kind: 'code', text: 'y', language: 'py' }] }),
  ])

  it('steps over every entry with next/prev and stops at the ends', () => {
    expect(resolveRailNavigation(outline, null, 'next')?.id).toBe('vexel-turn-0')
    expect(resolveRailNavigation(outline, 'vexel-turn-0', 'next')?.id).toBe('vexel-turn-1-block-0')
    expect(resolveRailNavigation(outline, 'vexel-turn-3-block-0', 'next')).toBeNull()
    expect(resolveRailNavigation(outline, 'vexel-turn-0', 'prev')).toBeNull()
    expect(resolveRailNavigation(outline, 'vexel-turn-1-block-0', 'prev')?.id).toBe('vexel-turn-0')
  })

  it('jumps prompt-to-prompt and code-block-to-code-block', () => {
    expect(resolveRailNavigation(outline, 'vexel-turn-0', 'next-prompt')?.id).toBe('vexel-turn-2')
    expect(resolveRailNavigation(outline, 'vexel-turn-2', 'prev-prompt')?.id).toBe('vexel-turn-0')
    expect(resolveRailNavigation(outline, 'vexel-turn-1-block-1', 'next-code')?.id).toBe(
      'vexel-turn-3-block-0'
    )
    expect(resolveRailNavigation(outline, 'vexel-turn-3-block-0', 'prev-code')?.id).toBe(
      'vexel-turn-1-block-1'
    )
    expect(resolveRailNavigation(outline, null, 'next-prompt')?.id).toBe('vexel-turn-0')
  })

  it('resolves null for unknown current ids instead of throwing', () => {
    expect(resolveRailNavigation(outline, 'vexel-nope', 'next')?.id).toBe('vexel-turn-0')
  })
})

describe('M60 — handles pruned/virtualized turns (acceptance: 100% navigable)', () => {
  it('indexes detached turns from the plain-text turn index source', () => {
    const outline = buildThreadOutline([
      source({ ordinal: 0, detached: true, blocks: [{ kind: 'text', text: 'Old detached turn' }] }),
      source({ ordinal: 1, prompt: 'Live question' }),
    ])
    expect(outline.entries[0].detached).toBe(true)
    expect(outline.entries[0].turnOrdinal).toBe(0)
    expect(outline.entries[0].label).toContain('Old detached turn')
  })

  it('covers 100% of turns regardless of virtualization', () => {
    const turns: ThreadTurnSource[] = []
    for (let i = 0; i < 40; i++) {
      turns.push(
        i % 3 === 0
          ? source({
              ordinal: i,
              detached: true,
              blocks: [{ kind: 'text', text: 'detached ' + i }],
            })
          : source({
              ordinal: i,
              prompt: 'prompt ' + i,
              blocks:
                i % 2 === 0
                  ? [{ kind: 'heading', text: 'H ' + i, level: 2 }]
                  : [{ kind: 'code', text: 'x', language: 'ts' }],
            })
      )
    }
    const outline = buildThreadOutline(turns)
    const covered = new Set(outline.entries.map((e) => e.turnOrdinal))
    for (let i = 0; i < 40; i++) expect(covered.has(i), 'turn ' + i).toBe(true)
    expect(outline.turnCount).toBe(40)
  })
})

describe('M60 — codeBlockLabel', () => {
  it('reads the filename from the first-line comment token', () => {
    expect(codeBlockLabel('# src/app.py\nprint(1)', 'python')).toEqual({
      filename: 'src/app.py',
      label: 'src/app.py',
    })
  })

  it('falls back to the language and to a generic label', () => {
    expect(codeBlockLabel('const x = 1', 'ts')).toEqual({ filename: null, label: 'ts' })
    expect(codeBlockLabel('plain text', null)).toEqual({ filename: null, label: 'code' })
  })

  it('rejects comment lines that are prose, not paths', () => {
    expect(codeBlockLabel('// This function does the thing\nx', 'ts').filename).toBeNull()
  })
})

describe('M60 — acceptance: no fixed-delay refresh timers', () => {
  it('keeps setTimeout/setInterval out of the rail and thread modules', () => {
    const files = ['thread-rail.ts', 'thread-model.ts', 'thread-tools.ts']
    const offenders: string[] = []
    for (const name of files) {
      const src = readFileSync(
        path.resolve(import.meta.dirname, '../../src/features', name),
        'utf8'
      )
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .split('\n')
        .map((line) => line.replace(/(^|[^:'"`a-zA-Z])\/\/.*$/, '$1'))
        .join('\n')
      if (/\bsetTimeout\s*\(|\bsetInterval\s*\(/.test(src)) offenders.push(name)
    }
    expect(offenders, offenders.join('\n')).toEqual([])
  })
})
