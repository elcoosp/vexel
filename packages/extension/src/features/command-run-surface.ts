/**
 * command-run-surface — the M76 drawer runner (DOM half).
 *
 * M76 (milestones/M76.md): "UI: run button next to apply and in palette;
 * progress notification." The save drawer gains a Run button next to the
 * Save/Apply controls; the picker lists the workspace's configured
 * commands (commands.list — the registry is config-only, never AI text),
 * a run renders a sticky progress notification that resolves with the
 * bounded output tail and the exit status. All copy rides Lingui; every
 * interactive element is a real labeled control inside the drawer's
 * existing data-vexel-ui subtree.
 */
import { t } from '@lingui/core/macro'
import { rpc } from '@vexel/protocol'
import { getActiveAdapter } from '../adapters/google-ai-mode/index.ts'
import { COMMAND_ATTACH_BUDGET_TOKENS, planAttachToDraft } from './command-attach.ts'
import { mountCommandAttachPreview } from './command-attach-surface.ts'
import {
  commandRowLabel,
  isGrantDenial,
  planCommandRunOutcome,
  planCommandsLoad,
  tailOf,
  type CommandRow,
} from './command-run.ts'
import { readComposerDraft, writeComposerDraft } from './prompt-rewrite-panel'
import type { NotifyFn } from './notify'

export interface CommandRunSurfaceOptions {
  /** Required for the picker mount; runCommandWithProgress takes its own. */
  notify?: NotifyFn
  /** Close the drawer after a successful run (the apply→test loop). */
  closeDrawer?: () => void
  announce?: (message: string) => void
  /**
   * M78: where the failure-aware attach preview mounts after a failed
   * run (the drawer passes itself). Absent = no preview (the palette).
   */
  previewHost?: HTMLElement
}

function pickerPanel(): HTMLDivElement {
  const panel = document.createElement('div')
  panel.setAttribute('data-vexel-command-picker', 'true')
  Object.assign(panel.style, {
    marginTop: '10px',
    paddingTop: '8px',
    borderTop: '1px solid #e8eaed',
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
  } satisfies Partial<CSSStyleDeclaration>)
  return panel
}

function pickerTitle(): HTMLDivElement {
  const title = document.createElement('div')
  title.textContent = t`Workspace commands`
  Object.assign(title.style, {
    fontSize: '11px',
    fontWeight: '600',
    color: '#5f6368',
    textTransform: 'uppercase',
    letterSpacing: '0.4px',
  } satisfies Partial<CSSStyleDeclaration>)
  return title
}

/** One command row: the label plus the run affordance (a real button). */
function commandButton(row: CommandRow, onRun: (row: CommandRow) => void): HTMLButtonElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.setAttribute('data-vexel-command-row', row.name)
  btn.setAttribute('aria-label', t`Run command` + ' ' + row.name)
  Object.assign(btn.style, {
    appearance: 'none',
    border: '1px solid #dadce0',
    borderRadius: '8px',
    background: '#fff',
    textAlign: 'left',
    padding: '6px 10px',
    cursor: 'pointer',
    font: '500 12px ui-monospace, SFMono-Regular, Menlo, monospace',
    color: '#202124',
  } satisfies Partial<CSSStyleDeclaration>)
  btn.textContent = commandRowLabel(row)
  btn.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    onRun(row)
  })
  return btn
}

/**
 * Run one configured command with the progress-notification contract:
 * sticky start → in-place updates → success (tail + duration) or the
 * failure the user can act on. The M76 loop closes here — the drawer
 * stays open so the apply → test → read-output flow can continue.
 */
export async function runCommandWithProgress(
  row: CommandRow,
  notify: NotifyFn | undefined,
  opts: CommandRunSurfaceOptions = {}
): Promise<void> {
  const handle = notify?.({
    kind: 'progress',
    key: 'vexel-command-run',
    title: t`Running` + ' ' + row.name + '…',
  })
  if (!handle) return
  try {
    const res = await rpc('commands.run', { ws: undefined, name: row.name }, { timeoutMs: 620_000 })
    if (!res.ok) {
      handle.fail(row.name + ' — ' + t`Failed` + '\n' + res.error.message)
      opts.announce?.(row.name + ' ' + t`failed`)
      return
    }
    const outcome = planCommandRunOutcome(res)
    if (outcome.kind === 'success') {
      handle.complete({
        title: row.name + ' — ' + t`Done`,
        detail:
          outcome.detail + (outcome.detail !== '' ? '\n' : '') + tailOf(res.value.stdout ?? ''),
      })
      opts.announce?.(row.name + ' ' + t`finished`)
      opts.closeDrawer?.()
      return
    }
    const detail = isGrantDenial(outcome)
      ? outcome.detail
      : tailOf((res.value.stderr ?? '') + (res.value.stdout ?? '')) || outcome.detail
    handle.fail(row.name + ' — ' + t`Failed` + ' (' + outcome.kind + ')\n' + detail)
    opts.announce?.(row.name + ' ' + t`failed`)
    // M78 (milestones/M78.md): the failure-aware attach preview mounts
    // after a failed run — trimmed output, workspace snippets, the token
    // meter and the Fix this flow, previewed BEFORE anything is attached.
    // Denials (no grant / no command) have no output to attach.
    if (opts.previewHost && !isGrantDenial(outcome)) {
      mountCommandAttachPreview(opts.previewHost, res, {
        budgetTokens: COMMAND_ATTACH_BUDGET_TOKENS,
        onAttach: (payload) => {
          // The attach sink: the payload joins the composer draft through
          // the adapter seam (the same writeComposerDraft path dictation
          // and prompt-rewrite ride).
          const draft = readComposerDraft(getActiveAdapter() ?? undefined)
          writeComposerDraft(getActiveAdapter() ?? undefined, planAttachToDraft(draft, payload))
          opts.announce?.(t`Output attached to composer`)
        },
        notify: opts.notify,
      })
    }
  } catch (err: unknown) {
    // rpc never throws for command outcomes (Result, M2); a throw here is
    // a transport fault — surface it honestly and keep the drawer usable.
    handle.fail(row.name + ' — ' + String(err instanceof Error ? err.message : err))
  }
}

/**
 * Load the registry into a picker panel and return the settle function —
 * shared by the drawer mount (M76 "run button next to apply") and the
 * palette header action (M76 "and in palette"). Failures render honestly
 * inside the panel; an empty registry renders the config affordance.
 */
async function loadCommandsInto(
  panel: HTMLDivElement,
  onPick: (row: CommandRow) => void,
  announce?: (message: string) => void
): Promise<void> {
  const loading = document.createElement('div')
  loading.textContent = t`Loading commands…`
  loading.style.color = '#80868b'
  loading.style.fontSize = '11px'
  panel.appendChild(loading)
  const res = await rpc('commands.list', { ws: undefined }).catch(
    (err: unknown): { ok: false; error: { code: 'BRIDGE_DOWN'; message: string } } => ({
      ok: false,
      error: {
        code: 'BRIDGE_DOWN',
        message: String(err instanceof Error ? err.message : err),
      },
    })
  )
  const load = planCommandsLoad(res)
  loading.remove()
  if (!load.ok) {
    const errRow = document.createElement('div')
    errRow.textContent = load.message
    errRow.style.color = '#b3261e'
    errRow.style.fontSize = '11px'
    panel.appendChild(errRow)
    return
  }
  if (load.commands.length === 0) {
    const empty = document.createElement('div')
    empty.textContent = t`No commands configured — add command_<name> entries to the workspace .vexel/config.toml`
    empty.style.color = '#80868b'
    empty.style.fontSize = '11px'
    panel.appendChild(empty)
    return
  }
  for (const row of load.commands) {
    panel.appendChild(
      commandButton(row, (cmd) => {
        onPick(cmd)
      })
    )
  }
  announce?.(t`Workspace commands ready`)
}

/**
 * Build (once) and toggle the picker panel inside `container`. Returns
 * the toggler; the panel removes itself from the container on close.
 */
export function mountCommandPicker(
  container: HTMLElement,
  opts: CommandRunSurfaceOptions = {}
): () => void {
  let panel: HTMLDivElement | null = null
  return () => {
    if (panel) {
      panel.remove()
      panel = null
      return
    }
    panel = pickerPanel()
    panel.appendChild(pickerTitle())
    container.appendChild(panel)
    void loadCommandsInto(
      panel,
      (row) => {
        panel?.remove()
        panel = null
        void runCommandWithProgress(row, opts.notify, { ...opts })
      },
      opts.announce
    )
  }
}

/**
 * Mount the Run button next to the drawer's save controls and open the
 * picker on demand. Returns the button (the caller inserts it before the
 * save button, exactly like the M55 patch button).
 */
export function mountCommandRunner(
  drawer: HTMLElement,
  opts: CommandRunSurfaceOptions
): HTMLButtonElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.setAttribute('data-vexel-command-run', 'true')
  btn.setAttribute('aria-haspopup', 'true')
  Object.assign(btn.style, {
    appearance: 'none',
    border: '1px solid #dadce0',
    borderRadius: '999px',
    background: '#fff',
    padding: '4px 12px',
    fontSize: '12px',
    fontWeight: '500',
    color: '#3c4043',
    cursor: 'pointer',
  } satisfies Partial<CSSStyleDeclaration>)
  btn.textContent = t`Run`

  const toggle = mountCommandPicker(drawer, opts)
  btn.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    const expanded = btn.getAttribute('aria-expanded') === 'true'
    toggle()
    btn.setAttribute('aria-expanded', expanded ? 'false' : 'true')
  })

  return btn
}
