/**
 * M157 (milestones/M157.md) — the ChatGPT adapter.
 *
 *   "Implement the adapter for chatgpt.com with supported features."
 *
 * Design (the M7 contract, shared with the google-ai-mode and gemini
 * adapters — see ADR 0055):
 * - PURE-ish module: the adapter is constructed over an injected Document
 *   (defaults to the global one) so DOM tests, examples and benches drive
 *   it without chrome.
 * - Every query records its anchor resolution into a health ledger; the
 *   health mirror (M5) and the canary (M8) read `health()`.
 * - Turn structure: the app renders every exchange as an <article> (user
 *   message + assistant message + the post-completion action row), so the
 *   M7 AdapterTurn shape (root + user + answer) maps directly; an
 *   article qualifies as a turn only when it hosts an assistant message.
 * - `isStreaming()` is the derived page-level signal of the M9 state
 *   machine (quiescence OR stop affordance) — no locale-dependent
 *   signals. The affordance signal is the app's own semantic stop/send
 *   hooks (the COUNT rule does not transfer: this composer permanently
 *   hosts extra tools).
 * - M9: `turnState(turn)` combines the completion anchors (authoritative:
 *   the action row or a following exchange), the adaptive mutation-
 *   quiescence window and the composer affordance; decisions log
 *   debug-level so false positives are diagnosable.
 * - M49: `responseModel()` serves the ordered block model with the
 *   chatgpt adapter id (provenance: chatgpt carries no page-side payload
 *   marker, so every block is honestly `reconstructed`).
 * - Registry: `createAdapterForPage()` (adapters/registry.ts) picks this
 *   adapter for chatgpt.com pages (and the legacy chat.openai.com
 *   redirect host); boot.ts registers it as the active adapter, and the
 *   M6 `when` predicates follow its detect().
 */
import { createStreamStateTracker, type StreamStateTracker } from '../../features/stream-state.ts'
import { buildFullResponseModel } from '../response-model.ts'
import type {
  AdapterAnchorReport,
  AdapterAttachment,
  AdapterCodeCard,
  AdapterConfidence,
  AdapterHealth,
  AdapterResult,
  AdapterTurn,
  ComposerAffordance,
  SiteAdapter,
  TurnState,
  TurnStateDecisionLog,
} from '../types.ts'
import { CHATGPT_ANCHORS as A } from './selectors.ts'

export interface ChatGptAdapterOptions {
  doc?: Document
  now?: () => number
  quiesceMs?: number
  /** M9 decision-log sink (the M5 logger in production; a spy in tests). */
  logger?: TurnStateDecisionLog
}

/**
 * URL-based chatgpt detection (M157 task: the registry's host rule,
 * pinned by the loader-activation parity cases). Pure and exported for
 * the example, the bench and the registry. The app owns the chatgpt.com
 * host plus the legacy chat.openai.com redirect host — subdomain
 * lookalikes (`chatgpt.example.com`) stay false.
 */
export function detectChatGptFromUrl(href?: string): boolean {
  try {
    const raw = href ?? (typeof window !== 'undefined' ? (window.location?.href ?? '') : '')
    if (!raw) return false
    const host = new URL(raw).hostname
    return host === 'chatgpt.com' || host === 'chat.openai.com'
  } catch {
    return false
  }
}

function currentHref(): string {
  if (typeof window === 'undefined') return ''
  return window.location?.href ?? ''
}

/** Best-confidence upgrade path for the health ledger (M7 rule, shared). */
const CONFIDENCE_RANK: Record<AdapterConfidence, number> = { missing: 0, fallback: 1, primary: 2 }

export function createChatGptAdapter(opts?: ChatGptAdapterOptions): SiteAdapter {
  const doc: Document | undefined =
    opts?.doc ?? (typeof document !== 'undefined' ? document : undefined)
  const tracker: StreamStateTracker | null = doc
    ? createStreamStateTracker(doc, { now: opts?.now, quiesceMs: opts?.quiesceMs })
    : null
  const ledger = new Map<string, AdapterConfidence>()
  let detected = false

  function record(anchor: string, confidence: AdapterConfidence): AdapterConfidence {
    const previous = ledger.get(anchor)
    // Never downgrade the report within one anchor: a stale miss from an
    // earlier frame must not hide a later resolution (the M7 ledger rule
    // shared with the other site adapters).
    if (previous === undefined || CONFIDENCE_RANK[confidence] > CONFIDENCE_RANK[previous]) {
      ledger.set(anchor, confidence)
    } else if (confidence === 'missing' && previous !== 'missing') {
      ledger.set(anchor, confidence)
    }
    return confidence
  }

  function resolve<T extends Element>(
    anchor: string,
    find: () => T | null | undefined,
    fallback?: () => T | null | undefined
  ): AdapterResult<T> {
    const direct = find()
    if (direct) {
      record(anchor, 'primary')
      return { value: direct, confidence: 'primary', via: anchor }
    }
    const alt = fallback?.()
    if (alt) {
      record(anchor, 'fallback')
      return { value: alt, confidence: 'fallback', via: anchor + '.fallback' }
    }
    record(anchor, 'missing')
    return { value: null, confidence: 'missing', via: anchor }
  }

  function composerRegion(): HTMLElement | null {
    if (!doc) return null
    return doc.querySelector<HTMLElement>(A.composerRegion)
  }

  /**
   * The exchange sequence: every article hosting an assistant message,
   * oldest first (an article without an assistant side is not a turn).
   */
  function turnRoots(): HTMLElement[] {
    if (!doc) return []
    return Array.from(doc.querySelectorAll<HTMLElement>(A.turnRoot)).filter(
      (article) => article.querySelector(A.answerMessage) !== null
    )
  }

  /** A following exchange element proves the response finished (M7 rule). */
  function followingTurnExists(root: HTMLElement): boolean {
    let node: Element | null = root.nextElementSibling
    while (node) {
      if (node.matches(A.followingTurn)) return true
      node = node.nextElementSibling
    }
    return false
  }

  function turnComplete(root: HTMLElement): boolean {
    // The post-completion action row is the authoritative per-turn stamp;
    // a following exchange proves completion even while the row is
    // missing.
    if (root.querySelector(A.completeActions) !== null) return true
    return followingTurnExists(root)
  }

  function collectTurns(): AdapterTurn[] {
    const turns: AdapterTurn[] = []
    for (const root of turnRoots()) {
      const user = root.querySelector<HTMLElement>(A.userMessage)
      record('turn.user', user ? 'primary' : 'missing')
      // The answer handle is the CONTENT subtree (.markdown), not the
      // whole message element — the M49 block walker reads the answer's
      // CHILDREN (prose + one node per code card), so a wrapper holding
      // every card would collapse the thread into a single code block.
      const message = root.querySelector<HTMLElement>(A.answerMessage)
      const answer =
        (message?.querySelector<HTMLElement>(A.answerBody) as HTMLElement | null) ?? message
      record('turn.answer', answer ? 'primary' : 'missing')
      record('turn.root', 'primary')
      turns.push({ root, user, answer, complete: turnComplete(root) })
    }
    return turns
  }

  /** One body-subtree observer (childList), resolved from the doc's view. */
  function observeBody(cb: () => void): () => void {
    if (!doc || !doc.body) return () => undefined
    // Resolve the observer from the DOCUMENT'S view (browser: window ===
    // doc.defaultView; linkedom: each parsed document carries its own
    // observer class — the global may be a different instance).
    const view = doc.defaultView
    const ObserverCtor =
      typeof MutationObserver !== 'undefined'
        ? MutationObserver
        : (view as unknown as { MutationObserver?: typeof MutationObserver } | null)
            ?.MutationObserver
    if (!ObserverCtor) return () => undefined
    const observer = new ObserverCtor(() => cb())
    observer.observe(doc.body, { childList: true, subtree: true })
    return () => observer.disconnect()
  }

  function collectAttachments(): AdapterAttachment[] {
    const scope = composerRegion()
    if (!scope) return []
    const items: AdapterAttachment[] = []
    const chips = Array.from(scope.querySelectorAll<HTMLElement>(A.composerAttachmentChips))
    for (const root of chips) {
      // The LAST control in the chip row is the remove affordance (the
      // composer corpus shape; modeled — the canary owns the refresh).
      const controls = Array.from(root.querySelectorAll<HTMLElement>(A.attachmentRemoveControl))
      const removeControl = controls[controls.length - 1] ?? null
      const name =
        root.getAttribute('title') ??
        root.getAttribute('aria-label') ??
        ((root.textContent ?? '').trim() || null)
      items.push({ root, name, file: null, removeControl })
    }
    record('composer.attachments', chips.length > 0 ? 'fallback' : 'missing')
    for (const input of Array.from(scope.querySelectorAll<HTMLInputElement>(A.composerFileInput))) {
      if (input.disabled) continue
      for (const file of Array.from(input.files ?? [])) {
        items.push({ root: input, name: file.name, file, removeControl: null })
      }
    }
    return items
  }

  function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms))
  }

  // ---- M9: turn-state machine -------------------------------------------
  // Priority order (milestones/M9.md): completion anchors are
  // authoritative, the adaptive quiescence window is the temporal signal,
  // the composer affordance is the structural corroboration. A false
  // `streaming` only delays finalization — safe by construction — and the
  // decision log records which signal fired so false positives are
  // diagnosable from the diagnostics bundle. The affordance signal is the
  // app's own stop/send hooks (see the selector table: the COUNT rule
  // does not transfer to a composer with permanent extra tools).
  function decideAffordance(): AdapterResult<ComposerAffordance> {
    const region = composerRegion()
    if (!region) {
      record('composer.affordance', 'missing')
      return { value: 'unknown', confidence: 'missing', via: 'composer.affordance' }
    }
    let value: ComposerAffordance
    if (region.querySelector(A.composerStop) !== null) {
      value = 'stop'
    } else if (region.querySelector(A.composerSend) !== null) {
      value = 'send'
    } else {
      value = 'unknown'
    }
    record('composer.affordance', value === 'unknown' ? 'missing' : 'primary')
    return {
      value,
      confidence: value === 'unknown' ? 'missing' : 'primary',
      via: 'composer.affordance',
    }
  }

  function logDecision(state: TurnState, reason: string, affordance: ComposerAffordance): void {
    opts?.logger?.debug('adapter.turn-state', 'decision', {
      state,
      reason,
      affordance,
      windowMs: tracker?.windowMs() ?? null,
    })
  }

  function computeTurnState(turn: AdapterTurn): TurnState {
    const kind = (): ComposerAffordance => decideAffordance().value ?? 'unknown'
    if (turnComplete(turn.root)) {
      logDecision('complete', 'complete-anchor', kind())
      return 'complete'
    }
    const affordance = decideAffordance()
    if (tracker?.isStreaming() ?? false) {
      logDecision('streaming', 'quiescence', affordance.value ?? 'unknown')
      return 'streaming'
    }
    if (affordance.value === 'stop') {
      logDecision('streaming', 'affordance-only', affordance.value ?? 'unknown')
      return 'streaming'
    }
    logDecision('idle', 'quiesced+send', kind())
    return 'idle'
  }

  // `turn:complete` delivery: per-root last state; a turn re-entering
  // completion (re-streamed, re-stamped) fires again.
  let lastComplete = new WeakMap<HTMLElement, boolean>()
  let completeObserverUnsub: (() => void) | null = null
  const completeSubscribers = new Set<(turn: AdapterTurn) => void>()

  function evaluateCompletions(): void {
    if (completeSubscribers.size === 0) return
    for (const turn of collectTurns()) {
      const previous = lastComplete.get(turn.root) ?? false
      lastComplete.set(turn.root, turn.complete)
      if (turn.complete && !previous) {
        for (const cb of completeSubscribers) cb(turn)
      }
    }
  }

  const adapter: SiteAdapter = {
    id: 'chatgpt',

    detect() {
      if (detectChatGptFromUrl(currentHref())) {
        detected = true
        record('detect.url', 'primary')
        return true
      }
      // Structural probe: the exchange sequence or the composer present.
      const structural =
        !!doc &&
        (doc.querySelector(A.answerMessage) !== null ||
          doc.querySelector(A.composerEditable) !== null ||
          (doc.querySelector(A.composerRegion) !== null &&
            doc.querySelector(A.genericEditable) !== null))
      detected = structural
      record('detect.url', structural ? 'fallback' : 'missing')
      return structural
    },

    composer() {
      if (!doc) return { value: null, confidence: 'missing', via: 'composer.plate' }
      return resolve(
        'composer.plate',
        () => doc.querySelector<HTMLElement>(A.composerEditable),
        () => composerRegion()?.querySelector<HTMLElement>(A.genericEditable) ?? null
      )
    },

    submitButton() {
      if (!doc) return { value: null, confidence: 'missing', via: 'submit.button' }
      // Locale-neutral: the send hook inside the composer region, never
      // matched by aria-label text (M7 design note).
      return resolve(
        'submit.button',
        () => composerRegion()?.querySelector<HTMLElement>(A.composerSend) ?? null,
        () => composerRegion()?.querySelector<HTMLElement>('button, [role="button"]') ?? null
      )
    },

    turns() {
      return collectTurns()
    },

    codeCards(rootScope?: ParentNode) {
      if (!doc && !rootScope) return []
      const scope = rootScope ?? doc
      if (!scope) return []
      const cards: AdapterCodeCard[] = []
      for (const code of Array.from(scope.querySelectorAll<HTMLElement>(A.codeBlock))) {
        const pre = code.closest('pre')
        const container =
          (pre?.closest<HTMLElement>(A.codeCardContainer) as HTMLElement | null) ??
          pre?.parentElement?.parentElement ??
          pre?.parentElement ??
          null
        record('code.card', 'primary')
        cards.push({
          root: container,
          pre: pre as HTMLPreElement | null,
          code,
          lang:
            Array.from(code.classList)
              .find((c) => c.startsWith('language-'))
              ?.slice(9) ?? null,
        })
      }
      return cards
    },

    isStreaming() {
      // Derived page-level signal (M9): quiescence OR the stop affordance.
      return (tracker?.isStreaming() ?? false) || decideAffordance().value === 'stop'
    },

    markActivity() {
      tracker?.markActivity()
      // Activity frames are evaluation points for `turn:complete` delivery.
      evaluateCompletions()
    },

    turnState(turn: AdapterTurn): TurnState {
      return computeTurnState(turn)
    },

    composerAffordance(): AdapterResult<ComposerAffordance> {
      return decideAffordance()
    },

    onTurnComplete(cb: (turn: AdapterTurn) => void): () => void {
      completeSubscribers.add(cb)
      if (!completeObserverUnsub) completeObserverUnsub = observeBody(evaluateCompletions)
      return () => {
        completeSubscribers.delete(cb)
        if (completeSubscribers.size === 0 && completeObserverUnsub) {
          completeObserverUnsub()
          completeObserverUnsub = null
        }
      }
    },

    scrollRoot() {
      const root = (doc?.scrollingElement as HTMLElement | null) ?? doc?.documentElement ?? null
      if (root) {
        record('scroll.root', 'primary')
        return { value: root, confidence: 'primary', via: 'scroll.root' }
      }
      record('scroll.root', 'missing')
      return { value: null, confidence: 'missing', via: 'scroll.root' }
    },

    onTurnsChanged(cb: () => void): () => void {
      return observeBody(cb)
    },

    health(): AdapterHealth {
      const anchors: AdapterAnchorReport[] = Array.from(ledger, ([anchor, confidence]) => ({
        anchor,
        resolved: confidence !== 'missing',
        confidence,
      }))
      const resolved = anchors.filter((a) => a.resolved).length
      const score = anchors.length > 0 ? resolved / anchors.length : detected ? 1 : 0
      return { adapter: 'chatgpt', detected, score, anchors }
    },

    attachments(): AdapterAttachment[] {
      return collectAttachments()
    },

    // M49 (milestones/M49.md): the ResponseModel seam — features consume
    // ordered blocks (heading/text/list/table/citation/code) with
    // provenance flags instead of walking the DOM themselves. Built fresh
    // over the current turns (lightweight handles, no caching — the M7
    // design note); chatgpt carries no page-side payload carrier, so every
    // block is honestly `reconstructed`.
    responseModel() {
      return buildFullResponseModel(collectTurns(), 'chatgpt')
    },

    async removeAttachment(attachment: AdapterAttachment): Promise<boolean> {
      const control = attachment.removeControl
      if (!control) return false
      // The risk mitigation (M41.md): "simulate user click on host remove
      // control via adapter, verify." A click that does not remove the
      // chip resolves false — never a hopeful true.
      ;(control as HTMLElement).click()
      for (let waited = 0; waited < 500; waited += 50) {
        if (!attachment.root.isConnected) {
          record('composer.attachment-remove', 'primary')
          return true
        }
        await sleep(50)
      }
      record('composer.attachment-remove', 'missing')
      return false
    },

    dispose() {
      tracker?.dispose()
      ledger.clear()
      detected = false
      lastComplete = new WeakMap()
      if (completeObserverUnsub) {
        completeObserverUnsub()
        completeObserverUnsub = null
      }
      completeSubscribers.clear()
    },
  }

  return adapter
}
