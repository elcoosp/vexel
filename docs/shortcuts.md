# Keyboard shortcuts (generated from the M37 keymap registry)

This table is GENERATED from `DEFAULT_BINDINGS` in
`packages/core/src/keymap.ts` — regenerate with `node scripts/generate-shortcuts-docs.ts`. The
in-page cheat sheet overlay (Alt+/ by default) renders the same registry,
including your remaps from the options page.

## Global shortcuts (never fire while typing)

| Shortcut | Action | Setting |
|---|---|---|
| Alt+/ | Show the shortcut cheat sheet (this table) | `shortcuts.cheatSheet` |
| Alt+Shift+H | history.open | `shortcuts.open` |
| Alt+Shift+L | library.open | `shortcuts.open` |
| Alt+N | Open the notification history drawer | `shortcuts.history` |
| Alt+Shift+A | readaloud.open | `shortcuts.open` |
| Alt+Shift+R | rewrite.open | `shortcuts.open` |
| Alt+Shift+X | thread.copyContext | `shortcuts.copyContext` |
| Alt+Shift+C | thread.copyTurn | `shortcuts.copyTurn` |
| Ctrl+Alt+ArrowRight | thread.nextCodeBlock | `shortcuts.nextCodeBlock` |
| Ctrl+Alt+ArrowDown | thread.nextPrompt | `shortcuts.nextPrompt` |
| Ctrl+Alt+ArrowLeft | thread.prevCodeBlock | `shortcuts.prevCodeBlock` |
| Ctrl+Alt+ArrowUp | thread.prevPrompt | `shortcuts.prevPrompt` |
| Alt+ArrowDown | Scroll to your last prompt (BUG-07: never fires while typing) | `shortcuts.scrollLastPrompt` |
| Alt+Shift+D | voice.dictate | `shortcuts.dictate` |

## Palette shortcuts (while the palette is open)

| Shortcut | Action | Registry id |
|---|---|---|
| Enter | Attach the selected entry | `palette.attach` |
| Escape | Close the palette | `palette.close` |
| ArrowLeft | Go to the parent folder | `palette.dirUp` |
| ArrowRight | Preview the selected file | `palette.expand` |
| ArrowDown | Move the selection down | `palette.next` |
| ArrowUp | Move the selection up | `palette.prev` |
| Space | Toggle multi-select on the selected rows | `palette.toggleMulti` |

## Reserved combos (never shipped, never accepted as remaps)

Plain typing keys, Shift-only printable keys and the Ctrl/Cmd single-character browser layer are rejected by the M37 reservation matrix (`isReservedCombo`), on every OS:

- `X` — reserved: true
- `Shift+S` — reserved: true
- `Ctrl+S` — reserved: true
- `Ctrl+K` — reserved: true

The browser-level `Alt+Shift+K` command (chrome.commands) toggles this cheat sheet from the background worker; it is user-editable on the browser's extensions page.
