/**
 * M0.3 (milestones/M0.md, BUG-19) — the palette trigger matcher.
 *
 *   "Trigger = `/` or `@` after whitespace with no whitespace after it.
 *   Typing a path (` /usr/bin`, ` /etc/hosts`) or `@mention` opens the
 *   palette." → "Require trigger at start of input or after newline for `/`;
 *   add setting; Esc suppresses until next whitespace."
 *
 * Pure seam (unit-tested and benched): `@` keeps the original
 * after-whitespace rule; `/` additionally requires the start of the input or
 * a preceding newline, so paths like ` /usr/bin` never summon the palette.
 * `suppressEsc` is the Esc handshake: the palette sets it when Escape closes
 * an open menu and clears it on the next whitespace (M4 will add a setting
 * to disable triggers entirely).
 */

export interface PaletteTriggerMatch {
  symbol: '/' | '@'
  query: string
  /** Length of the trigger text the palette removes on accept. */
  len: number
  /** Offset of the trigger character in the text before the cursor. */
  start: number
}

export interface PaletteTriggerOptions {
  suppressEsc?: boolean
}

export function matchPaletteTrigger(
  textBeforeCursor: string,
  opts?: PaletteTriggerOptions
): PaletteTriggerMatch | null {
  if (opts?.suppressEsc) return null
  const lastSlash = textBeforeCursor.lastIndexOf('/')
  const lastAt = textBeforeCursor.lastIndexOf('@')
  if (lastSlash === -1 && lastAt === -1) return null

  // Validity is per-symbol: a '/' is a command only at the start of the
  // input or on a new line (typed paths never summon the palette); '@'
  // keeps the original after-whitespace rule (or input start) and its
  // query may contain '/' — so '@src/index.ts' stays a file trigger.
  const validSlash = (() => {
    if (lastSlash === -1) return false
    if (/\s/.test(textBeforeCursor.slice(lastSlash + 1))) return false
    const prev = lastSlash === 0 ? '' : textBeforeCursor.charAt(lastSlash - 1)
    return prev === '' || prev === '\n'
  })()
  const validAt = (() => {
    if (lastAt === -1) return false
    if (/\s/.test(textBeforeCursor.slice(lastAt + 1))) return false
    const prev = lastAt === 0 ? '' : textBeforeCursor.charAt(lastAt - 1)
    return prev === '' || /\s/.test(prev)
  })()

  if (validSlash && validAt) {
    const useSlash = lastSlash > lastAt
    return buildMatch(useSlash ? '/' : '@', useSlash ? lastSlash : lastAt, textBeforeCursor)
  }
  if (validSlash) return buildMatch('/', lastSlash, textBeforeCursor)
  if (validAt) return buildMatch('@', lastAt, textBeforeCursor)
  return null
}

function buildMatch(symbol: '/' | '@', start: number, text: string): PaletteTriggerMatch {
  const query = text.slice(start + 1)
  return { symbol, query, len: query.length + 1, start }
}
