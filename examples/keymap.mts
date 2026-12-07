/**
 * M37 example — the keyboard shortcut registry.
 *
 * Walks what @vexel/core's keymap adds: canonical combo parsing with
 * platform-correct Mod resolution, the text-editing reservation matrix that
 * keeps defaults collision-free (the M37 matrix acceptance criterion), the
 * conflict-aware remap application, and the cheat-sheet listing generated
 * from the same registry the extension renders.
 *
 * Run: node examples/keymap.mts
 */
import {
  DEFAULT_BINDINGS,
  applyOverrides,
  cheatSheetEntries,
  comboToString,
  findConflicts,
  formatComboForDisplay,
  isReservedCombo,
  matchesEvent,
  parseCombo,
} from '../packages/core/src/index.ts'

// 1. Parsing: order-insensitive, canonical, platform-correct Mod.
console.log('1. parse "shift+alt+n"      →', comboToString(parseCombo('shift+alt+n')!))
console.log('   parse "Mod+K" (apple)    →', comboToString(parseCombo('Mod+K', 'apple')!), '(Cmd)')
console.log('   parse "Mod+K" (other)    →', comboToString(parseCombo('Mod+K', 'other')!), '(Ctrl)')
console.log('   parse "Alt"              →', parseCombo('Alt'), '(bare modifiers are invalid)')

// 2. The reservation matrix: what the defaults must never collide with.
for (const raw of ['X', 'Ctrl+S', 'Alt+N', 'Alt+ArrowDown']) {
  console.log(`2. isReservedCombo("${raw}") →`, isReservedCombo(parseCombo(raw)!))
}

// 3. Event matching: the dispatch decision the shortcut center runs.
const combo = parseCombo('Alt+ArrowDown')!
console.log(
  '3. Alt+ArrowDown matches Alt+ArrowDown keydown:',
  matchesEvent(combo, {
    key: 'ArrowDown',
    altKey: true,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
  })
)

// 4. Remaps: valid apply live, reserved/clashing ones are rejected with issues.
const res = applyOverrides(DEFAULT_BINDINGS, {
  'thread.scrollLastPrompt': 'Alt+J',
  'notify.history': 'Ctrl+S',
})
for (const issue of res.issues) console.log('4. rejected:', issue.id, `(${issue.reason})`)
console.log(
  '   scrollLastPrompt remapped to:',
  res.bindings.find((b) => b.id === 'thread.scrollLastPrompt')?.combo
)

// 5. Conflict detection across a registry.
const clash = findConflicts([
  { id: 'a', combo: 'Alt+J', when: 'global', remappable: true },
  { id: 'b', combo: 'Alt+J', when: 'global', remappable: true },
])
console.log('5. conflicts:', clash)

// 6. The cheat sheet, generated from the registry (docs/shortcuts.md uses
//    the same call with the 'other' platform table).
console.log('6. cheat sheet (apple):')
for (const entry of cheatSheetEntries(res.bindings, 'apple')) {
  console.log(
    `   ${formatComboForDisplay(parseCombo(entry.combo, 'apple')!, 'apple').padEnd(8)} ${entry.id}`
  )
}

console.log('M37 keymap example done.')
