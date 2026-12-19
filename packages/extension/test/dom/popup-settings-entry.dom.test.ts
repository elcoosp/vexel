/**
 * M183 (milestones/M183.md) — the popup's consistent settings entry point.
 *
 * "Implement navigation and consistent entry points." — the popup ships
 * "Open settings" and its href is BUILT through the IA resolver (the same
 * one the options nav and the deep links use), so the entry point cannot
 * drift from the registry: an anchor that stops resolving fails here.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'

import { settingsEntryHref, SETTINGS_ENTRY_ANCHOR } from '../../src/ia/entry-points.ts'
import { iaAnchorContext, resolveIaAnchor } from '../../src/ia/registry.ts'
import { SETTINGS_FIELDS } from '../../src/settings/schema.ts'

const POPUP_HTML = path.resolve(import.meta.dirname, '../../public/popup.html')

describe('M183 — the popup settings entry point routes through the IA resolver', () => {
  it('the href is the resolved essentials group anchor on the options page', () => {
    expect(SETTINGS_ENTRY_ANCHOR).toBe('#group=essentials')
    expect(settingsEntryHref()).toBe('options.html#group=essentials')
    const resolution = resolveIaAnchor(SETTINGS_ENTRY_ANCHOR, iaAnchorContext(SETTINGS_FIELDS))
    expect(resolution).toEqual({
      status: 'resolved',
      anchor: { kind: 'group', id: 'essentials' },
    })
  })

  it('the popup footer carries the link (structure pin, the M63 deep-link discipline)', () => {
    const html = readFileSync(POPUP_HTML, 'utf8')
    const footer = html.slice(html.indexOf('popup-footer'))
    expect(footer).toContain('id="link-settings"')
  })
})
