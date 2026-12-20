/**
 * live-context-surface — the M100 nudge card (DOM half).
 *
 * M100 (milestones/M100.md): "UI nudge: N files changed since attached;
 * attach diffs or refresh." The card is ONE shadow-DOM host per page (the
 * prompt-lint-card discipline): the background live relay pushes
 * `vexel-live-nudge` messages into the AI-Mode tab, the controller
 * aggregates them through the pure model and renders the item rows, and
 * the actions compose through the core seam — "Attach diffs" plans the
 * per-path delta/refresh attachments and joins them to the composer draft
 * (the M96 no-send guardrail: nothing auto-sends), "Refresh" re-attaches
 * full content, "Mute thread" rides live.setMuted. Every copy rides
 * Lingui; every interactive element is a real labeled control.
 */
import { t } from '@lingui/core/macro'
import type { LiveNudge } from '@vexel/core'
import type { FeatureContext } from './host'
import { getActiveAdapter } from '../adapters/google-ai-mode/index.ts'
import { planAttachToDraft } from './command-attach.ts'
import { readComposerDraft, writeComposerDraft } from './prompt-rewrite-panel'
import {
  emptyLiveContextState,
  liveThreadKeyFromLocation,
  notifyLiveAttach,
  planAttachDiffs,
  planNudgeCard,
  planRefresh,
  planSubscribeParams,
  setLiveContextAttachSink,
  withAttachedVersions,
  withMuted,
  type LiveAttachChip,
  type LiveContextState,
  type NudgeCardPlan,
} from './live-context.ts'

/** The push message the background relay sends into AI-Mode tabs (M100). */
export interface LiveNudgeMessage {
  type: 'vexel-live-nudge'
  nudges: LiveNudge[]
}

export interface LiveContextDeps {
  /** The rpc client (fs.read for the fresh view, live.* for the registry). */
  rpc: FeatureContext['rpc']
  log: FeatureContext['log']
  /** The push listener seam (chrome.runtime.onMessage; injectable in tests). */
  onNudgeMessage(handler: (message: LiveNudgeMessage) => void): () => void
  /** The composer attach sink (the draft write, injectable in tests). */
  attachToComposer(payload: string): void
  /** The thread key source (injectable in tests). */
  threadKey(): string
  notify?: FeatureContext['ui']['notify']
}

interface LiveContextController {
  handleNudges(nudges: readonly LiveNudge[]): void
  closeCard(): void
  destroy(): void
  /** Seed the version cache from a real attach (the chip's press path). */
  seedVersions(items: ReadonlyArray<{ relPath: string; content: string }>): void
}

function openLiveRelaySession(deps: LiveContextDeps, state: LiveContextState): void {
  // The registry is daemon-persistent but a fresh page starts empty —
  // the attach press records versions, and the FIRST subscribe rides the
  // same press. A page that never attaches never subscribes (no noise).
  void (async () => {
    const params = planSubscribeParams(state)
    if (params.relPaths.length === 0) return
    const res = await deps.rpc('live.subscribe', params, { timeoutMs: 15_000 })
    if (!res.ok) deps.log.warn('live-context', 'subscribe failed: ' + res.error.message)
  })().catch(() => {})
}

/**
 * The controller: the ports, the state and the card, wired once per page.
 * The DOM test drives this with fake ports; initLiveContext binds the
 * real chrome seams.
 */
export function createLiveContextController(deps: LiveContextDeps): LiveContextController {
  let state: LiveContextState = emptyLiveContextState(deps.threadKey())
  let host: HTMLElement | null = null
  let shadow: ShadowRoot | null = null
  let plan: NudgeCardPlan | null = null

  function ensureCard(): HTMLElement | null {
    if (host !== null && host.isConnected) return host
    const g = globalThis as unknown as { document?: Document }
    const doc = g.document
    if (doc === undefined) return null
    host = doc.createElement('vexel-live-nudge')
    host.setAttribute('data-vexel-ui', 'true')
    host.setAttribute('data-vexel-live-nudge', 'true')
    shadow = host.attachShadow({ mode: 'open' })
    doc.body.append(host)
    return host
  }

  function render(): void {
    if (plan === null || plan.count === 0 || plan.muted) return closeCard()
    const root = ensureCard()
    if (root === null || shadow === null) return
    shadow.textContent = ''
    const style = document.createElement('style')
    style.textContent =
      ':host{all:initial}' +
      '.card{position:fixed;right:16px;bottom:16px;z-index:2147483646;width:min(320px,calc(100vw - 32px));' +
      'background:#fff;color:#202124;border:1px solid #dadce0;border-radius:12px;' +
      'box-shadow:0 8px 24px rgba(0,0,0,.18);font:13px/1.45 system-ui,sans-serif;padding:12px}' +
      'h2{margin:0 0 4px;font-size:13px;font-weight:600}' +
      '.sub{margin:0 0 8px;color:#5f6368;font-size:11px}' +
      'ul{list-style:none;margin:0 0 8px;padding:0;max-height:132px;overflow:auto}' +
      'li{padding:3px 0;border-top:1px solid #f1f3f4;font-family:ui-monospace,monospace;font-size:11px;' +
      'overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
      '.badge{display:inline-block;margin-inline-end:6px;padding:0 5px;border-radius:8px;background:#e8f0fe;' +
      'color:#1967d2;font-family:system-ui,sans-serif;font-size:10px}' +
      '.badge.removed{background:#fce8e6;color:#c5221f}' +
      '.row{display:flex;gap:6px;flex-wrap:wrap}' +
      'button{font:12px system-ui,sans-serif;border:1px solid #dadce0;background:#fff;color:#202124;' +
      'border-radius:6px;padding:4px 10px;cursor:pointer}' +
      'button:hover{background:#f8f9fa}'
    shadow.append(style)
    const card = document.createElement('div')
    card.className = 'card'
    card.setAttribute('role', 'status')

    const title = document.createElement('h2')
    title.setAttribute('data-vexel-live-count', String(plan.count))
    title.textContent = t`${plan.count} files changed since attached`
    card.append(title)

    const sub = document.createElement('p')
    sub.className = 'sub'
    sub.textContent = t`Attach diffs to send only what changed, or refresh the full content.`
    card.append(sub)

    const list = document.createElement('ul')
    for (const item of plan.items) {
      const li = document.createElement('li')
      li.setAttribute('data-vexel-live-item', item.relPath)
      const badge = document.createElement('span')
      badge.className = 'badge' + (item.kind === 'removed' ? ' removed' : '')
      badge.textContent = item.kind === 'removed' ? t`removed` : t`changed`
      li.append(badge)
      li.append(document.createTextNode(item.relPath))
      list.append(li)
    }
    card.append(list)

    const row = document.createElement('div')
    row.className = 'row'
    const mkButton = (
      label: string,
      attr: string,
      onClick: () => void,
      disabled: boolean
    ): HTMLButtonElement => {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.textContent = label
      btn.setAttribute(attr, 'true')
      btn.disabled = disabled
      btn.addEventListener('click', onClick)
      return btn
    }
    const hasAttachable = plan.items.some((item) => item.kind === 'changed')
    row.append(
      mkButton(
        t`Attach diffs`,
        'data-vexel-live-attach-btn',
        () => void runAttach('diffs'),
        !hasAttachable
      ),
      mkButton(
        t`Refresh`,
        'data-vexel-live-refresh-btn',
        () => void runAttach('refresh'),
        !hasAttachable
      ),
      mkButton(t`Mute thread`, 'data-vexel-live-mute-btn', () => void runMute(), false),
      mkButton(t`Dismiss`, 'data-vexel-live-dismiss-btn', () => closeCard(), false)
    )
    card.append(row)
    shadow.append(card)
  }

  function closeCard(): void {
    host?.remove()
    host = null
    shadow = null
  }

  async function fetchCurrent(
    paths: readonly string[]
  ): Promise<Record<string, { content: string }>> {
    const current: Record<string, { content: string }> = {}
    for (const relPath of paths) {
      const res = await deps.rpc('fs.read', { relPath }, { timeoutMs: 12_000 })
      if (res.ok) current[relPath] = { content: res.value.content }
      else deps.log.warn('live-context', 'fs.read failed for ' + relPath + ': ' + res.error.message)
    }
    return current
  }

  async function runAttach(mode: 'diffs' | 'refresh'): Promise<void> {
    if (plan === null || plan.count === 0) return
    const paths = plan.items.filter((item) => item.kind === 'changed').map((item) => item.relPath)
    const current = await fetchCurrent(paths)
    const action = mode === 'diffs' ? planAttachDiffs(state, current) : planRefresh(state, current)
    let attached = 0
    for (const item of action.items) {
      if (item.mode === 'skipped' || item.body === '') {
        deps.log.debug('live-context', item.relPath + ' skipped: ' + item.reason)
        continue
      }
      deps.attachToComposer(item.body)
      attached++
      // The daemon records the raw version hash — the conversation view
      // may be masked, so the hash stays daemon-side (the M100 attach).
      await deps.rpc(
        'live.attach',
        { threadKey: state.threadKey, relPath: item.relPath },
        { timeoutMs: 15_000 }
      )
    }
    state = action.nextState
    if (attached > 0) {
      deps.notify?.({
        kind: 'success',
        key: 'vexel-live-attach',
        title:
          t`Live context` + ' — ' + t`${String(attached)} attachment(s) composed into the draft`,
      })
    }
    closeCard()
  }

  async function runMute(): Promise<void> {
    const res = await deps.rpc(
      'live.setMuted',
      { threadKey: state.threadKey, muted: true },
      { timeoutMs: 15_000 }
    )
    if (res.ok) {
      state = withMuted(state, true)
      deps.log.debug('live-context', 'thread muted')
    } else {
      deps.log.warn('live-context', 'mute failed: ' + res.error.message)
    }
    closeCard()
  }

  function handleNudges(nudges: readonly LiveNudge[]): void {
    plan = planNudgeCard(state, nudges)
    render()
  }

  const offMessage = deps.onNudgeMessage((message) => {
    handleNudges(message.nudges)
  })
  const offKey = (): void => {
    const g = globalThis as unknown as { document?: Document }
    g.document?.removeEventListener('keydown', onKeyDown)
  }
  const onKeyDown = (event: Event): void => {
    const ke = event as KeyboardEvent
    if (ke.key === 'Escape' && host !== null) closeCard()
  }
  const g = globalThis as unknown as { document?: Document }
  g.document?.addEventListener('keydown', onKeyDown)

  return {
    handleNudges,
    closeCard,
    /** The version-cache seed (the dom test's attach-press stand-in). */
    seedVersions(items: ReadonlyArray<{ relPath: string; content: string }>): void {
      state = withAttachedVersions(state, items)
      openLiveRelaySession(deps, state)
    },
    destroy() {
      offMessage()
      offKey()
      setLiveContextAttachSink(null)
      closeCard()
    },
  }
}

/** Bind the real chrome seams around the controller (the feature init). */
export function initLiveContext(ctx: FeatureContext): () => void {
  const threadKey = liveThreadKeyFromLocation(globalThis.location)
  const chromeLike = globalThis as unknown as {
    chrome?: {
      runtime?: {
        onMessage?: {
          addListener(cb: (message: unknown) => void): void
          removeListener(cb: (message: unknown) => void): void
        }
      }
    }
  }

  const deps: LiveContextDeps = {
    rpc: ctx.rpc,
    log: ctx.log,
    threadKey: () => threadKey,
    onNudgeMessage(handler) {
      const listener = (message: unknown): void => {
        if (
          message !== null &&
          typeof message === 'object' &&
          (message as { type?: unknown }).type === 'vexel-live-nudge'
        ) {
          const nudges = (message as { nudges?: unknown }).nudges
          if (Array.isArray(nudges))
            handler({ type: 'vexel-live-nudge', nudges: nudges as LiveNudge[] })
        }
      }
      const onMessage = chromeLike.chrome?.runtime?.onMessage
      if (onMessage === undefined) {
        ctx.log.warn('live-context', 'runtime.onMessage unavailable — nudges cannot arrive')
        return () => {}
      }
      onMessage.addListener(listener)
      return () => onMessage.removeListener(listener)
    },
    attachToComposer(payload) {
      const adapter = getActiveAdapter() ?? undefined
      const draft = readComposerDraft(adapter)
      writeComposerDraft(adapter, planAttachToDraft(draft, payload))
    },
  }

  const controller = createLiveContextController(deps)

  // The attach press ties the registry to the thread and pack: the
  // palette's chip carries the workspace files, the cache seeds from the
  // exact content attached, and ONE subscribe + one attach per path ride
  // the wire (bounded like the route).
  setLiveContextAttachSink((chip: LiveAttachChip) => {
    const files = chip.files ?? []
    if (files.length === 0) return
    const relPaths = files.slice(0, 64)
    // The controller owns the state and opens the relay session (the
    // same path the dom test drives); the attach records ride the wire
    // per path, bounded like the subscribe.
    controller.seedVersions(
      relPaths.map((file) => ({ relPath: file.relPath, content: file.content }))
    )
    void (async () => {
      for (const file of relPaths) {
        const res = await deps.rpc(
          'live.attach',
          { threadKey, relPath: file.relPath },
          { timeoutMs: 15_000 }
        )
        if (!res.ok) ctx.log.warn('live-context', 'attach record failed: ' + res.error.message)
      }
    })().catch(() => {})
  })

  ctx.log.debug('live-context', 'nudge card armed for ' + threadKey)
  return () => controller.destroy()
}

// Re-export for the palette (one import site, the M6 lazy chunk seam).
export { notifyLiveAttach }
