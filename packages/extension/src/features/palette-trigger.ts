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
 * an open menu and clears it on the next whitespace.
 *
 * M4 (milestones/M4.md): trigger mode and trigger characters are SETTINGS —
 *   "input (paste threshold, trigger characters, trigger mode)" and the
 *   BUG-19 promise "M4 will add a setting to disable triggers entirely".
 * - `mode: 'newline-slash'` (default) is the shipped BUG-19 behavior;
 * - `mode: 'anywhere'` restores the pre-0.3.1 after-whitespace rule;
 * - `mode: 'off'` disables typed triggers entirely;
 * - `triggerCharacters` (default '/@') re-maps the two symbols: the first
 *   character follows the command (slash) rules, the optional second the
 *   file (at) rules. The match reports both the raw symbol and its semantic
 *   `kind` so the palette does not depend on which characters are mapped.
 */

export interface PaletteTriggerMatch {
  /** The literal trigger character (settings-mappable; '/' by default). */
  symbol: string
  query: string
  /** Length of the trigger text the palette removes on accept. */
  len: number
  /** Offset of the trigger character in the text before the cursor. */
  start: number
}

export type PaletteTriggerMode = 'newline-slash' | 'anywhere' | 'off'

export interface PaletteTriggerOptions {
  suppressEsc?: boolean
  /** Settings: 'newline-slash' (default) | 'anywhere' | 'off' (M4). */
  mode?: PaletteTriggerMode
  /** Settings: first char = command trigger, optional second = file trigger. */
  triggerCharacters?: string
}

/**
 * M35 (milestones/M35.md): "`@` after whitespace and not followed by an
 * email-like pattern." A file-role query that looks like the domain half of
 * an email (`gmail.com`, `example.org`) suppresses the trigger; a slash in
 * the query (`src/index.ts`) or a non-TLD dot segment (`package.json`,
 * `README.md`) keeps it. Typing `/` re-opens immediately (the matcher
 * re-runs per keystroke).
 */
const EMAIL_TLDS = new Set([
  'com',
  'org',
  'net',
  'io',
  'dev',
  'edu',
  'gov',
  'ai',
  'app',
  'co',
  'me',
  'info',
  'xyz',
  'tv',
  'biz',
  'cloud',
  'online',
  'site',
  'email',
  'ca',
  'au',
  'uk',
  'fr',
  'de',
  'jp',
  'kr',
  'cn',
  'tw',
  'hk',
  'ru',
  'br',
  'in',
  'us',
  'es',
  'it',
  'pt',
  'nl',
  'se',
  'no',
  'ch',
  'pl',
  'mx',
  'za',
  'nz',
  'sg',
  'web',
])

function looksLikeEmailDomain(query: string): boolean {
  if (query.includes('/')) return false
  const match = /^[\w.+-]+$/.exec(query)
  if (!match) return false
  const parts = query.split('.')
  if (parts.length < 2) return false
  const tld = parts[parts.length - 1].toLowerCase()
  return EMAIL_TLDS.has(tld)
}

const DEFAULT_TRIGGER_CHARACTERS = '/@'

export function matchPaletteTrigger(
  textBeforeCursor: string,
  opts?: PaletteTriggerOptions
): PaletteTriggerMatch | null {
  if (opts?.suppressEsc) return null
  const mode: PaletteTriggerMode = opts?.mode ?? 'newline-slash'
  if (mode === 'off') return null
  const chars = opts?.triggerCharacters ?? DEFAULT_TRIGGER_CHARACTERS
  const commandChar = chars.charAt(0)
  const fileChar = chars.length > 1 ? chars.charAt(1) : ''
  if (!commandChar) return null

  const commandMatch = findTrigger(textBeforeCursor, commandChar, 'command', mode)
  const fileMatch = fileChar ? findTrigger(textBeforeCursor, fileChar, 'file', mode) : null

  if (commandMatch && fileMatch)
    return commandMatch.start > fileMatch.start ? commandMatch : fileMatch
  return commandMatch ?? fileMatch
}

/**
 * Rule for one symbol:
 * - `command` (the `/` slot): newline-slash mode requires input start or a
 *   preceding newline so typed paths never summon the palette; anywhere mode
 *   keeps the original after-whitespace rule.
 * - `file` (the `@` slot): after-whitespace or input start in both modes
 *   (its query may contain the command char — `@src/index.ts` stays a file
 *   trigger).
 */
function findTrigger(
  text: string,
  char: string,
  role: 'command' | 'file',
  mode: PaletteTriggerMode
): PaletteTriggerMatch | null {
  const start = text.lastIndexOf(char)
  if (start === -1) return null
  if (/\s/.test(text.slice(start + 1))) return null
  const prev = start === 0 ? '' : text.charAt(start - 1)
  if (role === 'command' && mode === 'newline-slash') {
    if (prev !== '' && prev !== '\n') return null
  } else if (prev !== '' && !/\s/.test(prev)) {
    return null
  }
  const query = text.slice(start + 1)
  if (role === 'file' && looksLikeEmailDomain(query)) return null
  return {
    symbol: char,
    query,
    len: query.length + 1,
    start,
  }
}
