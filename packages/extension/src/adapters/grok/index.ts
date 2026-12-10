/**
 * M160 (milestones/M160.md) — the Grok adapter.
 *
 *   "Adapters for 4 additional sites with minimal feature sets."
 *
 * Design (the M7 contract, shared with the other site adapters — see ADR
 * 0055): constructed over an injected Document (tests/examples/benches run
 * without chrome); every query records its anchor resolution into the M7
 * health ledger; the app renders every exchange as one thread item (user
 * message + response + the post-completion action row), so the M7
 * AdapterTurn shape maps INSIDE the container — the chatgpt container rule.
 * MINIMAL FEATURE SET (the M160 scope): composer, turns and code cards
 * only — the optional M41/M49 seams stay absent so the v2 capability
 * inference is honest. `isStreaming()` is the M9 derived signal
 * (quiescence OR stop affordance); `turnState` combines the completion
 * anchors, the adaptive quiescence window and the composer affordance
 * (decisions log debug-level). The registry picks this adapter for
 * grok.com pages; the M160 site-access ledger owns whether the module
 * ever BOOTS there ("New origins require explicit permission").
 */
import { createStreamStateTracker, type StreamStateTracker } from '../../features/stream-state.ts'
import type {
  AdapterAnchorReport,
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
import { GROK_ANCHORS as A } from './selectors.ts'

export interface GrokAdapterOptions {
  doc?: Document
  now?: () => number
  quiesceMs?: number
  /** M9 decision-log sink (the M5 logger in production; a spy in tests). */
  logger?: TurnStateDecisionLog
}

/**
 * URL-based grok detection (M160 task: the registry's host rule, pinned by
 * the loader-activation parity cases). Pure and exported for the example,
 * the bench and the registry. The app owns the grok.com host — the
 * x.com/grok surface is a different host with a different DOM (out of
 * scope, see the selector-table note) and subdomain lookalikes stay false.
 */
export function detectGrokFromUrl(href?: string): boolean {
  try {
    const raw = href ?? (typeof window !== 'undefined' ? (window.location?.href ?? '') : '')
    if (!raw) return false
    const host = new URL(raw).hostname
    return host === 'grok.com'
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

export function createGrokAdapter(opts?: GrokAdapterOptions): SiteAdapter {
  const doc: Document | undefined =
    opts?.doc ?? (typeof document !== 'undefined' ? document : undefined)
  const tracker: StreamStateTracker | null = doc
    ? createStreamStateTracker(doc, { now: opts?.now, quiesceMs: opts?.quiesceMs })
    : null
  const ledger = new Map<string, AdapterConfidence>()
  let detected = false

  function record(anchor: string, confidence: AdapterConfidence): AdapterConfidence {
    const previous = ledger.get(anchor)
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
   * The exchange sequence: every thread item hosting an answer body,
   * oldest first (a thread item without an answer side is not a turn).
   */
  function turnRoots(): HTMLElement[] {
    if (!doc) return []
    return Array.from(doc.querySelectorAll<HTMLElement>(A.turnRoot)).filter(
      (item) => item.querySelector(A.answerBody) !== null
    )
  }

  /** A following thread item proves the exchange finished (M7 rule). */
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
      const answer = root.querySelector<HTMLElement>(A.answerBody)
      record('turn.answer', answer ? 'primary' : 'missing')
      record('turn.root', 'primary')
      turns.push({
        root,
        user,
        answer: answer ?? (root as HTMLElement),
        complete: turnComplete(root),
      })
    }
    return turns
  }

  /** One body-subtree observer (childList), resolved from the doc's view. */
  function observeBody(cb: () => void): () => void {
    if (!doc || !doc.body) return () => undefined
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

  // ---- M9: turn-state machine -------------------------------------------
  // Priority order (milestones/M9.md): completion anchors are
  // authoritative, the adaptive quiescence window is the temporal signal,
  // the composer affordance is the structural corroboration. A false
  // `streaming` only delays finalization — safe by construction — and the
  // decision log records which signal fired so false positives are
  // diagnosable from the diagnostics bundle.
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
    logDecision('idle', 'quiesced+submit', kind())
    return 'idle'
  }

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
    id: 'grok',

    detect() {
      if (detectGrokFromUrl(currentHref())) {
        detected = true
        record('detect.url', 'primary')
        return true
      }
      // Structural probe: an exchange container or the composer present.
      const structural =
        !!doc &&
        (doc.querySelector(A.turnRoot) !== null ||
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
      // Locale-neutral: the submit hook inside the composer region, never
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
      return { adapter: 'grok', detected, score, anchors }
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
