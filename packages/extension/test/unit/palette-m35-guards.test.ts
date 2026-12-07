/**
 * M35 (milestones/M35.md) — input-handling guards in the wrapper.
 *
 * "Browser: IME composition does not trigger." The wrapper guard is a
 * source contract (the full surface mounts only in a real browser — M25
 * layer): keyup/keydown handlers drop isComposing events, so mid-conversion
 * kana/hangul never summons or steers the palette. Docs-match-code pattern.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = readFileSync(path.resolve(import.meta.dirname, '../../src/features/palette.ts'), 'utf8')

describe('M35 — IME composition guard (wrapper seam)', () => {
  it('both key handlers drop isComposing events before trigger matching', () => {
    expect(SRC).toMatch(
      /const handleEditableKeyup = \(e: KeyboardEvent\): void => \{\s*\n\s*\/\/ M35: IME composition/
    )
    expect(SRC).toMatch(
      /const handlePaletteKeydown = \(e: KeyboardEvent\): void => \{\s*\n\s*if \(e\.isComposing\) return/
    )
  })

  it('space/shift multi-select keys are wired keyboard-only in files mode', () => {
    expect(SRC).toMatch(/e\.key === ' ' && s\.mode === 'files'/)
    expect(SRC).toMatch(/type: 'attachSelected', pack: e\.shiftKey/)
  })
})
