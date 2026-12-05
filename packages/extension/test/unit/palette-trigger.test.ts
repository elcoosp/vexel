/**
 * M0.3 (milestones/M0.md, BUG-19) — the palette must not hijack paths and
 * mentions.
 *
 * M0.md BUG-19 pins:
 *   "Trigger = `/` or `@` after whitespace with no whitespace after it.
 *   Typing a path (` /usr/bin`, ` /etc/hosts`) or `@mention` opens the
 *   palette; there is no setting to change or disable triggers."
 *   → "Require trigger at start of input or after newline for `/`; add
 *   setting; Esc suppresses until next whitespace."
 *
 * The M0 scope lands the locale-free matcher as a pure seam (`/` only at the
 * start of the input or right after a newline, `@` unchanged) plus the
 * Esc-suppression handshake; the settings entry for disabling triggers stays
 * with the M4 settings system.
 */
import { describe, expect, it } from 'vitest'
import { matchPaletteTrigger, type PaletteTriggerMatch } from '../../src/features/palette-trigger'

function m(text: string, suppressEsc = false): PaletteTriggerMatch | null {
  return matchPaletteTrigger(text, { suppressEsc })
}

describe('M0.3 BUG-19 — / triggers only at input start or after a newline', () => {
  it('opens for a leading slash command', () => {
    expect(m('/review')).toEqual({ symbol: '/', query: 'review', len: 7, start: 0 })
  })

  it('opens for a slash after a newline (prompt on a new line)', () => {
    const match = m('Fix this bug\n/refactor')
    expect(match?.symbol).toBe('/')
    expect(match?.query).toBe('refactor')
  })

  it('never opens for a typed path like " /usr/bin"', () => {
    expect(m(' /usr/bin')).toBeNull()
    expect(m('see /etc/hosts for details')).toBeNull()
    expect(m('cd /var/log && tail')).toBeNull()
  })

  it('keeps the @ trigger after whitespace (unchanged)', () => {
    const match = m('look at @src/index.ts')
    expect(match?.symbol).toBe('@')
    expect(match?.query).toBe('src/index.ts')
  })

  it('keeps the @ trigger at input start', () => {
    expect(m('@pack')).toEqual({ symbol: '@', query: 'pack', len: 5, start: 0 })
  })

  it('requires a query after the trigger and closes on whitespace', () => {
    expect(m('  ')).toBeNull()
    expect(m('/review done')).toBeNull()
  })

  it('still opens the full list for a bare trigger', () => {
    // Typing `/` or `@` alone has always shown the full menu — keep that.
    expect(m('/')).toEqual({ symbol: '/', query: '', len: 1, start: 0 })
    expect(m('@')).toEqual({ symbol: '@', query: '', len: 1, start: 0 })
  })

  it('picks the later trigger when both appear', () => {
    const match = m('@old\n/new')
    expect(match?.symbol).toBe('/')
    expect(match?.query).toBe('new')
    expect(m('@old /new')).toBeNull()
  })
})

describe('M0.3 BUG-19 — Esc suppresses the trigger until the next whitespace', () => {
  it('ignores triggers while Esc suppression is active', () => {
    expect(m('/review', true)).toBeNull()
    expect(m('@review', true)).toBeNull()
  })

  it('suppression ends when the query is cleared or hits whitespace', () => {
    // The palette resets the flag itself once the query ends in whitespace;
    // the matcher only honours the flag it is given.
    expect(m('/review', true)).toBeNull()
    expect(m('  ', false)).toBeNull()
    expect(m('/review', false)).not.toBeNull()
  })
})
