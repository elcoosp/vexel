/**
 * M37 (milestones/M37.md) — the central shortcut dispatcher and its seams.
 *
 * Pinned acceptance criteria (quoted verbatim):
 *   "No default binding collides with common text editing on any OS
 *    (matrix test)."        → core keymap.test.ts (the registry matrix)
 *   "User remaps persist and apply live." → the live-apply blocks here
 *   "Cheat sheet lists all bindings."     → core cheatSheetEntries tests
 * Scope pins exercised here: "IME/`isComposing` guards", "never intercept
 * inside editable elements unless the binding is explicitly editor-scoped"
 * (BUG-07), and the M37 settings section (`shortcuts.*`) validation.
 */
import { afterEach, describe, expect, it } from 'vitest'
import {
  createShortcutCenter,
  getShortcutCenter,
  isEditableTarget,
  resolveShortcut,
  type ResolvedBinding,
} from '../../src/features/shortcut-center.ts'
import { DEFAULT_BINDINGS } from '@vexel/core'
import { parseCombo } from '@vexel/core'
import { getSettingsController } from '../../src/features/../settings/store.ts'
import { validateSettings, DEFAULT_SETTINGS } from '../../src/settings/schema.ts'

function resolvedFrom(bindings = DEFAULT_BINDINGS): ResolvedBinding[] {
  return bindings.flatMap((b) => {
    const combo = parseCombo(b.combo)
    return combo ? [{ binding: b, combo }] : []
  })
}

const ev = (key: string, over: Partial<KeyboardEvent> = {}): KeyboardEvent =>
  ({
    key,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    isComposing: false,
    ...over,
  }) as KeyboardEvent

afterEach(() => {
  getShortcutCenter().dispose()
})

describe('M37 — resolveShortcut decision table', () => {
  const resolved = resolvedFrom()

  it('global bindings fire outside editables and NEVER inside (BUG-07 AC)', () => {
    expect(
      resolveShortcut(resolved, ev('ArrowDown', { altKey: true }), {
        paletteOpen: false,
        editable: false,
      })
    ).toBe('thread.scrollLastPrompt')
    expect(
      resolveShortcut(resolved, ev('ArrowDown', { altKey: true }), {
        paletteOpen: false,
        editable: true,
      })
    ).toBeNull()
  })

  it('IME composition guards every dispatch (M37 scope pin)', () => {
    expect(
      resolveShortcut(resolved, ev('ArrowDown', { altKey: true, isComposing: true }), {
        paletteOpen: false,
        editable: false,
      })
    ).toBeNull()
  })

  it('palette-open bindings fire only while the palette is open', () => {
    expect(
      resolveShortcut(resolved, ev('ArrowDown'), { paletteOpen: false, editable: true })
    ).toBeNull()
    expect(resolveShortcut(resolved, ev('ArrowDown'), { paletteOpen: true, editable: true })).toBe(
      'palette.next'
    )
  })
})

describe('M37 — the shortcut center', () => {
  it('registers handlers, routes, and unregisters (dispose-safe)', () => {
    const center = createShortcutCenter({ platform: 'other' })
    let calls = 0
    const off = center.register('thread.scrollLastPrompt', () => {
      calls++
    })
    const id = center.route(ev('ArrowDown', { altKey: true }), null, {
      preventDefault: () => {},
      stopPropagation: () => {},
    })
    expect(id).toBe('thread.scrollLastPrompt')
    expect(calls).toBe(1)
    off()
    expect(
      center.route(ev('ArrowDown', { altKey: true }), null, {
        preventDefault: () => {},
        stopPropagation: () => {},
      })
    ).toBeNull()
  })

  it('USER REMAPS APPLY LIVE: a settings patch reroutes the combo without re-init', async () => {
    await getSettingsController().resetAll()
    const center = createShortcutCenter({ platform: 'other' })
    let calls = 0
    center.register('thread.scrollLastPrompt', () => {
      calls++
    })
    const res = await getSettingsController().applyPatch({
      shortcuts: { scrollLastPrompt: 'Alt+J', notifyHistory: 'Alt+N', cheatSheet: 'Alt+/' },
    })
    expect(res.ok).toBe(true)
    const after = center.bindings().find((b) => b.id === 'thread.scrollLastPrompt')
    expect(after?.combo).toBe('Alt+J')
    const controls = { preventDefault: () => {}, stopPropagation: () => {} }
    expect(center.route(ev('j', { altKey: true }), null, controls)).toBe('thread.scrollLastPrompt')
    expect(calls).toBe(1)
    expect(center.route(ev('ArrowDown', { altKey: true }), null, controls)).toBeNull()
    await getSettingsController().resetAll()
  })

  it('invalid remaps keep the previous value (validation happens at the schema layer)', async () => {
    await getSettingsController().resetAll()
    const res = await getSettingsController().applyPatch({
      shortcuts: { scrollLastPrompt: 'Ctrl+S', notifyHistory: 'Alt+N', cheatSheet: 'Alt+/' },
    })
    expect(res.ok).toBe(false)
    expect(getSettingsController().snapshot().shortcuts.scrollLastPrompt).toBe('Alt+ArrowDown')
    await getSettingsController().resetAll()
  })

  it('the singleton is per-context and dispose() clears it', () => {
    const a = getShortcutCenter()
    expect(getShortcutCenter()).toBe(a)
    a.dispose()
    expect(getShortcutCenter()).not.toBe(a)
  })

  it('isEditableTarget covers the editables the per-feature guards covered', () => {
    // Node has no Element global — stub it so the instanceof guard engages.
    class FakeElement {
      matches = (): boolean => false
      isContentEditable = true
    }
    ;(globalThis as unknown as { Element?: unknown }).Element ??= FakeElement
    const fake = new FakeElement() as unknown as Element
    expect(isEditableTarget(fake)).toBe(true)
    const inert = Object.assign(Object.create(FakeElement.prototype), {
      matches: (): boolean => false,
      isContentEditable: false,
    }) as unknown as Element
    expect(isEditableTarget(inert)).toBe(false)
    expect(isEditableTarget(null)).toBe(false)
  })
})

describe('M37 — settings schema: the shortcuts section (matrix for remaps)', () => {
  it('defaults validate; reserved, invalid and conflicting remaps fail with precise issues', () => {
    expect(validateSettings(DEFAULT_SETTINGS).ok).toBe(true)

    const reserved = structuredClone(DEFAULT_SETTINGS)
    reserved.shortcuts.scrollLastPrompt = 'Ctrl+S'
    const res = validateSettings(reserved)
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.issues.some((i) => i.path === 'shortcuts.scrollLastPrompt')).toBe(true)
    }

    const junk = structuredClone(DEFAULT_SETTINGS)
    junk.shortcuts.notifyHistory = 'not a combo'
    expect(validateSettings(junk).ok).toBe(false)

    const clash = structuredClone(DEFAULT_SETTINGS)
    clash.shortcuts.scrollLastPrompt = 'Alt+N'
    const clashRes = validateSettings(clash)
    expect(clashRes.ok).toBe(false)
    if (!clashRes.ok) {
      // The conflict reports on the second field holding the shared combo.
      expect(clashRes.issues.some((i) => i.path === 'shortcuts.notifyHistory')).toBe(true)
    }
  })
})

describe('M37 — docs/shortcuts.md is generated from the registry (docs-match-code)', () => {
  it('the committed doc lists exactly the current registry', async () => {
    const fs = await import('node:fs')
    const path = await import('node:path')
    const docPath = path.resolve(import.meta.dirname, '../../../../docs/shortcuts.md')
    expect(fs.existsSync(docPath), 'docs/shortcuts.md must exist').toBe(true)
    const doc = fs.readFileSync(docPath, 'utf8')
    const { cheatSheetEntries } = await import('@vexel/core')
    for (const entry of cheatSheetEntries(DEFAULT_BINDINGS, 'other')) {
      expect(doc).toContain(entry.combo)
    }
    // Every registry id appears via its doc line (the descriptions live in
    // the generator; the doc must mention the binding count and both
    // contexts).
    expect(doc).toContain('## Global shortcuts')
    expect(doc).toContain('## Palette shortcuts')
    expect(doc).toContain('## Reserved combos')
    const lowered = doc.toLowerCase()
    for (const binding of DEFAULT_BINDINGS) {
      expect(lowered).toContain(binding.id.split('.').slice(-1)[0]!.toLowerCase())
    }
  })
})
