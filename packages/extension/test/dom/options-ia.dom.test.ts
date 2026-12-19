/**
 * M183 (milestones/M183.md) — the options-page IA surface (DOM tests).
 *
 * Scope pinned here (quoted verbatim from milestones/M183.md):
 *   - "Implement navigation and consistent entry points." → the nav rail
 *     builds from the IA registry, every schema section and options tool
 *     section lands inside its owning group, and the deep links
 *     (#setting= / #group= / #surface=) all resolve through the ONE
 *     redirect-aware resolver.
 *   - "Power-user mode (dense, keyboard-first)." → power groups render
 *     only under `advanced.powerMode`, the body carries the density state,
 *     and the keyboard layer routes through the guarded decision table.
 *   - "Migration of settings locations with redirects." → the removed
 *     `repair.scanIntervalMs` anchor redirects to its owning group instead
 *     of dying silently.
 */
import { describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'

import {
  applyIaDeepLink,
  handleOptionsKeydown,
  mountIaNavigation,
  type IaMountDeps,
} from '../../src/ia/options-ia.ts'
import { SETTINGS_FIELDS } from '../../src/settings/schema.ts'

const GROUP_LABELS: Record<string, string> = {
  essentials: 'Essentials',
  context: 'Context & repair',
  privacy: 'Privacy & redaction',
  intelligence: 'Intelligence',
  connectivity: 'Connectivity',
  companion: 'Companion',
  transparency: 'Transparency',
  maintenance: 'Maintenance',
}

const SCHEMA_SECTIONS = [
  'general',
  'input',
  'shortcuts',
  'context',
  'repair',
  'virtualization',
  'history',
  'library',
  'ai',
  'embeddings',
  'privacy',
  'secrets',
  'lint',
  'piiRestore',
  'imageIntake',
  'voice',
  'driftPatch',
  'audio',
  'budget',
  'features',
  'automation',
  'bridge',
  'advanced',
]

function fixtureHtml(): string {
  const schemaSections = SCHEMA_SECTIONS.map((section) => {
    // Two real schema paths the deep-link tests target; the rest are
    // generic fixture rows.
    const realPath =
      section === 'general'
        ? 'general.theme'
        : section === 'advanced'
          ? 'advanced.debugLogging'
          : null
    const rowPath = realPath ?? section + '.leaf-' + section
    return (
      `<section data-section="${section}" id="schema-${section}"><h2>${section}</h2>` +
      `<div class="row" data-path="${rowPath}"><label>${section}</label></div></section>`
    )
  }).join('')
  const toolSections = [
    'profiles-section',
    'doctor-section',
    'ai-section',
    'drift-section',
    'metrics-section',
    'site-access-section',
    'policy-section',
    'audit-section',
    'capability-matrix-section',
    'diagnostics-section',
  ]
    .map((id) => `<section id="${id}"><h2>${id}</h2></section>`)
    .join('')
  return (
    '<!doctype html><html><head></head><body>' +
    '<input id="search" type="search" />' +
    '<nav id="ia-nav" aria-label="placeholder"></nav>' +
    '<main id="sections">' +
    schemaSections +
    '</main>' +
    toolSections +
    '<footer><button id="btn-export">Export</button></footer>' +
    '</body></html>'
  )
}

interface Fixture {
  document: ReturnType<typeof parseHTML>['document']
  powerMode: { value: boolean }
  setPowerCalls: boolean[]
  deps: IaMountDeps
}

function fixture(powerModeInitial = false): Fixture {
  const { document } = parseHTML(fixtureHtml())
  const powerMode = { value: powerModeInitial }
  const setPowerCalls: boolean[] = []
  const deps: IaMountDeps = {
    doc: document as unknown as Document,
    fields: SETTINGS_FIELDS,
    getPowerMode: () => powerMode.value,
    setPowerMode: (next: boolean) => {
      powerMode.value = next
      setPowerCalls.push(next)
      return Promise.resolve()
    },
    groupLabels: GROUP_LABELS,
    navLabel: 'Settings sections',
  }
  return { document, powerMode, setPowerCalls, deps }
}

function groupEl(fixtureState: Fixture, id: string): Element | null {
  return fixtureState.document.querySelector(`[data-ia-group="${id}"]`)
}

describe('M183 — mountIaNavigation: navigation and consistent entry points', () => {
  it('builds the nav rail in registry order with localized labels and the aria label', () => {
    const state = fixture()
    mountIaNavigation(state.deps)
    const nav = state.document.querySelector('#ia-nav')
    expect(nav?.getAttribute('aria-label')).toBe('Settings sections')
    const links = [...(nav?.querySelectorAll('a[data-ia-nav]') ?? [])]
    const ids = links.map((link) => link.getAttribute('data-ia-nav'))
    // Power groups stay out of the nav until power mode is on.
    expect(ids).not.toContain('maintenance')
    expect(ids.indexOf('essentials')).toBeGreaterThanOrEqual(0)
    expect(ids.indexOf('privacy')).toBeGreaterThan(ids.indexOf('essentials'))
    const essentials = links.find((link) => link.getAttribute('data-ia-nav') === 'essentials')
    expect(essentials?.textContent).toBe('Essentials')
    expect(essentials?.getAttribute('href')).toBe('#group=essentials')
  })

  it('every schema section and tool section lands inside its owning group', () => {
    const state = fixture()
    mountIaNavigation(state.deps)
    const general = groupEl(state, 'essentials')?.querySelector('[data-section="general"]')
    expect(general, 'general lives in essentials').toBeTruthy()
    const profiles = groupEl(state, 'essentials')?.querySelector('#profiles-section')
    expect(profiles, 'the profiles tool lives in essentials').toBeTruthy()
    const advanced = groupEl(state, 'maintenance')?.querySelector('[data-section="advanced"]')
    expect(advanced, 'the advanced schema section lives in maintenance').toBeTruthy()
    const doctor = groupEl(state, 'maintenance')?.querySelector('#doctor-section')
    expect(doctor, 'the doctor tool lives in maintenance').toBeTruthy()
    const metrics = groupEl(state, 'transparency')?.querySelector('#metrics-section')
    expect(metrics, 'the metrics tool lives in transparency').toBeTruthy()
    // The footer is untouched.
    expect(state.document.querySelector('#btn-export')).toBeTruthy()
  })

  it('advanced groups render collapsed with an aria-expanded disclosure toggle', () => {
    const state = fixture()
    mountIaNavigation(state.deps)
    const intelligence = groupEl(state, 'intelligence')
    expect(intelligence?.classList.contains('collapsed')).toBe(true)
    const toggle = intelligence?.querySelector('button.ia-toggle')
    expect(toggle?.getAttribute('aria-expanded')).toBe('false')
    const essentials = groupEl(state, 'essentials')
    expect(essentials?.classList.contains('collapsed')).toBe(false)
    // Toggling expands.
    ;(toggle as { dispatchEvent: (ev: Event) => boolean } | null)?.dispatchEvent(
      new Event('click', { bubbles: true })
    )
    expect(intelligence?.classList.contains('collapsed')).toBe(false)
    expect(toggle?.getAttribute('aria-expanded')).toBe('true')
  })

  it('power groups stay hidden until power mode flips, and the body carries the density', () => {
    const state = fixture(false)
    mountIaNavigation(state.deps)
    const maintenance = groupEl(state, 'maintenance')
    expect(maintenance?.getAttribute('hidden')).not.toBeNull()
    expect(state.document.body.getAttribute('data-power')).toBe('false')
    expect(state.document.body.getAttribute('data-density')).toBe('regular')

    const powered = fixture(true)
    mountIaNavigation(powered.deps)
    const poweredMaintenance = groupEl(powered, 'maintenance')
    expect(poweredMaintenance?.getAttribute('hidden')).toBeNull()
    expect(powered.document.body.getAttribute('data-power')).toBe('true')
    expect(powered.document.body.getAttribute('data-density')).toBe('dense')
    // The nav now lists the power group too.
    const ids = [...powered.document.querySelectorAll('#ia-nav a[data-ia-nav]')].map((link) =>
      link.getAttribute('data-ia-nav')
    )
    expect(ids).toContain('maintenance')
  })

  it('re-mounting is idempotent: no duplicated groups, no lost tool sections', () => {
    const state = fixture()
    mountIaNavigation(state.deps)
    mountIaNavigation(state.deps)
    expect(state.document.querySelectorAll('[data-ia-group="essentials"]').length).toBe(1)
    expect(state.document.querySelectorAll('#profiles-section').length).toBe(1)
    expect(state.document.querySelectorAll('[data-ia-group]').length).toBe(8)
  })
})

describe('M183 — the power-mode keyboard layer', () => {
  it('Alt+P routes through setPowerMode; guarded targets never fire', () => {
    const state = fixture(false)
    mountIaNavigation(state.deps)
    const action = handleOptionsKeydown(state.deps, {
      key: 'p',
      altKey: true,
      ctrlKey: false,
      metaKey: false,
      isComposing: false,
    })
    expect(action).toBe('toggle-power')
    expect(state.setPowerCalls).toEqual([true])
    expect(state.powerMode.value).toBe(true)

    const guarded = handleOptionsKeydown(state.deps, {
      key: 'p',
      altKey: true,
      ctrlKey: false,
      metaKey: false,
      isComposing: false,
      target: state.document.querySelector('#search'),
    })
    expect(guarded).toBeNull()
    expect(state.setPowerCalls).toEqual([true])
  })

  it('slash answers focus-search and escape clears the search box', () => {
    const state = fixture()
    mountIaNavigation(state.deps)
    const search = state.document.querySelector('#search') as HTMLInputElement
    search.value = 'drift'
    expect(
      handleOptionsKeydown(state.deps, {
        key: '/',
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        isComposing: false,
      })
    ).toBe('focus-search')
    expect(
      handleOptionsKeydown(state.deps, {
        key: 'Escape',
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        isComposing: false,
      })
    ).toBe('escape')
    expect(search.value).toBe('')
  })

  it('brackets answer the group moves (the nav walker owns focus)', () => {
    const state = fixture()
    mountIaNavigation(state.deps)
    expect(
      handleOptionsKeydown(state.deps, {
        key: '[',
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        isComposing: false,
      })
    ).toBe('prev-group')
    expect(
      handleOptionsKeydown(state.deps, {
        key: ']',
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        isComposing: false,
      })
    ).toBe('next-group')
  })
})

describe('M183 — applyIaDeepLink: one redirect-aware resolver for every anchor', () => {
  it('the removed repair.scanIntervalMs anchor redirects to its owning group', () => {
    const state = fixture()
    mountIaNavigation(state.deps)
    applyIaDeepLink(state.deps, '#setting=repair.scanIntervalMs')
    const context = groupEl(state, 'context')
    expect(context?.classList.contains('collapsed')).toBe(false)
    expect(context?.classList.contains('ia-flash')).toBe(true)
    expect(state.document.querySelector('.row.deep-linked')).toBeNull()
  })

  it('a live setting anchor expands its group and flashes the row', () => {
    const state = fixture()
    mountIaNavigation(state.deps)
    applyIaDeepLink(state.deps, '#setting=general.theme')
    const row = state.document.querySelector('.row[data-path="general.theme"]')
    expect(row?.classList.contains('deep-linked')).toBe(true)
    expect(groupEl(state, 'essentials')?.classList.contains('collapsed')).toBe(false)
  })

  it('group and surface anchors expand and flash their targets', () => {
    const state = fixture()
    mountIaNavigation(state.deps)
    applyIaDeepLink(state.deps, '#group=privacy')
    expect(groupEl(state, 'privacy')?.classList.contains('ia-flash')).toBe(true)
    applyIaDeepLink(state.deps, '#surface=audit-section')
    expect(groupEl(state, 'companion')?.classList.contains('ia-flash')).toBe(true)
  })

  it('an unknown anchor is an honest no-op', () => {
    const state = fixture()
    mountIaNavigation(state.deps)
    applyIaDeepLink(state.deps, '#setting=advanced.doesNotExist')
    applyIaDeepLink(state.deps, '#group=not-a-group')
    expect(state.document.querySelectorAll('.ia-flash').length).toBe(0)
    expect(state.document.querySelectorAll('.row.deep-linked').length).toBe(0)
  })
})
