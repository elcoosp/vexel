/**
 * M37 (milestones/M37.md) — generate `docs/shortcuts.md` from the keymap.
 *
 * "Cheat sheet overlay and docs generated from the registry." The docs
 * table and the extension's cheat-sheet overlay both derive from
 * `DEFAULT_BINDINGS` + `cheatSheetEntries`, so a registry change without a
 * docs regeneration fails the docs-match-code test
 * (packages/extension/test/unit/shortcut-center.test.ts neighbor in the
 * settings docs pattern).
 *
 * Usage: node scripts/generate-shortcuts-docs.ts
 */
import {
  DEFAULT_BINDINGS,
  applyOverrides,
  cheatSheetEntries,
  comboToString,
  isReservedCombo,
  parseCombo,
} from '../packages/core/src/keymap.ts'
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const HERE = dirname(fileURLToPath(import.meta.url))
const OUT = join(HERE, '..', 'docs', 'shortcuts.md')

const DESCRIPTIONS: Record<string, string> = {
  'thread.scrollLastPrompt': 'Scroll to your last prompt (BUG-07: never fires while typing)',
  'notify.history': 'Open the notification history drawer',
  'help.cheatSheet': 'Show the shortcut cheat sheet (this table)',
  'palette.close': 'Close the palette',
  'palette.next': 'Move the selection down',
  'palette.prev': 'Move the selection up',
  'palette.expand': 'Preview the selected file',
  'palette.dirUp': 'Go to the parent folder',
  'palette.attach': 'Attach the selected entry',
  'palette.toggleMulti': 'Toggle multi-select on the selected rows',
}

const lines: string[] = [
  '# Keyboard shortcuts (generated from the M37 keymap registry)',
  '',
  'This table is GENERATED from `DEFAULT_BINDINGS` in',
  '`packages/core/src/keymap.ts` — regenerate with `node scripts/generate-shortcuts-docs.ts`. The',
  'in-page cheat sheet overlay (Alt+/ by default) renders the same registry,',
  'including your remaps from the options page.',
  '',
  '## Global shortcuts (never fire while typing)',
  '',
  '| Shortcut | Action | Setting |',
  '|---|---|---|',
]

const remaps = Object.fromEntries(
  DEFAULT_BINDINGS.filter((b) => b.when === 'global' && b.remappable).map((b) => [b.id, b.combo])
)
const { bindings } = applyOverrides(DEFAULT_BINDINGS, remaps, 'other')

for (const entry of cheatSheetEntries(
  bindings.filter((b) => b.when === 'global'),
  'other'
)) {
  lines.push(
    `| ${entry.combo} | ${DESCRIPTIONS[entry.id] ?? entry.id} | \`shortcuts.${entry.id.split('.')[1]}\` |`
  )
}

lines.push('')
lines.push('## Palette shortcuts (while the palette is open)')
lines.push('')
lines.push('| Shortcut | Action | Registry id |')
lines.push('|---|---|---|')
for (const entry of cheatSheetEntries(
  bindings.filter((b) => b.when === 'palette-open'),
  'other'
)) {
  lines.push(`| ${entry.combo} | ${DESCRIPTIONS[entry.id] ?? entry.id} | \`${entry.id}\` |`)
}

lines.push('')
lines.push('## Reserved combos (never shipped, never accepted as remaps)')
lines.push('')
lines.push(
  'Plain typing keys, Shift-only printable keys and the Ctrl/Cmd single-character browser layer are rejected by the M37 reservation matrix (`isReservedCombo`), on every OS:'
)
lines.push('')
const examples = ['X', 'Shift+S', 'Ctrl+S', 'Mod+K']
for (const raw of examples) {
  const combo = parseCombo(raw)
  lines.push(`- \`${combo ? comboToString(combo) : raw}\` — reserved: ${isReservedCombo(combo!)}`)
}
lines.push('')
lines.push(
  "The browser-level `Alt+Shift+K` command (chrome.commands) toggles this cheat sheet from the background worker; it is user-editable on the browser's extensions page."
)
lines.push('')

writeFileSync(OUT, lines.join('\n'))
console.log(`wrote ${OUT}`)
