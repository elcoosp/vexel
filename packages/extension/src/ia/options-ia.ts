/**
 * M183 (milestones/M183.md) — the options-page IA surface.
 *
 *   "Implement navigation and consistent entry points." /
 *   "Power-user mode (dense, keyboard-first)." /
 *   "Migration of settings locations with redirects."
 *
 * `mountIaNavigation` is idempotent (the page re-mounts after every
 * re-render — the M4 live subscription renders on every settings change):
 * it rebuilds the nav rail and the group wrappers, moves the freshly
 * rendered schema sections and the static tool sections into their owning
 * group, applies the disclosure tiers (core expanded, advanced collapsed
 * behind a toggle, power hidden without `advanced.powerMode`) and wires
 * the keyboard layer + the redirect-aware deep links.
 *
 * The DOM work lives here so the pure halves (registry, keyboard table)
 * stay unit-testable; the DOM behavior is pinned by
 * test/dom/options-ia.dom.test.ts over a linkedom fixture.
 */
import { IA_GROUPS, iaAnchorContext, resolveIaAnchor, visibleGroupIds } from './registry.ts'
import { isEditableTarget, resolveOptionsKey, type IaKeyEventLike } from './keyboard.ts'

export interface IaMountDeps {
  doc: Document
  /** The schema fields (SETTINGS_FIELDS) the anchor resolver checks against. */
  fields: readonly { path: string }[]
  getPowerMode(): boolean
  setPowerMode(next: boolean): Promise<void>
  /** Localized group titles keyed by group id. */
  groupLabels: Record<string, string>
  /** The nav's aria-label (localized by the caller). */
  navLabel: string
}

const FLASH_MS = 3200

/**
 * Build the nav rail + group wrappers, place every section into its group,
 * apply the tiers and wire the keyboard layer. Safe to call after every
 * render: previously-built wrappers are replaced, not duplicated, and the
 * static tool sections survive the rebuild.
 */
export function mountIaNavigation(deps: IaMountDeps): void {
  const { doc } = deps
  const powerMode = deps.getPowerMode()
  doc.body.setAttribute('data-power', String(powerMode))
  doc.body.setAttribute('data-density', powerMode ? 'dense' : 'regular')

  // The static tool sections, wherever they currently live (fresh markup
  // or a previous mount's wrapper) — they move into their group below.
  const tools = new Map<string, HTMLElement>()
  for (const surfaceId of IA_GROUPS.flatMap((group) => group.surfaces)) {
    const el = doc.getElementById(surfaceId)
    if (el) tools.set(surfaceId, el as HTMLElement)
  }

  // The freshly rendered schema sections (render() writes them into
  // #sections; they move into their group below).
  const schemaSections = new Map<string, Element>()
  const staging = doc.querySelector('#sections')
  if (staging) {
    for (const el of staging.querySelectorAll('[data-section]')) {
      const id = el.getAttribute('data-section')
      if (id) schemaSections.set(id, el)
    }
  }

  // Rebuild the nav rail.
  const nav = ensureNav(deps)
  nav.setAttribute('aria-label', deps.navLabel)
  nav.replaceChildren()
  const visible = new Set(visibleGroupIds(powerMode))
  for (const group of IA_GROUPS) {
    if (!visible.has(group.id)) continue
    const link = doc.createElement('a')
    link.className = 'ia-nav-link'
    link.setAttribute('data-ia-nav', group.id)
    link.setAttribute('href', '#group=' + group.id)
    link.textContent = deps.groupLabels[group.id] ?? group.id
    link.addEventListener('click', (ev) => {
      ev.preventDefault()
      applyIaDeepLink(deps, '#group=' + group.id)
    })
    nav.append(link)
  }

  // Rebuild the group wrappers and move the sections in.
  const root = ensureIaRoot(deps)
  const oldWrappers = [...root.querySelectorAll('[data-ia-group]')]
  const wrappers: HTMLElement[] = []
  for (const group of IA_GROUPS) {
    const wrapper = doc.createElement('div')
    wrapper.className = 'ia-group'
    wrapper.setAttribute('data-ia-group', group.id)
    wrapper.setAttribute('data-tier', group.tier)
    if (group.tier === 'power' && !powerMode) wrapper.setAttribute('hidden', '')

    const header = doc.createElement('div')
    header.className = 'ia-header'
    const heading = doc.createElement('h2')
    heading.className = 'ia-group-title'
    heading.textContent = deps.groupLabels[group.id] ?? group.id
    header.append(heading)

    if (group.tier === 'advanced') {
      wrapper.classList.add('collapsed')
      const toggle = doc.createElement('button')
      toggle.type = 'button'
      toggle.className = 'ia-toggle'
      toggle.setAttribute('aria-expanded', 'false')
      toggle.setAttribute(
        'aria-label',
        (deps.groupLabels[group.id] ?? group.id) + ' — ' + (group.tier as string)
      )
      toggle.textContent = '▸'
      toggle.addEventListener('click', () => {
        const collapsed = wrapper.classList.toggle('collapsed')
        toggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true')
        toggle.textContent = collapsed ? '▸' : '▾'
      })
      header.append(toggle)
    }
    wrapper.append(header)

    for (const sectionId of group.sections) {
      const section = schemaSections.get(sectionId)
      if (section) wrapper.append(section)
    }
    for (const surfaceId of group.surfaces) {
      const tool = tools.get(surfaceId)
      if (tool) wrapper.append(tool)
    }
    wrappers.push(wrapper)
  }
  root.replaceChildren(...wrappers)
  // Old wrappers are dead nodes now (their children moved); drop them.
  for (const old of oldWrappers) old.remove()

  // The keyboard layer: one document listener over the guarded table.
  const wired = doc as unknown as { __iaKeyboardWired?: boolean }
  if (!wired.__iaKeyboardWired) {
    wired.__iaKeyboardWired = true
    doc.addEventListener('keydown', (ev) => {
      handleOptionsKeydown(deps, ev as unknown as IaKeyEventLike)
    })
  }
}

function ensureNav(deps: IaMountDeps): HTMLElement {
  const existing = deps.doc.querySelector('#ia-nav')
  if (existing) return existing as HTMLElement
  const nav = deps.doc.createElement('nav')
  nav.id = 'ia-nav'
  nav.setAttribute('aria-label', deps.navLabel)
  const root = ensureIaRoot(deps)
  root.parentElement?.insertBefore(nav, root)
  return nav
}

function ensureIaRoot(deps: IaMountDeps): HTMLElement {
  const existing = deps.doc.querySelector('#ia-root')
  if (existing) return existing as HTMLElement
  const main = deps.doc.createElement('main')
  main.id = 'ia-root'
  const staging = deps.doc.querySelector('#sections')
  staging?.parentElement?.insertBefore(main, staging)
  return main
}

/**
 * The keyboard handler: derive the guard context from the event, run the
 * decision table, apply the action. Returns the action (tests + docs).
 */
export function handleOptionsKeydown(
  deps: IaMountDeps,
  ev: IaKeyEventLike
): 'focus-search' | 'prev-group' | 'next-group' | 'toggle-power' | 'escape' | null {
  const action = resolveOptionsKey(ev, {
    editable: isEditableTarget(ev.target),
    composing: ev.isComposing === true,
  })
  if (!action) return null
  const search = deps.doc.querySelector('#search')
  if (action === 'focus-search') {
    ;(search as HTMLElement | null)?.focus()
    return action
  }
  if (action === 'escape') {
    const input = search as HTMLInputElement | null
    if (input && typeof input.value === 'string' && input.value.length > 0) {
      input.value = ''
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }
    ;(search as HTMLElement | null)?.blur()
    return action
  }
  if (action === 'prev-group' || action === 'next-group') {
    moveNavFocus(deps, action)
    return action
  }
  void deps.setPowerMode(!deps.getPowerMode())
  return action
}

/** Cycle focus across the visible nav links (the keyboard-first group move). */
function moveNavFocus(deps: IaMountDeps, direction: 'prev-group' | 'next-group'): void {
  const links = [...deps.doc.querySelectorAll<HTMLElement>('#ia-nav a[data-ia-nav]')]
  if (links.length === 0) return
  const current = links.findIndex((link) => link === deps.doc.activeElement)
  const delta = direction === 'next-group' ? 1 : -1
  const next = ((current < 0 ? 0 : current + delta) + links.length) % links.length
  links[next]?.focus()
}

/** Scroll helper for hosts without scrollIntoView (bare test DOMs). */
function scrollTo(el: Element, block: 'center' | 'start'): void {
  if (typeof (el as { scrollIntoView?: unknown }).scrollIntoView === 'function') {
    el.scrollIntoView({ block })
  }
}

/**
 * The deep-link application: ONE redirect-aware resolver for `#setting=`,
 * `#group=` and `#surface=` anchors. Unknown anchors are an honest no-op.
 */
export function applyIaDeepLink(deps: IaMountDeps, hash: string): void {
  const ctx = iaAnchorContext(deps.fields)
  const resolution = resolveIaAnchor(hash, ctx)
  if (resolution.status === 'unknown') return
  const anchor = resolution.anchor
  if (!anchor) return
  if (anchor.kind === 'setting') {
    const row = deps.doc.querySelector('.row[data-path="' + anchor.path + '"]')
    if (row) {
      expandGroupOf(row)
      flash(deps, row as HTMLElement, 'deep-linked')
      scrollTo(row, 'center')
    }
    return
  }
  if (anchor.kind === 'group') {
    const wrapper = deps.doc.querySelector('[data-ia-group="' + anchor.id + '"]')
    if (wrapper) {
      expand(wrapper)
      flash(deps, wrapper as HTMLElement, 'ia-flash')
      scrollTo(wrapper, 'start')
    }
    return
  }
  const tool = deps.doc.getElementById(anchor.id)
  if (tool) {
    const group = expandGroupOf(tool)
    if (group) flash(deps, group, 'ia-flash')
    scrollTo(tool, 'start')
  }
}

/** Expand the group owning `descendant`; answers that group (if any). */
function expandGroupOf(descendant: Element): HTMLElement | null {
  let node: Element | null = descendant
  while (node) {
    if (node.hasAttribute('data-ia-group')) {
      expand(node)
      return node as HTMLElement
    }
    node = node.parentElement
  }
  return null
}

function expand(wrapper: Element): void {
  wrapper.classList.remove('collapsed')
  const toggle = wrapper.querySelector('button.ia-toggle')
  if (toggle) {
    toggle.setAttribute('aria-expanded', 'true')
    toggle.textContent = '▾'
  }
}

function flash(deps: IaMountDeps, el: HTMLElement, cls: string): void {
  el.classList.add(cls)
  deps.doc.defaultView?.setTimeout(() => {
    el.classList.remove(cls)
  }, FLASH_MS)
}
