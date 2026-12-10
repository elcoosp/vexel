/**
 * M156 (milestones/M156.md) — the Gemini web app adapter.
 *
 *   "Implement the adapter for gemini.google.com with feature coverage per
 *    capability matrix."
 *
 * Design (the M7 contract, shared with the google-ai-mode adapter):
 * - PURE-ish module: the adapter is constructed over an injected Document
 *   (defaults to the global one) so DOM tests, examples and benches drive
 *   it without chrome.
 * - Every query records its anchor resolution into a health ledger; the
 *   health mirror (M5) and the canary (M8) read `health()`.
 * - Turn pairing: gemini renders the exchange as a `user-query` /
 *   `model-response` sibling sequence — the adapter walks the responses
 *   and pairs each one with the preceding user query, so the AdapterTurn
 *   shape (root + user + answer) holds without a page-side wrapper.
 * - `isStreaming()` is the derived page-level signal of the M9 state
 *   machine (quiescence OR stop affordance) — no locale-dependent signals.
 * - M9: `turnState(turn)` combines the completion anchors (authoritative:
 *   the post-completion actions row or a following turn), the adaptive
 *   mutation-quiescence window and the composer's stop/send affordance
 *   (role + position, never label text); decisions log debug-level so
 *   false positives are diagnosable.
 * - M49: `responseModel()` serves the ordered block model with the gemini
 *   adapter id (provenance: gemini carries no page-side payload marker, so
 *   every block is honestly `reconstructed`).
 * - Registry: `createAdapterForPage()` (adapters/registry.ts) picks this
 *   adapter for gemini.google.com pages; boot.ts registers it as the
 *   active adapter, and the M6 `when` predicates follow its detect().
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
import { GEMINI_ANCHORS as A } from './selectors.ts'

export interface GeminiAdapterOptions {
  doc?: Document
  now?: () => number
  quiesceMs?: number
  /** M9 decision-log sink (the M5 logger in production; a spy in tests). */
  logger?: TurnStateDecisionLog
}

/**
 * URL-based gemini detection (M156 task: the registry's host rule, pinned
 * by the loader-activation parity cases). Pure and exported for the
 * example, the bench and the registry. The app owns the whole
 * gemini.google.com host (the account-path form `/u/<n>/…` included) —
 * subdomain lookalikes (`business.gemini.example.com`) stay false.
 */
export function detectGeminiFromUrl(href?: string): boolean {
  try {
    const raw = href ?? (typeof window !== 'undefined' ? (window.location?.href ?? '') : '')
    if (!raw) return false
    return new URL(raw).hostname === 'gemini.google.com'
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

export function createGeminiAdapter(opts?: GeminiAdapterOptions): SiteAdapter {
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
    // shared with the google-ai-mode adapter).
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

  /** The exchange sequence: every response shell, oldest first. */
  function responseRoots(): HTMLElement[] {
    if (!doc) return []
    return Array.from(doc.querySelectorAll<HTMLElement>(A.turnRoot))
  }

  /**
   * The prompt paired with a response: the closest `user-query` in
   * document order BEFORE the response (the previous sibling in the
   * exchange sequence, skipping non-turn decoration between them).
   */
  function pairedUserQuery(root: HTMLElement): HTMLElement | null {
    let node: Element | null = root.previousElementSibling
    while (node) {
      if (node.matches(A.turnUser)) return node as HTMLElement
      node = node.previousElementSibling
    }
    return null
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
    // The post-completion actions row is the authoritative per-turn stamp;
    // a following turn proves completion even while the row is missing.
    if (root.querySelector(A.completeFooter) !== null) return true
    return followingTurnExists(root)
  }

  function collectTurns(): AdapterTurn[] {
    const turns: AdapterTurn[] = []
    for (const root of responseRoots()) {
      const user = pairedUserQuery(root)
      record('turn.user', user ? 'primary' : 'missing')
      const answer = root.querySelector<HTMLElement>(A.answerBody)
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
  // diagnosable from the diagnostics bundle.
  function decideAffordance(): AdapterResult<ComposerAffordance> {
    const region = composerRegion()
    if (!region) {
      record('composer.affordance', 'missing')
      return { value: 'unknown', confidence: 'missing', via: 'composer.affordance' }
    }
    // ROLE AND POSITION only: the count of the region's action buttons. The
    // idle shape is exactly one (send); the transient stop control makes
    // two. Labels are never read (M7 locale-neutral rule).
    const buttons = region.querySelectorAll(A.composerActionButtons)
    const value: ComposerAffordance =
      buttons.length > 1 ? 'stop' : buttons.length === 1 ? 'send' : 'unknown'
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
    id: 'gemini',

    detect() {
      if (detectGeminiFromUrl(currentHref())) {
        detected = true
        record('detect.url', 'primary')
        return true
      }
      // Structural probe: the exchange sequence or the composer present.
      const structural =
        !!doc &&
        (doc.querySelector(A.turnRoot) !== null ||
          doc.querySelector(A.composerPlate) !== null ||
          (doc.querySelector(A.composerRegion) !== null &&
            doc.querySelector(A.composerEditable) !== null))
      detected = structural
      record('detect.url', structural ? 'fallback' : 'missing')
      return structural
    },

    composer() {
      if (!doc) return { value: null, confidence: 'missing', via: 'composer.plate' }
      return resolve(
        'composer.plate',
        () => {
          const plate = doc.querySelector<HTMLElement>(A.composerPlate)
          if (!plate) return null
          return plate.querySelector<HTMLElement>(A.composerEditable)
        },
        () => doc.querySelector<HTMLElement>(A.composerEditable)
      )
    },

    submitButton() {
      if (!doc) return { value: null, confidence: 'missing', via: 'submit.button' }
      // Locale-neutral: a button inside the composer region, never matched
      // by aria-label text (M7 design note).
      return resolve(
        'submit.button',
        () => composerRegion()?.querySelector<HTMLElement>(A.composerActionButtons) ?? null,
        () => doc.querySelector<HTMLElement>(A.composerActionButtons)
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
      return { adapter: 'gemini', detected, score, anchors }
    },

    attachments(): AdapterAttachment[] {
      return collectAttachments()
    },

    // M49 (milestones/M49.md): the ResponseModel seam — features consume
    // ordered blocks (heading/text/list/table/citation/code) with
    // provenance flags instead of walking the DOM themselves. Built fresh
    // over the current turns (lightweight handles, no caching — the M7
    // design note); gemini carries no page-side payload carrier, so every
    // block is honestly `reconstructed`.
    responseModel() {
      return buildFullResponseModel(collectTurns(), 'gemini')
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
