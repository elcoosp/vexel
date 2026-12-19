/**
 * M183 example — the information-architecture registry end to end, without
 * the browser: the disclosure groups over the real settings schema ("No
 * orphaned settings."), the power-mode visibility table, the ONE
 * redirect-aware deep-link resolver (including the M10-removed scan
 * interval landing on its group), the power-user keyboard decision table
 * with its editable/IME guards, and the popup's settings entry point
 * composed through the same resolver.
 *
 * Run: node examples/information-architecture.mts
 */

import {
  findUnmappedSections,
  findDuplicateGroupSections,
  IA_GROUPS,
  IA_REDIRECTS,
  IA_SURFACES,
  iaAnchorContext,
  iaGroupForSection,
  iaGroupForSurface,
  iaToMarkdown,
  resolveIaAnchor,
  visibleGroupIds,
} from '../packages/extension/src/ia/registry.ts'
import {
  isEditableTarget,
  resolveOptionsKey,
  IA_KEY_HELP,
} from '../packages/extension/src/ia/keyboard.ts'
import {
  settingsEntryHref,
  SETTINGS_ENTRY_ANCHOR,
} from '../packages/extension/src/ia/entry-points.ts'
import { SECTION_ORDER, SETTINGS_FIELDS } from '../packages/extension/src/settings/schema.ts'

const section = (title: string): void => console.log('\n== ' + title + ' ==')

// ---------------------------------------------------------------------------
// 1. The inventory: every schema section and options tool surface lands in
//    exactly one disclosure group (the "No orphaned settings." acceptance).
// ---------------------------------------------------------------------------
section('1. The IA groups (inventory + disclosure tiers)')

for (const group of IA_GROUPS) {
  const tierPad = group.tier.padEnd(8)
  const sections = group.sections.length > 0 ? group.sections.join(', ') : '(no schema sections)'
  console.log(`${tierPad} ${group.id.padEnd(13)} ${sections}`)
  for (const surface of group.surfaces) {
    console.log(`${' '.repeat(22)}· ${surface}`)
  }
}

const unmapped = findUnmappedSections(SECTION_ORDER)
const duplicated = findDuplicateGroupSections()
console.log(
  `\norphaned settings: ${unmapped.length} unmapped, ${duplicated.length} double-mapped ` +
    `(${SETTINGS_FIELDS.length} fields over ${SECTION_ORDER.length} sections, ` +
    `${IA_SURFACES.length} surfaces)`
)
if (unmapped.length > 0 || duplicated.length > 0) {
  throw new Error('the registry must cover every section exactly once')
}

// ---------------------------------------------------------------------------
// 2. Power mode: the power tier hides until advanced.powerMode is on.
// ---------------------------------------------------------------------------
section('2. Power-mode visibility (the "Power mode available." acceptance)')

console.log('default      :', visibleGroupIds(false).join(', '))
console.log('power mode on:', visibleGroupIds(true).join(', '))

// ---------------------------------------------------------------------------
// 3. The ONE redirect-aware resolver for every anchor kind.
// ---------------------------------------------------------------------------
section('3. Anchor resolution with redirects ("Migration of settings locations with redirects.")')

const ctx = iaAnchorContext(SETTINGS_FIELDS)
const samples = [
  '#setting=general.theme',
  '#group=privacy',
  '#surface=doctor-section',
  // M10 removed repair.scanIntervalMs with the polling it tuned; old
  // deep links land on the owning group instead of a dead row.
  '#setting=repair.scanIntervalMs',
  '#setting=advanced.doesNotExist',
]
for (const hash of samples) {
  const resolution = resolveIaAnchor(hash, ctx)
  if (resolution.status === 'redirected') {
    console.log(
      `${hash.padEnd(34)} → REDIRECT ${JSON.stringify(resolution.anchor)} (${resolution.reason})`
    )
  } else if (resolution.status === 'resolved') {
    console.log(`${hash.padEnd(34)} → ${JSON.stringify(resolution.anchor)}`)
  } else {
    console.log(`${hash.padEnd(34)} → unknown (honest no-op)`)
  }
}
for (const redirect of IA_REDIRECTS) {
  const resolution = resolveIaAnchor('#setting=' + redirect.from, ctx)
  if (resolution.status !== 'redirected') {
    throw new Error('redirect target for ' + redirect.from + ' stopped resolving')
  }
}

// ---------------------------------------------------------------------------
// 4. The power-user keyboard table: guarded, IME-safe, modifier-honest.
// ---------------------------------------------------------------------------
section('4. The keyboard layer (the guarded decision table)')

const body = { editable: false, composing: false }
const inSearch = { editable: true, composing: false }
const composing = { editable: false, composing: true }
const cases = [
  {
    ev: { key: '/', altKey: false, ctrlKey: false, metaKey: false, isComposing: false },
    ctx: body,
  },
  {
    ev: { key: ']', altKey: false, ctrlKey: false, metaKey: false, isComposing: false },
    ctx: body,
  },
  { ev: { key: 'p', altKey: true, ctrlKey: false, metaKey: false, isComposing: false }, ctx: body },
  {
    ev: { key: '/', altKey: false, ctrlKey: false, metaKey: false, isComposing: false },
    ctx: inSearch,
  },
  {
    ev: { key: 'p', altKey: true, ctrlKey: false, metaKey: false, isComposing: true },
    ctx: composing,
  },
  {
    ev: { key: 'x', altKey: false, ctrlKey: false, metaKey: false, isComposing: false },
    ctx: body,
  },
]
for (const entry of cases) {
  const action = resolveOptionsKey(entry.ev, entry.ctx)
  console.log(
    `key ${JSON.stringify(entry.ev.key).padEnd(9)} alt=${String(entry.ev.altKey).padEnd(5)} ` +
      `editable=${String(entry.ctx.editable).padEnd(5)} composing=${String(entry.ctx.composing).padEnd(5)} → ${action ?? '(ignored)'}`
  )
}
console.log(
  'editable guard: input is',
  isEditableTarget({ tagName: 'INPUT' }),
  '/ body is',
  isEditableTarget({ tagName: 'BODY' })
)
console.log('help line:', IA_KEY_HELP.map((entry) => entry.combo + '=' + entry.action).join('  '))

// ---------------------------------------------------------------------------
// 5. The routing helpers the surfaces ride on + the popup entry point.
// ---------------------------------------------------------------------------
section('5. Routing helpers + the popup settings entry point')

console.log('general.theme   → group', iaGroupForSection('general')?.id)
console.log('doctor-section  → group', iaGroupForSurface('doctor-section')?.id)
console.log('audit-section   → group', iaGroupForSurface('audit-section')?.id)
const entryResolution = resolveIaAnchor(SETTINGS_ENTRY_ANCHOR, ctx)
console.log(
  'popup entry     :',
  settingsEntryHref(),
  '→',
  entryResolution.status === 'resolved' ? JSON.stringify(entryResolution.anchor) : 'BROKEN'
)
if (entryResolution.status !== 'resolved') {
  throw new Error('the popup entry anchor must resolve against the registry')
}

// ---------------------------------------------------------------------------
// 6. docs/ia.md is generated from this registry (docs-match-code).
// ---------------------------------------------------------------------------
section('6. docs/ia.md (generated, byte-pinned by the unit suite)')

const markdown = iaToMarkdown()
console.log(
  'generated docs/ia.md:',
  markdown.length,
  'bytes,',
  markdown.split('\n').length,
  'lines'
)
console.log('\nIA example OK')
