/**
 * audit/audit-surface — the M75 options-page timeline viewer.
 *
 * M75 (milestones/M75.md): "Timeline viewer in options with filters and
 * per-thread grouping" / "Export JSONL and verify-chain command" /
 * "Retention settings" / "Viewer filters 100k entries smoothly."
 *
 * The viewer renders over the AuditPort (the companion's
 * audit.{tail,export,verify,retention} wire methods): the filter controls
 * build the wire query, rows render newest-first from the planned window
 * (the pure model in audit-viewer-model.ts — the DOM never sees more than
 * the window), the thread toggle groups the timeline per thread, and the
 * verify/export buttons answer the chain verdict and the JSONL payload.
 *
 * Port note: the surface stays decoupled from the transport (the doctor /
 * site-access discipline) — companion-port.ts binds the real
 * chrome.runtime.connectNative('vexel_companion') session; tests inject
 * their own port.
 */
import { t } from '@lingui/core/macro'
import '../i18n'
import type { AuditEntry } from '@vexel/core'
import {
  applyAuditFilters,
  auditOutcomeLabel,
  groupAuditTimeline,
  planAuditWindow,
  type AuditViewFilter,
} from './audit-viewer-model.ts'

export interface AuditPort {
  tail(query: {
    limit?: number
    capability?: string
    actor?: string
    outcome?: string
    thread?: string
    q?: string
  }): Promise<{ entries: AuditEntry[]; total: number }>
  exportJsonl(query?: {
    capability?: string
    actor?: string
    outcome?: string
    thread?: string
    q?: string
  }): Promise<{ jsonl: string; count: number }>
  verify(): Promise<{ ok: boolean; brokenAt?: number; reason?: string }>
  retention(): Promise<{ maxEntries?: number; maxAgeDays?: number }>
}

const SURFACE_CSS = `
  :host { display: block; font-family: inherit; color: inherit; }
  .filters { display: flex; flex-wrap: wrap; gap: 8px; margin: 8px 0; }
  .filters input, .filters select { font: inherit; font-size: 12px; padding: 6px 8px;
    border: 1px solid var(--vx-border, #dadce0); border-radius: 8px; background: transparent;
    color: inherit; }
  .caption { font-size: 11.5px; color: var(--vx-on-surface-muted, #80868b); margin: 4px 0; }
  .thread-head { font-size: 11px; font-weight: 700; text-transform: uppercase;
    color: var(--vx-on-surface-muted, #80868b); margin: 10px 0 2px; letter-spacing: 0.4px; }
  .row { display: flex; gap: 8px; align-items: baseline; padding: 4px 0;
    border-bottom: 1px solid var(--vx-border, #eceff3); font-size: 12px; }
  .row .ts { color: var(--vx-on-surface-muted, #80868b); font-size: 11px; flex: none; }
  .row .cap { font-weight: 600; flex: none; }
  .row .target { font-family: ui-monospace, monospace; flex: 1; overflow-wrap: anywhere; }
  .row .outcome { flex: none; font-size: 10.5px; font-weight: 700; border-radius: 999px;
    padding: 1px 8px; }
  .row .outcome[data-outcome="ok"] { background: #e6f4ea; color: #137333; }
  .row .outcome[data-outcome="denied"] { background: #fef7e0; color: #b06000; }
  .row .outcome[data-outcome="error"] { background: #fce8e6; color: #c5221f; }
  .status { margin-top: 8px; font-size: 11.5px; color: var(--vx-on-surface-muted, #80868b); }
  .status.ok { color: #137333; }
  .status.error { color: #c5221f; }
  .empty { margin: 8px 0; font-size: 12px; color: var(--vx-on-surface-muted, #80868b); }
  button { appearance: none; border: 1px solid var(--vx-border, #dadce0); background: transparent;
    color: var(--vx-accent, #1a73e8); font: inherit; font-size: 11.5px; font-weight: 600;
    padding: 4px 10px; border-radius: 999px; cursor: pointer; }
`

const WINDOW_SIZE = 200

/**
 * Mount the timeline viewer into `root` (the options-page container). The
 * port may be injected (tests) or bound to the live companion session.
 */
export function mountAuditSurface(root: HTMLElement, port: AuditPort): void {
  const host = document.createElement('vexel-audit-surface')
  host.setAttribute('data-vexel-ui', 'true')
  const shadow = host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = SURFACE_CSS

  const filters = document.createElement('div')
  filters.className = 'filters'
  const capInput = document.createElement('input')
  capInput.type = 'text'
  capInput.placeholder = 'capability (e.g. fs.write)'
  capInput.setAttribute('aria-label', t`Filter by capability`)
  const outcomeSelect = document.createElement('select')
  outcomeSelect.setAttribute('aria-label', t`Filter by outcome`)
  for (const value of ['', 'ok', 'denied', 'error']) {
    const option = document.createElement('option')
    option.value = value
    option.textContent =
      value === ''
        ? t`All outcomes`
        : value === 'ok'
          ? t`Ok`
          : value === 'denied'
            ? t`Denied`
            : t`Error`
    outcomeSelect.append(option)
  }
  const qInput = document.createElement('input')
  qInput.type = 'text'
  qInput.placeholder = t`Search target or action`
  qInput.setAttribute('aria-label', t`Search target or action`)
  const threadToggle = document.createElement('button')
  threadToggle.type = 'button'
  threadToggle.textContent = t`Group by thread`
  const verifyBtn = document.createElement('button')
  verifyBtn.type = 'button'
  verifyBtn.textContent = t`Verify chain`
  const exportBtn = document.createElement('button')
  exportBtn.type = 'button'
  exportBtn.textContent = t`Export JSONL`
  filters.append(capInput, outcomeSelect, qInput, threadToggle, verifyBtn, exportBtn)

  const caption = document.createElement('p')
  caption.className = 'caption'
  const list = document.createElement('div')
  const status = document.createElement('p')
  status.className = 'status'
  status.setAttribute('role', 'status')

  shadow.append(style, filters, caption, list, status)
  root.replaceChildren(host)

  const filterState: AuditViewFilter = {}
  let grouped = false

  const currentQuery = (): Record<string, unknown> => ({
    ...(filterState.capability !== undefined && filterState.capability !== ''
      ? { capability: filterState.capability }
      : {}),
    ...(filterState.outcome !== undefined && filterState.outcome !== ''
      ? { outcome: filterState.outcome }
      : {}),
    ...(filterState.q !== undefined && filterState.q !== '' ? { q: filterState.q } : {}),
    // The store filters server-side and copies only the render window —
    // the 100k bar holds per interaction (bench: audit.bench.ts).
    limit: WINDOW_SIZE,
  })

  const render = async (): Promise<void> => {
    const page = await port.tail(currentQuery())
    const filtered = applyAuditFilters(page.entries, filterState)
    const plan = planAuditWindow(filtered, { windowSize: WINDOW_SIZE })
    list.textContent = ''
    caption.textContent =
      t`Showing ${plan.showing} of ${plan.total} entries` +
      (page.entries.length < page.total ? '' : '')
    if (plan.showing === 0) {
      const empty = document.createElement('p')
      empty.className = 'empty'
      empty.textContent = t`No audit entries match the current filters.`
      list.append(empty)
      return
    }
    const appendRow = (entry: AuditEntry): void => {
      const row = document.createElement('div')
      row.className = 'row'
      const ts = document.createElement('span')
      ts.className = 'ts'
      ts.textContent = entry.ts
      const cap = document.createElement('span')
      cap.className = 'cap'
      cap.textContent = entry.capability
      const target = document.createElement('span')
      target.className = 'target'
      target.textContent = entry.action + ' → ' + entry.target
      const outcome = document.createElement('span')
      outcome.className = 'outcome'
      outcome.setAttribute('data-outcome', auditOutcomeLabel(entry.outcome))
      outcome.textContent = auditOutcomeLabel(entry.outcome)
      row.append(ts, cap, target, outcome)
      list.append(row)
    }
    if (grouped) {
      for (const group of groupAuditTimeline(plan.slice)) {
        const head = document.createElement('p')
        head.className = 'thread-head'
        head.textContent = group.thread ?? t`No thread`
        list.append(head)
        for (const entry of group.entries) appendRow(entry)
      }
    } else {
      for (const entry of plan.slice) appendRow(entry)
    }
  }

  capInput.addEventListener('change', () => {
    filterState.capability = capInput.value.trim()
    void render().catch(() => {
      status.className = 'status error'
      status.textContent = t`The companion refused the query — is it running the M75 audit surface?`
    })
  })
  outcomeSelect.addEventListener('change', () => {
    filterState.outcome = outcomeSelect.value
    void render().catch(() => {
      status.className = 'status error'
      status.textContent = t`The companion refused the query — is it running the M75 audit surface?`
    })
  })
  qInput.addEventListener('change', () => {
    filterState.q = qInput.value.trim()
    void render().catch(() => {
      status.className = 'status error'
      status.textContent = t`The companion refused the query — is it running the M75 audit surface?`
    })
  })
  threadToggle.addEventListener('click', () => {
    grouped = !grouped
    void render().catch(() => {
      status.className = 'status error'
      status.textContent = t`The companion refused the query — is it running the M75 audit surface?`
    })
  })
  verifyBtn.addEventListener('click', () => {
    void port
      .verify()
      .then((verdict) => {
        status.className = verdict.ok ? 'status ok' : 'status error'
        status.textContent = verdict.ok
          ? t`Chain verified — every recorded entry is intact.`
          : t`Chain broken at position ${String(verdict.brokenAt)}: ${verdict.reason ?? ''}`
      })
      .catch(() => {
        status.className = 'status error'
        status.textContent = t`The companion refused the verification — is it running the M75 audit surface?`
      })
  })
  exportBtn.addEventListener('click', () => {
    void port
      .exportJsonl(currentQuery())
      .then((exported) => {
        status.className = 'status'
        status.textContent = t`Exported ${String(exported.count)} entries as JSONL.`
      })
      .catch(() => {
        status.className = 'status error'
        status.textContent = t`The companion refused the export — is it running the M75 audit surface?`
      })
  })

  void render().catch(() => {
    status.className = 'status error'
    status.textContent = t`The companion refused the query — is it running the M75 audit surface?`
  })
}
