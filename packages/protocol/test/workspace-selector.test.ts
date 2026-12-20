/**
 * M16 (milestones/M16.md) — the workspace selector reaches the catalogue.
 *
 * Scope lines pinned here (quoted verbatim):
 *   "Extension UI: workspace picker in palette and popup; paths are always
 *    workspace-relative."
 *
 * The picker's selection rides the existing `ws` body field (M16): the daemon
 * and the bridge have resolved `ws` on every fs/git route since the M16
 * server work, but the catalogue schemas STRIPPED the field (objectSchema
 * keeps only declared keys), so a content-script payload carrying `ws` never
 * reached a handler. These pins keep the catalogue and the transports in
 * lock-step: the picker cannot ship with a selector the bus silently drops.
 */
import { describe, expect, it } from 'vitest'

import { CATALOG } from '../src/catalog'

/** The routes the picker's selection must reach (the fs/git context seam). */
const WS_ROUTES = [
  'fs.browse',
  'fs.read',
  'fs.write',
  'fs.writeConfirm',
  'fs.pack',
  'git.diff',
] as const

describe('protocol/catalog — M16 workspace selector', () => {
  it('carries an optional `ws` selector on every fs/git context route the daemon resolves', () => {
    for (const name of WS_ROUTES) {
      const entry = CATALOG[name]
      expect(entry, name + ' exists in the catalogue').toBeDefined()
      // Presence + optionality ride the validator (the DSL keeps only
      // declared keys, so an accepted-and-preserved `ws` is the proof).
      const without = entry.request.validate(SEED[name])
      expect(without.ok, name + ' validates without `ws` (optional)').toBe(true)
      const withWs = entry.request.validate({ ...(SEED[name] as object), ws: 'w-app' })
      expect(withWs.ok, name + ' validates with `ws` (declared)').toBe(true)
    }
  })

  it('the `ws` selector validates as a bounded string (max 200, matching the other routes)', () => {
    for (const name of WS_ROUTES) {
      const checked = CATALOG[name].request.validate({ ...(SEED[name] as object), ws: 'w-app' })
      expect(checked.ok, name + ' accepts a workspace selector').toBe(true)
      if (!checked.ok) continue
      expect((checked.value as Record<string, unknown>)['ws']).toBe('w-app')
    }
    const tooLong = CATALOG['fs.browse'].request.validate({ dir: 'src', ws: 'w'.repeat(201) })
    expect(tooLong.ok, 'a >200-char selector is refused').toBe(false)
    const wrongType = CATALOG['fs.read'].request.validate({ relPath: 'a.ts', ws: 42 })
    expect(wrongType.ok, 'a numeric selector is refused').toBe(false)
  })

  it('absent `ws` keeps validating (empty still selects the first workspace — back-compat)', () => {
    const checked = CATALOG['fs.browse'].request.validate({ dir: 'src' })
    if (!checked.ok) throw new Error('bare fs.browse must validate')
    expect((checked.value as Record<string, unknown>)['ws']).toBeUndefined()
  })

  it('defines the `workspace.list` discovery method the picker rides', () => {
    const entry = CATALOG['workspace.list']
    expect(entry).toBeDefined()
    // The request is empty — listing is a read of the daemon's registry.
    const checked = entry.request.validate({})
    expect(checked.ok).toBe(true)
    const answered = entry.response.validate({
      ok: true,
      count: 2,
      workspaces: [
        { id: 'w-app', name: 'app', readonly: true },
        { id: 'w-docs', name: 'docs' },
      ],
    })
    expect(answered.ok, 'the companion `workspace.list` shape validates').toBe(true)
    const missingName = entry.response.validate({
      ok: true,
      count: 1,
      workspaces: [{ id: 'w-app' }],
    })
    expect(missingName.ok, 'a row without a name is refused').toBe(false)
  })

  it('never exposes absolute paths through the discovery answer (least privilege)', () => {
    const entry = CATALOG['workspace.list']
    const leaked = entry.response.validate({
      ok: true,
      count: 1,
      workspaces: [{ id: 'w-app', name: 'app', path: '/Users/x/app' }],
    })
    // objectSchema strips unknown keys, so a leaking server answer cannot
    // carry the path field into a typed client.
    if (!leaked.ok) throw new Error('a path-carrying row still validates (stripped)')
    expect((leaked.value as Record<string, unknown>).workspaces).toBeDefined()
    const rows = (leaked.value as { workspaces: Array<Record<string, unknown>> }).workspaces
    expect(rows[0]).not.toHaveProperty('path')
  })
})

/** Minimal valid request bodies for the six selector routes. */
const SEED: Record<(typeof WS_ROUTES)[number], Record<string, unknown>> = {
  'fs.browse': { dir: 'src' },
  'fs.read': { relPath: 'src/a.ts' },
  'fs.write': { relPath: 'src/a.ts', content: 'x' },
  'fs.writeConfirm': { planId: 'p1' },
  'fs.pack': { relPath: 'src' },
  'git.diff': { dir: 'src' },
}
