/**
 * M183 (milestones/M183.md) — the power-user keyboard model.
 *
 * "Power-user mode (dense, keyboard-first)" — the options page gains a
 * keyboard layer that only power mode activates. The decision table is a
 * PURE function (the M37 shortcut-center discipline: editable/IME targets
 * are guarded — BUG-07 spirit — and bare modifier presses never fire).
 */
import { describe, expect, it } from 'vitest'

import {
  IA_KEY_HELP,
  isEditableTarget,
  resolveOptionsKey,
  type IaKeyEventLike,
} from '../../src/ia/keyboard.ts'

function key(overrides: Partial<IaKeyEventLike> = {}): IaKeyEventLike {
  return {
    key: 'a',
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    isComposing: false,
    ...overrides,
  }
}

const plain = { editable: false, composing: false }
const editable = { editable: true, composing: false }

describe('M183 — resolveOptionsKey: the keyboard-first decision table', () => {
  it('slashes focus the search box on the page body', () => {
    expect(resolveOptionsKey(key({ key: '/' }), plain)).toBe('focus-search')
  })

  it('brackets move between groups', () => {
    expect(resolveOptionsKey(key({ key: '[' }), plain)).toBe('prev-group')
    expect(resolveOptionsKey(key({ key: ']' }), plain)).toBe('next-group')
  })

  it('Alt+P toggles power mode; bare p and ctrl/meta variants never do', () => {
    expect(resolveOptionsKey(key({ key: 'p', altKey: true }), plain)).toBe('toggle-power')
    expect(resolveOptionsKey(key({ key: 'P', altKey: true }), plain)).toBe('toggle-power')
    expect(resolveOptionsKey(key({ key: 'p' }), plain)).toBeNull()
    expect(resolveOptionsKey(key({ key: 'p', altKey: true, ctrlKey: true }), plain)).toBeNull()
    expect(resolveOptionsKey(key({ key: 'p', altKey: true, metaKey: true }), plain)).toBeNull()
  })

  it('Escape always answers escape', () => {
    expect(resolveOptionsKey(key({ key: 'Escape' }), plain)).toBe('escape')
    expect(resolveOptionsKey(key({ key: 'Escape' }), editable)).toBe('escape')
  })

  it('editable targets are guarded: only Escape passes (BUG-07 spirit)', () => {
    expect(resolveOptionsKey(key({ key: '/' }), editable)).toBeNull()
    expect(resolveOptionsKey(key({ key: '[' }), editable)).toBeNull()
    expect(resolveOptionsKey(key({ key: ']' }), editable)).toBeNull()
    expect(resolveOptionsKey(key({ key: 'p', altKey: true }), editable)).toBeNull()
  })

  it('IME composition is guarded: nothing fires mid-composition', () => {
    const composing = { editable: false, composing: true }
    expect(resolveOptionsKey(key({ key: '/' }), composing)).toBeNull()
    expect(resolveOptionsKey(key({ key: ']' }), composing)).toBeNull()
    expect(resolveOptionsKey(key({ key: 'p', altKey: true }), composing)).toBeNull()
  })

  it('modifier-chorded slashes and brackets never fire', () => {
    expect(resolveOptionsKey(key({ key: '/', ctrlKey: true }), plain)).toBeNull()
    expect(resolveOptionsKey(key({ key: '[', metaKey: true }), plain)).toBeNull()
    expect(resolveOptionsKey(key({ key: ']', altKey: true }), plain)).toBeNull()
  })

  it('unlisted keys answer null', () => {
    expect(resolveOptionsKey(key({ key: 'Enter' }), plain)).toBeNull()
    expect(resolveOptionsKey(key({ key: 'Shift' }), plain)).toBeNull()
    expect(resolveOptionsKey(key({ key: '' }), plain)).toBeNull()
  })
})

describe('M183 — isEditableTarget: the guard the table rides on', () => {
  it('names inputs, textareas, selects and contenteditables editable', () => {
    expect(isEditableTarget({ tagName: 'INPUT' })).toBe(true)
    expect(isEditableTarget({ tagName: 'TEXTAREA' })).toBe(true)
    expect(isEditableTarget({ tagName: 'SELECT' })).toBe(true)
    expect(isEditableTarget({ tagName: 'DIV', isContentEditable: true })).toBe(true)
  })

  it('the page body and buttons are not editable', () => {
    expect(isEditableTarget({ tagName: 'BODY' })).toBe(false)
    expect(isEditableTarget({ tagName: 'BUTTON' })).toBe(false)
    expect(isEditableTarget({ tagName: 'A' })).toBe(false)
  })

  it('null/undefined targets (document keydown) are not editable', () => {
    expect(isEditableTarget(null)).toBe(false)
    expect(isEditableTarget(undefined)).toBe(false)
  })
})

describe('M183 — IA_KEY_HELP: the help line the page and docs render', () => {
  it('documents exactly the four actions and no secret chords', () => {
    expect(IA_KEY_HELP.map((entry) => entry.combo)).toEqual(['/', '[', ']', 'Alt+P'])
  })
})
