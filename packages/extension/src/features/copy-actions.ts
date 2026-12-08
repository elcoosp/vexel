/**
 * M62 (milestones/M62.md) — Copy v2: the copy actions DOM shell.
 *
 * Scope tasks covered here: "Action menu per turn from the rail and hover
 * affordance" (the role="menu" surface the rail's per-turn copy button
 * opens) and "Size notification and large-copy handling via Clipboard API
 * fallbacks" (the write seam: async Clipboard API first, the
 * `document.execCommand('copy')` fallback second, an explicit failure
 * notice last — the plan decision table comes from the pure
 * features/copy-model.ts seam).
 *
 * The shell owns DOM only: what is offered per turn (the decision table)
 * and how the Markdown is rendered (the model conversion) live in
 * copy-model.ts, exactly the split the M60 rail uses (thread-model.ts ⇄
 * thread-rail.ts). All Vexel UI stays inside the open shadow root stamped
 * `data-vexel-ui="true"` (AGENTS §3B).
 */
import { t } from '@lingui/core/macro'
import '../i18n'
import type { NotifyFn } from './notify'
import {
  copyAsContext,
  clipboardWritePlan,
  copySizeKb,
  planCopyActions,
  turnToMarkdown,
} from './copy-model'
import type { CopyActionId } from './copy-model'
import type { ThreadTurnSource } from './thread-model'

export interface ClipboardDeps {
  /** The async Clipboard API write (absent → the fallback path). */
  writeAsync?: (text: string) => Promise<void>
  /** The `execCommand('copy')` fallback (absent → unavailable). */
  execCommand?: (text: string) => boolean
}

/**
 * The real content-context clipboard: the async Clipboard API (rejects on
 * focus/permission loss — the plan's fallback case) and the
 * hidden-textarea `execCommand('copy')` fallback. Tests inject their own
 * deps instead.
 */
export function defaultClipboardDeps(): Required<ClipboardDeps> {
  return {
    writeAsync: (text: string) => {
      if (typeof navigator === 'undefined' || !navigator.clipboard) {
        return Promise.reject(new Error('clipboard unavailable'))
      }
      return navigator.clipboard.writeText(text)
    },
    execCommand: (text: string) => {
      if (typeof document === 'undefined') return false
      const area = document.createElement('textarea')
      area.value = text
      area.setAttribute('readonly', '')
      area.style.position = 'fixed'
      area.style.opacity = '0'
      document.body.appendChild(area)
      area.select()
      let ok = false
      try {
        ok = document.execCommand('copy')
      } catch (error) {
        // The fallback may be blocked too — the outcome stays honest.
        void error
        ok = false
      }
      area.remove()
      return ok
    },
  }
}

export interface ClipboardOutcome {
  ok: boolean
  strategy: 'async-clipboard' | 'exec-command-fallback' | 'unavailable'
  large: boolean
}

/**
 * Write the clipboard with the M62 fallback chain: the async Clipboard API
 * first; when it rejects (permission, focus), the hidden-textarea
 * `execCommand('copy')` fallback; when both are missing, no write at all.
 * The boolean outcome is honest — callers notify instead of failing
 * silently.
 */
export async function writeClipboard(
  text: string,
  deps: ClipboardDeps = {}
): Promise<ClipboardOutcome> {
  const plan = clipboardWritePlan(
    { asyncClipboard: deps.writeAsync !== undefined, execCommand: deps.execCommand !== undefined },
    text.length
  )
  if (plan.strategy === 'async-clipboard' && deps.writeAsync) {
    try {
      await deps.writeAsync(text)
      return { ok: true, strategy: plan.strategy, large: plan.large }
    } catch (error) {
      // The async write can be blocked (focus/permission) — the fallback
      // below is the plan's "Clipboard API fallbacks" row.
      void error
    }
  }
  if (deps.execCommand) {
    const ok = deps.execCommand(text)
    return { ok, strategy: 'exec-command-fallback', large: plan.large }
  }
  return { ok: false, strategy: 'unavailable', large: plan.large }
}

/** Notify for one copy outcome (the size notification is the KB line). */
export function notifyCopyOutcome(
  notify: NotifyFn,
  outcome: ClipboardOutcome,
  chars: number
): void {
  if (!outcome.ok) {
    notify({ title: t`Clipboard write blocked`, kind: 'error' })
    return
  }
  const kb = copySizeKb(chars)
  if (outcome.large) {
    notify({ title: t`Copied ${kb} KB — a large copy`, kind: 'info' })
    return
  }
  notify({ title: t`Copied to clipboard (${kb} KB)`, kind: 'success' })
}

export interface TurnCopyAction {
  id: CopyActionId
  label: string
  /** Performs the copy (the shell never builds the Markdown itself). */
  run: () => void
}

/**
 * The per-turn copy menu ("Action menu per turn from the rail"): a
 * role="menu" surface with real menuitem buttons, ArrowUp/Down walking,
 * Escape to close and click/Enter to run. Returns the element — the caller
 * mounts it inside its shadow root and removes it on the close event or
 * the outside click.
 */
export function buildTurnCopyMenu(actions: readonly TurnCopyAction[]): HTMLElement {
  const menu = document.createElement('div')
  menu.className = 'copy-menu'
  menu.setAttribute('role', 'menu')
  menu.setAttribute('aria-label', t`Copy actions`)
  const close = (): void => {
    menu.dispatchEvent(new CustomEvent('menu-close', { bubbles: true }))
    menu.remove()
  }
  const items: HTMLButtonElement[] = []
  for (const action of actions) {
    const item = document.createElement('button')
    item.type = 'button'
    item.className = 'copy-menu-item'
    item.setAttribute('role', 'menuitem')
    item.textContent = action.label
    item.addEventListener('click', () => {
      close()
      action.run()
    })
    item.addEventListener('keydown', (ev) => {
      const kev = ev as KeyboardEvent
      if (kev.key === 'Escape') {
        ev.preventDefault()
        close()
        return
      }
      if (kev.key === 'ArrowDown' || kev.key === 'ArrowUp') {
        ev.preventDefault()
        const at = items.indexOf(item)
        const next = kev.key === 'ArrowDown' ? items[at + 1] : items[at - 1]
        ;(next ?? items[0])?.focus()
      }
    })
    items.push(item)
    menu.appendChild(item)
  }
  if (items.length > 0) items[0]!.focus()
  return menu
}

/**
 * The rail's per-turn menu assembly: the pure decision table
 * (planCopyActions) over one turn source, with each action bound to its
 * copy handler. Returns [] when the turn has nothing to offer — the rail
 * then renders no affordance.
 */
export function turnCopyActions(
  source: ThreadTurnSource,
  deps: ClipboardDeps & { notify: NotifyFn },
  extra: { codeText?: string } = {}
): readonly TurnCopyAction[] {
  const hasAnswer = source.blocks.some((block) => (block.text ?? '').trim().length > 0)
  const hasCode = source.blocks.some((block) => block.kind === 'code')
  // A turn-head affordance copies the turn's first code block; a rail code
  // row passes its exact block through extra.codeText.
  const firstCode = source.blocks.find((block) => block.kind === 'code')
  const ids = planCopyActions({
    hasPrompt: Boolean((source.prompt ?? '').trim()),
    hasAnswer,
    hasCode,
  })
  const copy =
    (markdown: string): (() => void) =>
    () => {
      void writeClipboard(markdown, deps).then((outcome) => {
        notifyCopyOutcome(deps.notify, outcome, markdown.length)
      })
    }
  const actions: TurnCopyAction[] = []
  for (const id of ids) {
    if (id === 'copy-turn') {
      actions.push({ id, label: t`Copy turn`, run: copy(turnToMarkdown(source, 'turn')) })
    } else if (id === 'copy-answer') {
      actions.push({ id, label: t`Copy answer`, run: copy(turnToMarkdown(source, 'answer')) })
    } else if (id === 'copy-prompt') {
      actions.push({ id, label: t`Copy prompt`, run: copy(turnToMarkdown(source, 'prompt')) })
    } else if (id === 'copy-code') {
      const code = extra.codeText ?? firstCode?.text ?? ''
      actions.push({ id, label: t`Copy code`, run: copy(code) })
    } else if (id === 'copy-context') {
      // "Copy as context" using core formats: the turn rides the M47
      // attachment block (copy-model's copyAsContext), then the same
      // clipboard fallback chain as every other action.
      const markdown = turnToMarkdown(source, 'turn') || (extra.codeText ?? '')
      actions.push({
        id,
        label: t`Copy as context`,
        run: () => {
          const context = copyAsContext({ ordinal: source.ordinal, markdown })
          void writeClipboard(context.content, deps).then((outcome) => {
            notifyCopyOutcome(deps.notify, outcome, context.content.length)
          })
        },
      })
    }
  }
  return actions
}
