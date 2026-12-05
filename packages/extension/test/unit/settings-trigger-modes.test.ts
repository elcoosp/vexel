/**
 * M4 (milestones/M4.md, BUG-19 setting) — trigger mode and trigger characters
 * become settings, and the pure matcher honors them.
 *
 * M4.md scope pins: "input (paste threshold, trigger characters, trigger
 * mode)". The M0.3 matcher comment promised this seam: "`suppressEsc` is the
 * Esc handshake: ... (M4 will add a setting to disable triggers entirely)".
 *
 * Modes (BUG-19 baseline = `newline-slash`):
 * - `newline-slash`: `/` only at input start or after a newline; `@` after
 *   whitespace (today's shipped behavior — pinned by palette-trigger.test.ts);
 * - `anywhere`: the pre-BUG-19 rule for both symbols (after whitespace);
 * - `off`: the palette never opens from typed text.
 */
import { describe, expect, it } from 'vitest'
import { matchPaletteTrigger } from '../../src/features/palette-trigger'

describe('M4 — trigger mode settings', () => {
  it('defaults keep the shipped BUG-19 behavior (newline-slash)', () => {
    expect(matchPaletteTrigger('/rev')).toMatchObject({ symbol: '/', query: 'rev' })
    expect(matchPaletteTrigger(' /usr/bin')).toBeNull()
    expect(matchPaletteTrigger('see /etc/hosts')).toBeNull()
    expect(matchPaletteTrigger('look at @src/index.ts')).toMatchObject({
      symbol: '@',
      query: 'src/index.ts',
    })
  })

  it("mode 'off' disables triggers entirely (M4: 'a setting to disable triggers')", () => {
    expect(matchPaletteTrigger('/rev', { mode: 'off' })).toBeNull()
    expect(matchPaletteTrigger('look at @src/index.ts', { mode: 'off' })).toBeNull()
    expect(matchPaletteTrigger('plain typing', { mode: 'off' })).toBeNull()
  })

  it("mode 'anywhere' restores the pre-BUG-19 after-whitespace rule for both symbols", () => {
    expect(matchPaletteTrigger('see /etc', { mode: 'anywhere' })).toMatchObject({
      symbol: '/',
      query: 'etc',
    })
    expect(matchPaletteTrigger(' /usr', { mode: 'anywhere' })).toMatchObject({
      symbol: '/',
      query: 'usr',
    })
    // The matcher still looks at the LAST trigger character: ' /usr/bin'
    // ends in 'r/bin', whose '/' is glued to 'r' — the historical (pre-BUG-19)
    // rule never opened for it either.
    expect(matchPaletteTrigger(' /usr/bin', { mode: 'anywhere' })).toBeNull()
    // A '/' glued to a word is still not a command (no whitespace before it).
    expect(matchPaletteTrigger('and/or', { mode: 'anywhere' })).toBeNull()
    // Query must still have no whitespace ("no whitespace after it").
    expect(matchPaletteTrigger('see /etc/hosts for details', { mode: 'anywhere' })).toBeNull()
  })

  it('custom trigger characters: first char = command trigger, second = file trigger', () => {
    const opts = { triggerCharacters: '!$' }
    expect(matchPaletteTrigger('!de', opts)).toMatchObject({
      symbol: '!',
      query: 'de',
    })
    expect(matchPaletteTrigger('look at $src/main.rs', opts)).toMatchObject({
      symbol: '$',
      query: 'src/main.rs',
    })
    // The default chars lose their meaning when reconfigured away.
    expect(matchPaletteTrigger('/rev', opts)).toBeNull()
    expect(matchPaletteTrigger('a @b', opts)).toBeNull()
  })

  it('custom characters keep their per-symbol rules (slash-like at line start, at-like after whitespace)', () => {
    const opts = { triggerCharacters: '!$' }
    // The command char follows the newline-slash rule even when customized.
    expect(matchPaletteTrigger('hello !de', opts)).toBeNull()
    expect(matchPaletteTrigger('hello\n!de', opts)).toMatchObject({ symbol: '!', query: 'de' })
    // The file char keeps the after-whitespace rule when customized.
    expect(matchPaletteTrigger('x $', opts)).toMatchObject({ symbol: '$', query: '' })
  })

  it('Esc suppression keeps precedence over every mode', () => {
    expect(matchPaletteTrigger('/rev', { mode: 'anywhere', suppressEsc: true })).toBeNull()
  })
})
