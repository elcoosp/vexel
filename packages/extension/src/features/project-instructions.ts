/**
 * project-instructions — the M92 ingestion surface (panel + attach).
 *
 * M92 (milestones/M92.md) scope, quoted verbatim:
 *   - "Discovery by name and location with scope rules (root, nested)."
 *   - "Toggle per workspace and per thread."
 *   - "Safe handling of untrusted workspace instructions (warn about
 *     imperative exfil patterns)."
 *
 * The pure planner is core/project-instructions.ts; this module binds it
 * to the live workspace:
 *   - discovery rides the M2 read-only fs seams — `fs.browse` over the
 *     root and the first two directory levels (bounded: ≤ 64 browses),
 *     `fs.read` per discovered file (the planner's capped-read seam);
 *   - the per-workspace toggle IS the M6 kill switch
 *     (`features.projectInstructions`, default OFF — "Untrusted
 *     instructions require explicit enable.");
 *   - the per-thread toggle lives in the panel (session-scoped; the
 *     session store keeps no new key — the toggle is ephemeral state);
 *   - Attach lands the planner's rendered document through the M87
 *     `vexel-template-insert` seam (user-consented, never the send
 *     button);
 *   - the planner's warnings and the conflict display (who beat whom,
 *     why) render verbatim — a hostile instruction file is visible, never
 *     silently attached.
 *
 * View-only module like paste-chip: the panel takes the plan and the
 * actions as props, so it stays DOM-testable with stub actions.
 * A11y (M31 bar): role="dialog" with an accessible name, real buttons,
 * Escape closes, focus returns to the opener (the saveFocus seam).
 */
import { t } from '@lingui/core/macro'
import '../i18n'
import { saveFocus } from '@vexel/ui'
import {
  INSTRUCTION_FILENAMES,
  discoverInstructions,
  planInstructions,
  type InstructionsIo,
  type InstructionsPlan,
} from '@vexel/core'
import { rpc } from '@vexel/protocol'
import type { FeatureContext } from './host'
import { TEMPLATE_INSERT_EVENT, type TemplateInsertDetail } from './prompt-template'

/** The DOM event any surface (palette, popup, options) can dispatch. */
export const PROJECT_INSTRUCTIONS_OPEN_EVENT = 'vexel-project-instructions-open'

/** The discovery bounds: ≤ 64 browses, ≤ 2 directory levels deep. */
export const INSTRUCTIONS_BROWSE_MAX = 64
export const INSTRUCTIONS_WALK_DEPTH = 2

export interface ProjectInstructionsDeps {
  /** The workspace listing (relative file paths) discovery walks. */
  list(): Promise<readonly string[]>
  /** The read-only fs seam over the workspace (fs.browse + fs.read). */
  io(): Promise<InstructionsIo>
  /** The per-workspace enable (the settings kill switch, read live). */
  enabled(): boolean
  notify(kind: 'info' | 'success' | 'warning', title: string): void
}

export interface ProjectInstructionsHandle {
  close(): void
}

let openHandle: ProjectInstructionsHandle | null = null

/** The open handle (the prompt-history-panel pattern, for tests/owners). */
export function getOpenProjectInstructions(): ProjectInstructionsHandle | null {
  return openHandle
}

const PANEL_CSS = [
  ':host{all:initial}',
  '*{box-sizing:border-box;font:13px/1.45 system-ui,sans-serif}',
  '.panel{position:fixed;top:6vh;right:24px;width:min(560px,92vw);max-height:86vh;overflow:auto;',
  'background:var(--vexel-surface,#1d1f24);color:inherit;color-scheme:dark light;border:1px solid #4447;',
  'border-radius:10px;padding:14px;z-index:2147483600;box-shadow:0 12px 40px #0007}',
  '.row{display:flex;gap:8px;margin:6px 0;flex-wrap:wrap;align-items:center}',
  '.file{display:flex;gap:8px;align-items:baseline;padding:4px 0}',
  '.path{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
  '.scope{opacity:.7;font-size:12px}',
  '.reason{background:#0003;border-radius:999px;padding:1px 8px;font-size:11px;white-space:nowrap}',
  '.reason.bad{color:#ff9a9a}.reason.warn{color:#ffd48a}',
  '.warnline{color:#ffd48a;font-size:12px;white-space:pre-wrap}',
  'button{padding:6px 12px;border-radius:6px;border:1px solid #5558;background:#2b2e35;color:inherit;cursor:pointer}',
  'button:hover{filter:brightness(1.15)}',
  'h2{margin:0;font-size:14px}',
  '.summary{opacity:.75;font-variant-numeric:tabular-nums}',
  '.doc{margin:6px 0;padding:8px;border-radius:6px;background:#0002;white-space:pre-wrap;max-height:180px;overflow:auto;font-family:ui-monospace,monospace;font-size:12px}',
].join('')

function el(tag: string, attrs: Record<string, string> = {}): HTMLElement {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value)
  return node
}

/** The browse walk: root first, then directories to the depth bound. */
async function walkListing(rpcFn: typeof rpc): Promise<{ listing: string[]; browses: number }> {
  const listing: string[] = []
  let browses = 0
  let frontier: string[] = ['']
  for (let depth = 0; depth <= INSTRUCTIONS_WALK_DEPTH && frontier.length > 0; depth++) {
    const next: string[] = []
    for (const dir of frontier) {
      if (browses >= INSTRUCTIONS_BROWSE_MAX) break
      browses += 1
      const res = await rpcFn('fs.browse', { dir, query: undefined })
      if (!res.ok) continue
      const wire = res.value as { entries?: unknown; missingDir?: boolean }
      if (wire.missingDir === true || !Array.isArray(wire.entries)) continue
      for (const raw of wire.entries) {
        if (typeof raw !== 'object' || raw === null) continue
        const rec = raw as Record<string, unknown>
        const name = typeof rec['name'] === 'string' ? rec['name'] : ''
        const relPath = typeof rec['relPath'] === 'string' ? rec['relPath'] : ''
        if (name === '' || relPath === '') continue
        if (rec['isDir'] === true) {
          if (depth < INSTRUCTIONS_WALK_DEPTH && !name.startsWith('.') && name !== 'node_modules') {
            next.push(relPath)
          }
          continue
        }
        if ((INSTRUCTION_FILENAMES as readonly string[]).includes(name)) listing.push(relPath)
      }
    }
    frontier = next
  }
  return { listing, browses }
}

/** The rpc-backed io seam: a capped read over `fs.read`. */
export function rpcInstructionsIo(rpcFn: typeof rpc): InstructionsIo {
  return {
    read: async (relPath, capBytes) => {
      const res = await rpcFn('fs.read', { relPath })
      if (!res.ok) return null
      const wire = res.value as { content?: unknown }
      if (typeof wire['content'] !== 'string') return null
      return wire['content'].slice(0, capBytes)
    },
  }
}

/**
 * Open the instructions panel. The plan is computed live over the fs
 * seams; the per-thread toggle re-plans without re-reading (the sections
 * carry the exclusions already — the disabled pass is computed fresh).
 */
export function openProjectInstructions(deps: ProjectInstructionsDeps): ProjectInstructionsHandle {
  closeProjectInstructions()
  const restore = saveFocus(document)

  const host = el('vexel-project-instructions', { 'data-vexel-ui': 'true' })
  const shadow = host.attachShadow({ mode: 'open' })
  const style = el('style')
  style.textContent = PANEL_CSS
  const panel = el('div', {
    class: 'panel',
    role: 'dialog',
    'aria-label': t`Project instructions`,
  })

  const head = el('div', { class: 'row' })
  const title = el('h2')
  title.textContent = t`Project instructions`
  const closeBtn = el('button', {
    type: 'button',
    class: 'close',
    'aria-label': t`Close project instructions`,
  })
  closeBtn.textContent = '×'
  head.append(title, closeBtn)

  const summary = el('span', { class: 'summary', role: 'status' })
  const fileList = el('div')
  const docView = el('div', {
    class: 'doc',
    role: 'region',
    'aria-label': t`Instructions document`,
  })
  const actions = el('div', { class: 'row' })

  const threadToggle = el('button', { type: 'button' })
  let threadEnabled = true
  const setThreadLabel = (): void => {
    threadToggle.textContent = threadEnabled ? t`Thread: attached` : t`Thread: paused`
    threadToggle.setAttribute('aria-label', t`Toggle instructions for this thread`)
  }
  setThreadLabel()
  threadToggle.addEventListener('click', () => {
    threadEnabled = !threadEnabled
    setThreadLabel()
    void refresh()
  })

  const attachBtn = el('button', {
    type: 'button',
    'aria-label': t`Attach instructions to the composer`,
  }) as HTMLButtonElement
  attachBtn.textContent = t`Attach to composer`
  attachBtn.addEventListener('click', () => {
    if (lastPlan === null || lastPlan.doc === '') return
    const detail: TemplateInsertDetail = { source: lastPlan.doc, inputs: [], values: {} }
    document.dispatchEvent(new CustomEvent(TEMPLATE_INSERT_EVENT, { detail }))
    deps.notify('success', t`Instructions attached to the composer — nothing was sent.`)
    close()
  })

  actions.append(threadToggle, attachBtn)
  panel.append(head, summary, fileList, docView, actions)
  shadow.append(style, panel)
  document.body.append(host)

  let lastPlan: InstructionsPlan | null = null

  const render = (plan: InstructionsPlan): void => {
    lastPlan = plan
    summary.textContent = plan.enabled
      ? t`${plan.includedCount} of ${plan.sections.length} file(s) kept (~${plan.totalTokens} tokens, budget ${plan.budgetTokens})`
      : t`Disabled — untrusted instructions require explicit enable.`
    fileList.textContent = ''
    for (const s of plan.sections) {
      const row = el('div', { class: 'file' })
      const path = el('span', { class: 'path' })
      path.textContent = s.relPath
      const scope = el('span', { class: 'scope' })
      scope.textContent = s.scope === '' ? t`root` : t`scope ${s.scope}`
      const reason = el('span', { class: 'reason' })
      reason.textContent = s.reason
      if (s.reason === 'included') reason.classList.add('warn')
      if (s.warnings.length > 0) reason.classList.add('bad')
      row.append(path, scope, reason)
      fileList.append(row)
      for (const w of s.warnings) {
        const line = el('div', { class: 'warnline' })
        line.textContent = w.pattern + ': ' + w.line
        fileList.append(line)
      }
    }
    docView.textContent = plan.doc
    attachBtn.disabled = !plan.enabled || plan.doc === ''
  }

  const refresh = async (): Promise<void> => {
    if (!deps.enabled()) {
      render({
        enabled: false,
        sections: [],
        includedCount: 0,
        totalTokens: 0,
        budgetTokens: 0,
        withinBudget: true,
        doc: '',
      })
      return
    }
    try {
      const io = await deps.io()
      const listing = await deps.list()
      const plan = await planInstructions(
        discoverInstructions(listing),
        {
          budgetTokens: 4000,
          enabled: threadEnabled,
        },
        io
      )
      render(plan)
    } catch (err: unknown) {
      deps.notify(
        'warning',
        err instanceof Error ? err.message : t`The workspace could not be read.`
      )
    }
  }

  let closed = false
  const close = (): void => {
    if (closed) return
    closed = true
    openHandle = null
    restore()
    host.remove()
  }
  closeBtn.addEventListener('click', close)
  panel.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.stopPropagation()
      close()
    }
  })

  void refresh()
  openHandle = { close }

  return {
    close: () => {
      close()
    },
  }
}

/** Close the open panel, if any (idempotent). */
export function closeProjectInstructions(): void {
  openHandle?.close()
  openHandle = null
}

/**
 * The registered feature body (registry.ts lazy-chunks this module):
 * opens the panel on the `vexel-project-instructions-open` seam, gated by
 * the `features.projectInstructions` kill switch the registry checks
 * before init (default OFF — the explicit-enable acceptance). Returns the
 * M6 dispose.
 */
export function initProjectInstructions(ctx: FeatureContext): () => void {
  const open = (): void => {
    openProjectInstructions({
      list: () => walkListing(rpc).then((r) => r.listing),
      io: () => Promise.resolve(rpcInstructionsIo(rpc)),
      enabled: () => ctx.settings.snapshot().features.projectInstructions === true,
      notify: (kind, title) => ctx.ui.notify({ kind, title }),
    })
  }
  const onOpenEvent = (): void => open()
  document.addEventListener(PROJECT_INSTRUCTIONS_OPEN_EVENT, onOpenEvent)
  return () => {
    document.removeEventListener(PROJECT_INSTRUCTIONS_OPEN_EVENT, onOpenEvent)
    closeProjectInstructions()
  }
}
