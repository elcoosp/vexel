/**
 * M183 (milestones/M183.md) — Information architecture: unify surfaces,
 * progressive disclosure.
 *
 *   "Rationalize popup, options, in-page dock and panels into a coherent IA
 *   with progressive disclosure and a power-user mode."
 *
 * The registry is the ONE inventory the whole milestone renders from:
 *
 * - `IA_GROUPS` — the disclosure groups of the options page. Every schema
 *   section (the M4 `SECTION_ORDER`) and every options tool section lands
 *   in exactly one group ("No orphaned settings." — pinned both directions
 *   by test/unit/ia-registry.test.ts). The tier decides the progressive
 *   disclosure: `core` renders expanded, `advanced` renders collapsed
 *   behind a disclosure toggle, `power` renders only under the
 *   `advanced.powerMode` setting ("Power mode available.").
 * - `IA_SURFACES` — the options-page tool sections (profiles, doctor, AI
 *   managers, drift, metrics, site access, policy, audit, capability
 *   matrix, diagnostics), each owned by exactly one group.
 * - `resolveIaAnchor` — the ONE redirect-aware deep-link resolver for
 *   `#setting=`, `#group=` and `#surface=` anchors ("Migration of settings
 *   locations with redirects"): anchors whose setting has moved or left
 *   the schema resolve to their current home instead of dying silently.
 *   The `repair.scanIntervalMs` redirect covers the interval M10 removed
 *   with the polling it tuned (schema.ts documents the removal).
 * - `iaToMarkdown` — the generated docs/ia.md (docs-match-code, the M4
 *   settings.md discipline; regenerate with `node scripts/generate-ia-docs.ts`).
 *
 * PURE module: no DOM, no chrome.*, no lingui — the options page and the
 * popup localize the labels; this module owns the structure.
 */
import type { SettingsSection } from '../settings/schema.ts'
// M184: the side-panel workspace section of docs/ia.md is generated from
// the workspace registry (no cycle — the workspace keyboard table imports
// isEditableTarget from THIS package's ia/keyboard.ts, not the registry).
import { SIDE_PANEL_VIEWS } from '../side-panel/registry.ts'
import { WORKSPACE_KEY_HELP } from '../side-panel/keyboard.ts'

/** The progressive-disclosure tier of one group. */
export type IaTier = 'core' | 'advanced' | 'power'

export interface IaGroup {
  /** Stable id used by `#group=` anchors and the nav rail. */
  id: string
  tier: IaTier
  /** Schema sections in their SECTION_ORDER order. */
  sections: readonly SettingsSection[]
  /** Options tool sections (the static options.html ids) owned here. */
  surfaces: readonly string[]
}

export interface IaSurface {
  /** The options.html section id (`#surface=` anchor target). */
  id: string
  kind: 'options-tool'
}

/**
 * The disclosure groups. Tier rationale (docs/ia.md carries the proposal):
 * everyday controls stay core; plumbing, managers and companion surfaces
 * collapse under `advanced`; the maintenance corner (debug logging, doctor,
 * diagnostics) is power-only.
 */
export const IA_GROUPS: readonly IaGroup[] = [
  {
    id: 'essentials',
    tier: 'core',
    sections: ['general', 'input', 'shortcuts'],
    surfaces: ['profiles-section'],
  },
  {
    id: 'context',
    tier: 'core',
    sections: ['context', 'repair', 'virtualization', 'history', 'library', 'budget'],
    surfaces: [],
  },
  {
    id: 'privacy',
    tier: 'core',
    sections: ['privacy', 'secrets', 'lint', 'piiRestore', 'imageIntake'],
    surfaces: [],
  },
  {
    id: 'intelligence',
    tier: 'advanced',
    sections: ['ai', 'embeddings', 'voice', 'audio'],
    surfaces: ['ai-section'],
  },
  {
    id: 'connectivity',
    tier: 'advanced',
    sections: ['driftPatch', 'features', 'automation', 'bridge'],
    surfaces: ['drift-section', 'site-access-section', 'capability-matrix-section'],
  },
  {
    id: 'companion',
    tier: 'advanced',
    sections: [],
    surfaces: ['policy-section', 'audit-section'],
  },
  {
    id: 'transparency',
    tier: 'advanced',
    sections: [],
    surfaces: ['metrics-section'],
  },
  {
    id: 'maintenance',
    tier: 'power',
    sections: ['advanced'],
    surfaces: ['doctor-section', 'diagnostics-section'],
  },
]

export const IA_SURFACES: readonly IaSurface[] = [
  { id: 'profiles-section', kind: 'options-tool' },
  { id: 'doctor-section', kind: 'options-tool' },
  { id: 'ai-section', kind: 'options-tool' },
  { id: 'drift-section', kind: 'options-tool' },
  { id: 'metrics-section', kind: 'options-tool' },
  { id: 'site-access-section', kind: 'options-tool' },
  { id: 'policy-section', kind: 'options-tool' },
  { id: 'audit-section', kind: 'options-tool' },
  { id: 'capability-matrix-section', kind: 'options-tool' },
  { id: 'diagnostics-section', kind: 'options-tool' },
]

/** A deep-link target the options page can scroll to. */
export type IaAnchor =
  | { kind: 'setting'; path: string }
  | { kind: 'group'; id: string }
  | { kind: 'surface'; id: string }

export interface IaRedirect {
  /** The legacy `#setting=` path that no longer exists in the schema. */
  from: string
  /** Where the anchor lives now. */
  to: IaAnchor
  /** Why it moved (rendered by the docs and the redirect notice). */
  reason: string
}

/**
 * The settings-location migrations. M10 removed `repair.scanIntervalMs`
 * together with the polling interval it tuned (the observer hub replaced
 * repair polling); deep links pinned in bookmarks or docs before that
 * removal land on the repair group instead of a dead row.
 */
export const IA_REDIRECTS: readonly IaRedirect[] = [
  {
    from: 'repair.scanIntervalMs',
    to: { kind: 'group', id: 'context' },
    reason: 'removed-in-m10-observer-hub',
  },
]

export interface IaAnchorContext {
  hasSetting(path: string): boolean
  hasGroup(id: string): boolean
  hasSurface(id: string): boolean
}

/** The resolution of one `#…` anchor against the registry. */
export type IaResolution =
  | { status: 'resolved'; anchor: IaAnchor }
  | { status: 'redirected'; from: string; anchor: IaAnchor; reason: string }
  | { status: 'unknown'; anchor: null }

/**
 * Build the resolver context from the real schema fields (the options page
 * passes `SETTINGS_FIELDS`); the hasGroup/hasSurface halves come from this
 * module's own tables.
 */
export function iaAnchorContext(fields: readonly { path: string }[]): IaAnchorContext {
  const paths = new Set(fields.map((field) => field.path))
  const groups = new Set(IA_GROUPS.map((group) => group.id))
  const surfaces = new Set(IA_SURFACES.map((surface) => surface.id))
  return {
    hasSetting: (path) => paths.has(path),
    hasGroup: (id) => groups.has(id),
    hasSurface: (id) => surfaces.has(id),
  }
}

/**
 * The ONE redirect-aware anchor resolver. `hash` is a location-hash string
 * (`#setting=<path>`, `#group=<id>`, `#surface=<id>`); anything else —
 * including anchors whose target does not exist — answers `unknown` so the
 * caller can ignore it honestly.
 */
export function resolveIaAnchor(hash: string, ctx: IaAnchorContext): IaResolution {
  if (typeof hash !== 'string' || !hash.startsWith('#')) return { status: 'unknown', anchor: null }
  const eq = hash.indexOf('=')
  if (eq < 0) return { status: 'unknown', anchor: null }
  const kind = hash.slice(1, eq)
  let value = hash.slice(eq + 1)
  try {
    value = decodeURIComponent(value)
  } catch {
    // A malformed escape keeps the raw value; the existence checks below
    // still decide honestly.
  }
  if (value.length === 0) return { status: 'unknown', anchor: null }
  if (kind === 'setting') {
    if (ctx.hasSetting(value))
      return { status: 'resolved', anchor: { kind: 'setting', path: value } }
    const redirect = IA_REDIRECTS.find((entry) => entry.from === value)
    if (redirect && anchorExists(redirect.to, ctx)) {
      return { status: 'redirected', from: value, anchor: redirect.to, reason: redirect.reason }
    }
    return { status: 'unknown', anchor: null }
  }
  if (kind === 'group') {
    return ctx.hasGroup(value)
      ? { status: 'resolved', anchor: { kind: 'group', id: value } }
      : { status: 'unknown', anchor: null }
  }
  if (kind === 'surface') {
    return ctx.hasSurface(value)
      ? { status: 'resolved', anchor: { kind: 'surface', id: value } }
      : { status: 'unknown', anchor: null }
  }
  return { status: 'unknown', anchor: null }
}

function anchorExists(anchor: IaAnchor, ctx: IaAnchorContext): boolean {
  if (anchor.kind === 'setting') return ctx.hasSetting(anchor.path)
  if (anchor.kind === 'group') return ctx.hasGroup(anchor.id)
  return ctx.hasSurface(anchor.id)
}

export function iaGroupIds(): string[] {
  return IA_GROUPS.map((group) => group.id)
}

export function iaGroupForSection(section: SettingsSection): IaGroup | null {
  return IA_GROUPS.find((group) => group.sections.includes(section)) ?? null
}

/** The group that owns one options tool section. */
export function iaGroupForSurface(id: string): IaGroup | null {
  return IA_GROUPS.find((group) => group.surfaces.includes(id)) ?? null
}

/** Group ids visible under a power-mode state (power tier needs it on). */
export function visibleGroupIds(powerMode: boolean): string[] {
  return IA_GROUPS.filter((group) => powerMode || group.tier !== 'power').map((group) => group.id)
}

// ---------------------------------------------------------------------------
// The orphan checks ("No orphaned settings.") — pure, so the acceptance is
// a unit test over the real schema and the real options.html.
// ---------------------------------------------------------------------------

/** Schema sections no group claims. */
export function findUnmappedSections(sections: readonly SettingsSection[]): string[] {
  return sections.filter((section) => iaGroupForSection(section) === null)
}

/** Schema sections claimed by more than one group. */
export function findDuplicateGroupSections(): string[] {
  const seen = new Map<string, number>()
  for (const group of IA_GROUPS) {
    for (const section of group.sections) {
      seen.set(section, (seen.get(section) ?? 0) + 1)
    }
  }
  return [...seen.entries()].filter(([, count]) => count > 1).map(([section]) => section)
}

/** Group sections that the schema does not define. */
export function findDeadGroupSections(knownSections: readonly SettingsSection[]): string[] {
  const known = new Set(knownSections)
  return IA_GROUPS.flatMap((group) => group.sections).filter((section) => !known.has(section))
}

/** Registered surfaces absent from the caller's known id set (the HTML). */
export function findDeadSurfaces(knownSurfaceIds: readonly string[]): string[] {
  const known = new Set(knownSurfaceIds)
  return IA_SURFACES.map((surface) => surface.id).filter((id) => !known.has(id))
}

// ---------------------------------------------------------------------------
// docs/ia.md — generated from the registry (docs-match-code).
// ---------------------------------------------------------------------------

/** The markdown table the committed docs/ia.md must equal byte for byte. */
export function iaToMarkdown(): string {
  const lines: string[] = []
  lines.push('# Information architecture')
  lines.push('')
  lines.push(
    'Generated from `packages/extension/src/ia/registry.ts` (M183). Regenerate with `node scripts/generate-ia-docs.ts` — the docs-match test in `packages/extension/test/unit/ia-registry.test.ts` fails on drift.'
  )
  lines.push('')
  lines.push(
    'The options page renders from the IA registry: every schema section and every options tool section lives in exactly one disclosure group ("No orphaned settings."), `core` groups render expanded, `advanced` groups collapse behind a disclosure toggle, and `power` groups appear only with the `advanced.powerMode` setting ("Power mode available.").'
  )
  lines.push('')
  lines.push('## Groups')
  lines.push('')
  lines.push('| Group | Tier | Settings sections | Surfaces |')
  lines.push('|---|---|---|---|')
  for (const group of IA_GROUPS) {
    const sections = group.sections.length > 0 ? group.sections.join(', ') : '—'
    const surfaces =
      group.surfaces.length > 0 ? group.surfaces.map((id) => '`' + id + '`').join(', ') : '—'
    lines.push('| `' + group.id + '` | ' + group.tier + ' | ' + sections + ' | ' + surfaces + ' |')
  }
  lines.push('')
  lines.push('## Surfaces')
  lines.push('')
  lines.push('| Surface | Kind |')
  lines.push('|---|---|')
  for (const surface of IA_SURFACES) {
    lines.push('| `' + surface.id + '` | ' + surface.kind + ' |')
  }
  lines.push('')
  lines.push('## Deep links and redirects')
  lines.push('')
  lines.push(
    'Anchors resolve through `resolveIaAnchor`: `#setting=<path>` for one settings row, `#group=<id>` for a group, `#surface=<id>` for a tool section. Moved or removed settings redirect to their current home ("Migration of settings locations with redirects."):'
  )
  lines.push('')
  lines.push('| Legacy anchor | Resolves to | Reason |')
  lines.push('|---|---|---|')
  for (const redirect of IA_REDIRECTS) {
    const to =
      redirect.to.kind === 'group'
        ? '`#group=' + redirect.to.id + '`'
        : redirect.to.kind === 'surface'
          ? '`#surface=' + redirect.to.id + '`'
          : '`#setting=' + redirect.to.path + '`'
    lines.push('| `#setting=' + redirect.from + '` | ' + to + ' | ' + redirect.reason + ' |')
  }
  lines.push('')
  lines.push('## Power-user mode')
  lines.push('')
  lines.push(
    '`advanced.powerMode` (default off) reveals the `power` groups, switches the page to its dense layout (`data-density="dense"`) and activates the keyboard layer: `/` focuses search, `[` and `]` move between groups, `Alt+P` toggles power mode, `Escape` clears the search. Editable and IME-composing targets are guarded (the M37 BUG-07 discipline).'
  )
  lines.push('')
  lines.push('## Side panel workspace (M184)')
  lines.push('')
  lines.push(
    'The side panel (`side-panel.html` — the MV3 `side_panel` default path AND the fallback tab) renders from `packages/extension/src/side-panel/registry.ts`. Cross-tab state sync rides ONE versioned `chrome.storage.session` envelope; without a session area the controller degrades to echo-only ("Graceful fallback where unsupported."). The keyboard layer: `[` and `]` (or the arrow keys) move between views, `1`–`6` jump to a view, `Escape` is a no-op announcement — editable and IME-composing targets are guarded (the BUG-07 discipline).'
  )
  lines.push('')
  lines.push('| View | Data source |')
  lines.push('|---|---|')
  for (const view of SIDE_PANEL_VIEWS) {
    const source =
      view.binding.kind === 'storage'
        ? 'storage `' + view.binding.key + '`'
        : 'wire `' +
          view.binding.method +
          '`' +
          (view.binding.target !== undefined ? ' → `' + view.binding.target + '`' : '')
    lines.push('| `' + view.id + '` | ' + source + ' |')
  }
  lines.push('')
  const help = WORKSPACE_KEY_HELP.map((row) => '`' + row.combo + '`').join(', ')
  lines.push(
    'Keyboard combos published by `resolveWorkspaceKey` (the surface renders this table): ' +
      help +
      '.'
  )
  lines.push('')
  return lines.join('\n')
}
