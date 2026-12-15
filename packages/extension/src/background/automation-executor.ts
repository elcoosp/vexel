/**
 * background/automation-executor — the M146 session-side executor.
 *
 *   M146 (milestones/M146.md): "a `vexel` CLI controlling the browser
 *   session through the companion (open thread, attach, insert prompt
 *   without sending)".
 *
 * The M65 protocol carries client→host requests only (the host never
 * pushes), so the executor POLLS the daemon's automation queue over the
 * session: `automation.pending` → claim the oldest request
 * (`automation.claim`) → execute it in the AI Mode page through the
 * content-script messaging → report through `automation.result`, which
 * settles the CLI's promise. The poller stays idle unless an AI-Mode tab
 * is open (the M11 activation gate) and the loop never throws into the
 * timer (a failed cycle logs and waits for the next tick).
 *
 * The module is chrome-agnostic by injection: tests drive fake session
 * ports, tab queries and content-script answers; background.ts binds the
 * real ones.
 */
import type { AutomationMethod } from '@vexel/core'

/** The session subset the executor needs (the protocol session shape). */
export interface AutomationSession {
  request(
    method: string,
    params?: unknown,
    opts?: { timeoutMs?: number }
  ): Promise<{
    ok: boolean
    value?: unknown
    error?: { message: string }
  }>
}

export interface ExecutorTab {
  id?: number
}

export interface AutomationExecutorDeps {
  session: AutomationSession
  /** Find the AI Mode tab (production: the M7 adapter's URL match). */
  findTab: () => Promise<ExecutorTab | null>
  /** Message the content script (production: chrome.tabs.sendMessage). */
  sendToTab(tabId: number, message: unknown): Promise<unknown>
  log?: (line: string) => void
  now?: () => number
}

export interface AutomationExecutor {
  /** One poll cycle: claim → execute → report. Returns what happened. */
  cycle(): Promise<'claimed' | 'idle' | 'no-tab' | 'error'>
  /** Start the polling loop; returns the stop function. */
  start(intervalMs?: number): () => void
}

/** The content-script message the executor sends (the adapter answers). */
export function automationTabMessage(action: {
  method: AutomationMethod
  params: Record<string, unknown>
  requestId: string
}): unknown {
  return { vexel: 'automation-execute', ...action }
}

export function createAutomationExecutor(deps: AutomationExecutorDeps): AutomationExecutor {
  let stopped = true
  const cycle = async (): Promise<'claimed' | 'idle' | 'no-tab' | 'error'> => {
    const pending = await deps.session.request('automation.pending')
    if (!pending.ok || !pending.value) return 'idle'
    const requests = (pending.value as { requests?: { id: string }[] }).requests ?? []
    const oldest = requests[0]
    if (oldest === undefined) return 'idle'
    const claimed = await deps.session.request('automation.claim', { id: oldest.id })
    if (!claimed.ok || !claimed.value) return 'error'
    const request = (
      claimed.value as {
        request?: { id: string; method: string; params: Record<string, unknown> } | null
      }
    ).request
    if (request === null || request === undefined) return 'idle'
    const tab = await deps.findTab()
    if (tab === null || tab.id === undefined) {
      await deps.session.request('automation.result', {
        id: request.id,
        ok: false,
        code: 'E_NO_TAB',
        detail: 'no AI Mode tab is open — open google.com (AI Mode) first',
      })
      return 'no-tab'
    }
    try {
      const answer = (await deps.sendToTab(
        tab.id,
        automationTabMessage({
          method: request.method as AutomationMethod,
          params: request.params,
          requestId: request.id,
        })
      )) as { ok?: boolean; detail?: string } | undefined
      await deps.session.request('automation.result', {
        id: request.id,
        ok: answer?.ok === true,
        ...(answer?.detail !== undefined ? { detail: answer.detail } : {}),
        ...(answer?.ok === true ? {} : { code: 'E_EXEC' }),
      })
      return 'claimed'
    } catch (err: unknown) {
      await deps.session
        .request('automation.result', {
          id: request.id,
          ok: false,
          code: 'E_EXEC',
          detail: err instanceof Error ? err.message : 'the page execution failed',
        })
        .catch(() => {})
      return 'error'
    }
  }
  return {
    cycle,
    start(intervalMs = 2_000) {
      if (!stopped) return () => undefined
      stopped = false
      const tick = (): void => {
        if (stopped) return
        void cycle()
          .then((what) => {
            if (what === 'error')
              deps.log?.('automation: a cycle failed — waiting for the next tick')
          })
          .catch(() => {})
      }
      tick()
      const timer = setInterval(tick, intervalMs)
      return () => {
        stopped = true
        clearInterval(timer)
      }
    },
  }
}
