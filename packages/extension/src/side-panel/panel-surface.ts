/**
 * M184 (milestones/M184.md) — the side-panel workspace surface.
 *
 *   "Side panel UI using the component library."
 *   "Views: files/context, packs, library, tasks, checkpoints, audit."
 *
 * The mount builds ONE isolated host (`data-vexel-ui`, open ShadowRoot —
 * the AGENTS.md isolation rule) styled with the @vexel/ui design tokens
 * (the `--vx-*` custom properties the M29 token engine emits) and a
 * tablist that follows the M183 registry order. Every view renders a REAL
 * section through its injected data source:
 *   - files → the recent-files store rows (plain name/path metadata);
 *   - packs → the imported M45 context packs (name + selection count);
 *   - library → the M108 envelope state ONLY (count + sealed marker —
 *     plaintext threads never leave the owning panel, the M20 rule);
 *   - tasks → the workspace TODO.md through the real `fs.read` wire
 *     answer, parsed by @vexel/core's `parseTaskFile`;
 *   - checkpoints → the M81 timeline panel over the injected port;
 *   - audit → the M75 audit surface over the injected port.
 * A wire view without a companion answers honestly (`data-unavailable`)
 * — no fake rows, no loading lies.
 *
 * The keyboard layer rides `resolveWorkspaceKey` (the guarded M183
 * discipline) and every selection is published through the M184 sync
 * controller so side panel instances, fallback tabs and the popup agree.
 */
import { t } from '@lingui/core/macro'
import '../i18n'
import { parseTaskFile, type ChecklistItem } from '@vexel/core'
import { mountAuditSurface, type AuditPort } from '../audit/audit-surface.ts'
import {
  mountCheckpointTimelinePanel,
  type CheckpointTimelineOptions,
} from '../features/checkpoint-timeline-surface.ts'
import {
  SIDE_PANEL_VIEWS,
  WORKSPACE_DEFAULT_VIEW,
  isWorkspaceViewId,
  workspaceViewIds,
  type WorkspaceViewId,
} from './registry.ts'
import {
  jumpToView,
  resolveWorkspaceKey,
  type WorkspaceKeyAction,
  type WorkspaceKeyEventLike,
} from './keyboard.ts'
import type { WorkspaceSyncController, WorkspaceSyncState } from './sync.ts'

/** One recent-files row (the M-recents store entry). */
export interface WorkspaceFileRow {
  name: string
  relPath: string
  isDir: boolean
}

/** One imported context pack row (the M45 pack + its selection count). */
export interface WorkspacePackRow {
  pack: {
    id: string
    name: string
    selections: string[]
  }
  sourceCount: number
}

/** The M108 library envelope state (metadata only — never plaintext). */
export interface WorkspaceLibrarySummary {
  /** empty = no envelope; sealed = envelope at rest; ready = decrypted count. */
  state: 'empty' | 'sealed' | 'ready'
  threads: number
  updatedAt: number
}

/** One workspace task row (the M85 parsed tasks file). */
export interface WorkspaceTaskRow {
  text: string
  checked: boolean
}

export interface WorkspacePanelDeps {
  /** The M184 sync controller (the cross-tab state owner). */
  sync: WorkspaceSyncController
  loadFiles(): Promise<WorkspaceFileRow[]>
  loadPacks(): Promise<WorkspacePackRow[]>
  loadLibrary(): Promise<WorkspaceLibrarySummary>
  loadTasks(): Promise<WorkspaceTaskRow[]>
  /** The M81 checkpoint port (null = no companion — honest empty state). */
  checkpointPort: CheckpointTimelineOptions | null
  /** The M75 audit port (null = no companion — honest empty state). */
  auditPort: AuditPort | null
  /** Optional a11y announcer (defaults to the live status line). */
  announce?: (message: string) => void
}

const SURFACE_CSS = `
  :host { display: block; font-family: inherit; color: var(--vx-on-surface, #1f1f1f);
    background: var(--vx-surface, #ffffff); }
  .tabbar { display: flex; flex-wrap: wrap; gap: 4px; padding: 8px; position: sticky; top: 0;
    background: var(--vx-surface, #ffffff); border-bottom: 1px solid var(--vx-border, #eceff3); }
  .tabbar [role="tab"] { appearance: none; border: 1px solid transparent; background: transparent;
    color: var(--vx-on-surface-muted, #5f6368); font: inherit; font-size: 12px; font-weight: 600;
    padding: 5px 10px; border-radius: 999px; cursor: pointer; min-height: 28px; }
  .tabbar [role="tab"]:hover { background: var(--vx-surface-muted, #f1f3f4);
    color: var(--vx-on-surface, #1f1f1f); }
  .tabbar [role="tab"][aria-selected="true"] { background: var(--vx-accent-soft, #e8f0fe);
    color: var(--vx-accent, #1a73e8); border-color: var(--vx-border, #dadce0); }
  .tabbar [role="tab"]:focus-visible { outline: none;
    box-shadow: 0 0 0 2px var(--vx-accent, #1a73e8); }
  [role="tabpanel"] { padding: 10px 12px; }
  .row { display: flex; gap: 8px; align-items: baseline; padding: 5px 0;
    border-bottom: 1px solid var(--vx-border, #eceff3); font-size: 12.5px; }
  .row .primary { flex: 1; overflow-wrap: anywhere; }
  .row .meta { flex: none; font-size: 11px;
    color: var(--vx-on-surface-muted, #80868b); font-family: ui-monospace, monospace; }
  .empty { margin: 6px 0; font-size: 12px; color: var(--vx-on-surface-muted, #80868b); }
  .status { padding: 8px 12px; font-size: 11px;
    color: var(--vx-on-surface-muted, #80868b); border-top: 1px solid var(--vx-border, #eceff3); }
  .task-row { display: flex; gap: 8px; align-items: center; font-size: 12.5px; padding: 4px 0; }
  .task-row[aria-checked="true"] .task-text { text-decoration: line-through;
    color: var(--vx-on-surface-muted, #80868b); }
  .task-box { width: 13px; height: 13px; border: 1.5px solid var(--vx-border, #dadce0);
    border-radius: 4px; flex: none; display: inline-block; }
  .task-row[aria-checked="true"] .task-box { background: var(--vx-accent, #1a73e8);
    border-color: var(--vx-accent, #1a73e8); }
`

interface ViewRefs {
  tab: HTMLButtonElement
  panel: HTMLElement
}

/**
 * Mount the workspace into `root`. All data sources are injected — the
 * page bootstrap (main.ts) binds the real stores and companion ports,
 * tests inject fakes; the surface itself never touches chrome.*.
 */
export function mountWorkspacePanel(root: HTMLElement, deps: WorkspacePanelDeps): void {
  const host = document.createElement('vexel-workspace-panel')
  host.setAttribute('data-vexel-ui', 'true')
  const shadow = host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = SURFACE_CSS

  const status = document.createElement('p')
  status.className = 'status'
  status.setAttribute('role', 'status')
  status.setAttribute('aria-live', 'polite')
  status.textContent = deps.sync.echoOnly
    ? t`Sync unavailable — this window stands alone.`
    : t`Synced across tabs.`

  const tabbar = document.createElement('div')
  tabbar.className = 'tabbar'
  tabbar.setAttribute('role', 'tablist')
  tabbar.setAttribute('aria-label', t`Workspace views`)

  const refs = new Map<WorkspaceViewId, ViewRefs>()
  const ids = workspaceViewIds()
  let selected: WorkspaceViewId = WORKSPACE_DEFAULT_VIEW

  const announce = (message: string): void => {
    if (deps.announce) deps.announce(message)
    else status.textContent = message
  }

  const renderSyncState = (state: WorkspaceSyncState | null): void => {
    if (state) status.textContent = t`Synced across tabs.`
  }

  const select = (id: WorkspaceViewId, publish: boolean): void => {
    if (!isWorkspaceViewId(id)) return
    selected = id
    for (const [viewId, ref] of refs) {
      const active = viewId === id
      ref.tab.setAttribute('aria-selected', active ? 'true' : 'false')
      ref.tab.tabIndex = active ? 0 : -1
      if (active) ref.panel.removeAttribute('hidden')
      else ref.panel.setAttribute('hidden', '')
    }
    if (publish) void deps.sync.setView(id)
    renderSyncState(deps.sync.current())
  }

  const handleWorkspaceKeydown = (ev: WorkspaceKeyEventLike): WorkspaceKeyAction | null => {
    const action = resolveWorkspaceKey(ev, {
      editable: ev.target !== undefined ? elementIsEditable(ev.target) : false,
      composing: ev.isComposing === true,
    })
    if (!action) return null
    if (action === 'next-view' || action === 'prev-view') {
      const delta = action === 'next-view' ? 1 : -1
      const next = ids[(ids.indexOf(selected) + delta + ids.length) % ids.length]
      select(next, true)
      refs.get(next)?.tab.focus()
    } else if (typeof action === 'object' && action.kind === 'jump') {
      const target = jumpToView(action.index, ids)
      if (target) {
        select(target, true)
        refs.get(target)?.tab.focus()
      }
    } else if (action === 'escape') {
      announce(t`Workspace view unchanged.`)
    }
    return action
  }

  tabbar.addEventListener('keydown', (ev) => {
    const handled = handleWorkspaceKeydown(ev as unknown as WorkspaceKeyEventLike)
    if (handled !== null) ev.preventDefault()
  })

  for (const view of SIDE_PANEL_VIEWS) {
    const tab = document.createElement('button')
    tab.type = 'button'
    tab.setAttribute('role', 'tab')
    tab.setAttribute('data-view', view.id)
    tab.tabIndex = view.id === selected ? 0 : -1
    tab.textContent = workspaceLabel(view.id)
    const panel = document.createElement('section')
    panel.setAttribute('role', 'tabpanel')
    panel.setAttribute('data-panel', view.id)
    panel.setAttribute('aria-label', workspaceLabel(view.id))
    if (view.id !== selected) panel.setAttribute('hidden', '')
    refs.set(view.id, { tab, panel })
    tabbar.append(tab)
  }

  // The status line lives at the bottom (the announce target); the
  // tablist + panels come first so focus order is natural.
  shadow.append(style, tabbar)

  const filesPanel = refs.get('files')?.panel ?? document.createElement('section')
  const packsPanel = refs.get('packs')?.panel ?? document.createElement('section')
  const libraryPanel = refs.get('library')?.panel ?? document.createElement('section')
  const tasksPanel = refs.get('tasks')?.panel ?? document.createElement('section')
  const checkpointsPanel = refs.get('checkpoints')?.panel ?? document.createElement('section')
  const auditPanel = refs.get('audit')?.panel ?? document.createElement('section')
  for (const id of ids) {
    const ref = refs.get(id)
    if (ref) shadow.append(ref.panel)
  }
  shadow.append(status)
  root.replaceChildren(host)
  // The initial selection (files) goes through the SAME path as every
  // later selection so aria-selected/hidden/tabIndex start consistent.
  select(WORKSPACE_DEFAULT_VIEW, false)

  void renderFiles(filesPanel, deps.loadFiles)
  void renderPacks(packsPanel, deps.loadPacks)
  void renderLibrary(libraryPanel, deps.loadLibrary)
  void renderTasks(tasksPanel, deps.loadTasks)
  renderCheckpoints(checkpointsPanel, deps.checkpointPort)
  renderAudit(auditPanel, deps.auditPort)

  // Follow the other surfaces: an incoming (not ours) sync write moves
  // the selection here too (echo suppression lives in the engine).
  deps.sync.subscribe((state) => {
    if (state && state.view !== selected) select(state.view, false)
    renderSyncState(state)
  })
}

function elementIsEditable(target: unknown): boolean {
  if (!target || typeof target !== 'object') return false
  const el = target as { tagName?: unknown; isContentEditable?: unknown }
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : ''
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable === true
}

function workspaceLabel(id: WorkspaceViewId): string {
  switch (id) {
    case 'files':
      return t`Files & context`
    case 'packs':
      return t`Packs`
    case 'library':
      return t`Library`
    case 'tasks':
      return t`Tasks`
    case 'checkpoints':
      return t`Checkpoints`
    case 'audit':
      return t`Activity log`
  }
}

function emptyRow(box: HTMLElement, message: string): void {
  const empty = document.createElement('p')
  empty.className = 'empty'
  empty.textContent = message
  box.replaceChildren(empty)
}

async function renderFiles(
  box: HTMLElement,
  load: () => Promise<WorkspaceFileRow[]>
): Promise<void> {
  const rows = await load()
  if (rows.length === 0) {
    emptyRow(box, t`No recent files yet — attach a folder with @ in the composer.`)
    return
  }
  const frag = document.createDocumentFragment()
  for (const row of rows) {
    const line = document.createElement('div')
    line.className = 'row'
    line.setAttribute('data-file-row', row.relPath)
    if (row.isDir) line.setAttribute('data-dir', 'true')
    const primary = document.createElement('span')
    primary.className = 'primary'
    primary.textContent = row.name
    const meta = document.createElement('span')
    meta.className = 'meta'
    meta.textContent = row.relPath
    line.append(primary, meta)
    frag.append(line)
  }
  box.replaceChildren(frag)
}

async function renderPacks(
  box: HTMLElement,
  load: () => Promise<WorkspacePackRow[]>
): Promise<void> {
  const rows = await load()
  if (rows.length === 0) {
    emptyRow(box, t`No context packs yet — save one from the composer's pack dialog.`)
    return
  }
  const frag = document.createDocumentFragment()
  for (const row of rows) {
    const line = document.createElement('div')
    line.className = 'row'
    line.setAttribute('data-pack-row', row.pack.id)
    line.setAttribute('data-selections', String(row.pack.selections.length))
    const primary = document.createElement('span')
    primary.className = 'primary'
    primary.textContent = row.pack.name
    const meta = document.createElement('span')
    meta.className = 'meta'
    meta.textContent = String(row.sourceCount)
    line.append(primary, meta)
    frag.append(line)
  }
  box.replaceChildren(frag)
}

async function renderLibrary(
  box: HTMLElement,
  load: () => Promise<WorkspaceLibrarySummary>
): Promise<void> {
  const summary = await load()
  box.setAttribute('data-sealed', summary.state === 'ready' ? 'false' : 'true')
  if (summary.state === 'empty') {
    emptyRow(box, t`The thread library is empty — save a conversation to build it.`)
    return
  }
  if (summary.state === 'sealed') {
    const note = document.createElement('p')
    note.className = 'empty'
    // The M20 discipline: the workspace reads the envelope state only.
    note.textContent = t`Saved conversations are sealed at rest — open the library panel to read them.`
    box.replaceChildren(note)
    return
  }
  const line = document.createElement('div')
  line.className = 'row'
  const primary = document.createElement('span')
  primary.className = 'primary'
  primary.textContent = t`Saved conversations`
  const meta = document.createElement('span')
  meta.className = 'meta'
  meta.textContent = String(summary.threads)
  line.append(primary, meta)
  box.replaceChildren(line)
}

async function renderTasks(
  box: HTMLElement,
  load: () => Promise<WorkspaceTaskRow[]>
): Promise<void> {
  const rows = await load()
  if (rows.length === 0) {
    emptyRow(box, t`No tasks yet — capture a checklist from a conversation into TODO.md.`)
    return
  }
  const frag = document.createDocumentFragment()
  for (const row of rows) {
    const line = document.createElement('div')
    line.className = 'task-row'
    line.setAttribute('data-task-row', '')
    line.setAttribute('role', 'checkbox')
    line.setAttribute('aria-checked', row.checked ? 'true' : 'false')
    const box2 = document.createElement('span')
    box2.className = 'task-box'
    box2.setAttribute('aria-hidden', 'true')
    const text = document.createElement('span')
    text.className = 'task-text'
    text.textContent = row.text
    line.append(box2, text)
    frag.append(line)
  }
  box.replaceChildren(frag)
}

function renderCheckpoints(box: HTMLElement, port: CheckpointTimelineOptions | null): void {
  if (!port) {
    box.setAttribute('data-unavailable', 'true')
    emptyRow(box, t`Checkpoints need the local companion — start vexel-companion.`)
    return
  }
  mountCheckpointTimelinePanel(box, port)
}

function renderAudit(box: HTMLElement, port: AuditPort | null): void {
  if (!port) {
    box.setAttribute('data-unavailable', 'true')
    emptyRow(box, t`The activity log needs the local companion — start vexel-companion.`)
    return
  }
  mountAuditSurface(box, port)
}

/** Re-export for the page bootstrap's row shaping (fs.read → tasks). */
export function tasksFromTodoMarkdown(markdown: string): WorkspaceTaskRow[] {
  const parsed = parseTaskFile(markdown)
  return parsed.items.map((row) => ({
    text: row.text,
    checked: row.done,
  }))
}

export type { ChecklistItem }
