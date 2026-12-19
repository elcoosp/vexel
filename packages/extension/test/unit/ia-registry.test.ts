/**
 * M183 (milestones/M183.md) — Information architecture: unify surfaces,
 * progressive disclosure, power-user mode.
 *
 * Acceptance criteria pinned here (quoted verbatim):
 *   - "No orphaned settings." ← every schema section maps into exactly one
 *     IA group, no group names a section the schema does not have, and every
 *     options-page tool section is registered (both directions are the
 *     orphan check — a surface that exists only in the HTML or only in the
 *     registry is an orphan).
 *   - "Power mode available." ← the registry exposes the disclosure tiers;
 *     the `advanced.powerMode` setting exists in the M4 schema (default off)
 *     and the maintenance group answers visible only under power mode.
 *
 * The registry is a PURE module (no DOM, no chrome.*): the options page
 * renders its navigation and disclosure state from it, the popup entry
 * point routes through its resolver, and docs/ia.md is generated from it
 * (docs-match-code, the M4 settings.md discipline).
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'

import {
  findDeadGroupSections,
  findDeadSurfaces,
  findDuplicateGroupSections,
  findUnmappedSections,
  IA_GROUPS,
  IA_REDIRECTS,
  IA_SURFACES,
  iaAnchorContext,
  iaGroupIds,
  iaGroupForSection,
  iaToMarkdown,
  resolveIaAnchor,
  visibleGroupIds,
} from '../../src/ia/registry.ts'
import { DEFAULT_SETTINGS, SECTION_ORDER, SETTINGS_FIELDS } from '../../src/settings/schema.ts'

const OPTIONS_HTML = path.resolve(import.meta.dirname, '../../public/options.html')

/** The tool section ids the static options page ships with. */
function optionsToolSectionIds(): string[] {
  const html = readFileSync(OPTIONS_HTML, 'utf8')
  return [...html.matchAll(/<section\s+[^>]*id="([a-z-]+-section)"/g)].map((m) => m[1] ?? '')
}

describe('M183 — IA registry: no orphaned settings (acceptance)', () => {
  it('every schema section maps into exactly one IA group', () => {
    expect(findUnmappedSections(SECTION_ORDER)).toEqual([])
    expect(findDuplicateGroupSections()).toEqual([])
  })

  it('no group names a section the schema does not define', () => {
    expect(findDeadGroupSections(SECTION_ORDER)).toEqual([])
  })

  it('every options.html tool section is registered, and every registered surface exists in the HTML', () => {
    const htmlIds = optionsToolSectionIds()
    expect(htmlIds.length).toBeGreaterThanOrEqual(10)
    // Both directions: a surface in the HTML without a registry row is an
    // orphaned surface; a registry row without the HTML section is dead.
    expect(findDeadSurfaces(htmlIds)).toEqual([])
    const registered = new Set(IA_SURFACES.map((surface) => surface.id))
    for (const id of htmlIds) {
      expect(
        registered.has(id),
        `options.html section #${id} must be registered in the IA registry`
      ).toBe(true)
    }
  })

  it('the groups keep the schema render order inside every group', () => {
    for (const group of IA_GROUPS) {
      const positions = group.sections.map((section) => SECTION_ORDER.indexOf(section))
      const sorted = [...positions].sort((a, b) => a - b)
      expect(positions, `group ${group.id} must keep the SECTION_ORDER order`).toEqual(sorted)
    }
  })
})

describe('M183 — IA registry: disclosure tiers and power mode (acceptance)', () => {
  it('tiers are core/advanced/power and every group carries one', () => {
    for (const group of IA_GROUPS) {
      expect(['core', 'advanced', 'power']).toContain(group.tier)
    }
    expect(IA_GROUPS.length).toBeGreaterThanOrEqual(6)
  })

  it('the power tier exists and the maintenance surfaces live there', () => {
    const power = IA_GROUPS.filter((group) => group.tier === 'power')
    expect(power.length).toBeGreaterThanOrEqual(1)
    const maintenance = IA_GROUPS.find((group) => group.id === 'maintenance')
    expect(maintenance?.tier).toBe('power')
    expect(maintenance?.sections).toContain('advanced')
    expect(maintenance?.surfaces).toContain('doctor-section')
    expect(maintenance?.surfaces).toContain('diagnostics-section')
  })

  it('visibleGroupIds hides power groups until power mode is on', () => {
    const without = visibleGroupIds(false)
    const withPower = visibleGroupIds(true)
    expect(without).not.toContain('maintenance')
    expect(withPower).toContain('maintenance')
    // Core groups never disappear.
    for (const id of iaGroupIds()) {
      const group = IA_GROUPS.find((candidate) => candidate.id === id)
      if (group?.tier === 'core') {
        expect(without).toContain(id)
        expect(withPower).toContain(id)
      }
    }
  })

  it('advanced.powerMode exists in the M4 schema (default off, stable, documented)', () => {
    const field = SETTINGS_FIELDS.find((candidate) => candidate.path === 'advanced.powerMode')
    expect(field, 'advanced.powerMode must be a schema field').toBeDefined()
    expect(field?.kind).toBe('boolean')
    expect(field?.stability).toBe('stable')
    expect((DEFAULT_SETTINGS.advanced as Record<string, unknown>).powerMode).toBe(false)
    expect(field?.description.length).toBeGreaterThan(0)
  })
})

describe('M183 — IA anchor resolution and redirects', () => {
  const ctx = iaAnchorContext(SETTINGS_FIELDS)

  it('resolves setting, group and surface anchors', () => {
    expect(resolveIaAnchor('#setting=general.theme', ctx)).toEqual({
      status: 'resolved',
      anchor: { kind: 'setting', path: 'general.theme' },
    })
    expect(resolveIaAnchor('#group=essentials', ctx)).toEqual({
      status: 'resolved',
      anchor: { kind: 'group', id: 'essentials' },
    })
    expect(resolveIaAnchor('#surface=doctor-section', ctx)).toEqual({
      status: 'resolved',
      anchor: { kind: 'surface', id: 'doctor-section' },
    })
  })

  it('redirects the M10-removed repair.scanIntervalMs to its owning group (migration with redirect)', () => {
    const resolution = resolveIaAnchor('#setting=repair.scanIntervalMs', ctx)
    expect(resolution.status).toBe('redirected')
    if (resolution.status === 'redirected') {
      expect(resolution.anchor).toEqual({ kind: 'group', id: 'context' })
      expect(resolution.reason.length).toBeGreaterThan(0)
    }
  })

  it('answers unknown honestly for garbage and dead targets', () => {
    expect(resolveIaAnchor('', ctx).status).toBe('unknown')
    expect(resolveIaAnchor('#setting=advanced.doesNotExist', ctx).status).toBe('unknown')
    expect(resolveIaAnchor('#group=not-a-group', ctx).status).toBe('unknown')
    expect(resolveIaAnchor('#surface=ghost-section', ctx).status).toBe('unknown')
    expect(resolveIaAnchor('#weird=1', ctx).status).toBe('unknown')
  })

  it('URL-decodes the path and keeps percent-encoded dots readable', () => {
    expect(resolveIaAnchor('#setting=' + encodeURIComponent('general.theme'), ctx)).toEqual({
      status: 'resolved',
      anchor: { kind: 'setting', path: 'general.theme' },
    })
  })

  it('every redirect target resolves against the real registry', () => {
    for (const redirect of IA_REDIRECTS) {
      const resolution = resolveIaAnchor('#setting=' + redirect.from, ctx)
      expect(resolution.status, redirect.from).toBe('redirected')
    }
  })

  it('iaGroupForSection answers the owning group for every schema section', () => {
    for (const section of SECTION_ORDER) {
      expect(iaGroupForSection(section)?.id.length).toBeGreaterThan(0)
    }
    expect(iaGroupForSection('notASection')).toBeNull()
  })
})

describe('M183 — docs/ia.md is generated from the registry (docs-match-code)', () => {
  it('the committed doc equals the generated table', () => {
    const docPath = path.resolve(import.meta.dirname, '../../../../docs/ia.md')
    expect(readFileSync(docPath, 'utf8')).toBe(iaToMarkdown())
  })

  it('the doc lists every group, surface and redirect', () => {
    const md = iaToMarkdown()
    for (const id of iaGroupIds()) expect(md).toContain(id)
    for (const surface of IA_SURFACES) expect(md).toContain(surface.id)
    for (const redirect of IA_REDIRECTS) expect(md).toContain(redirect.from)
    expect(md).toContain('advanced.powerMode')
  })
})
