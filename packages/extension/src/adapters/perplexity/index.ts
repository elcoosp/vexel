/**
 * M159 (milestones/M159.md) — the Perplexity adapter.
 *
 *   "Implement the adapter for perplexity.ai with supported features,
 *    emphasizing citations."
 *
 * Design (the M7 contract, shared with the google-ai-mode, gemini,
 * chatgpt and claude adapters — see ADR 0055):
 * - PURE-ish module: the adapter is constructed over an injected Document
 *   (defaults to the global one) so DOM tests, examples and benches drive
 *   it without chrome.
 * - Every query records its anchor resolution into a health ledger; the
 *   health mirror (M5) and the canary (M8) read `health()`.
 * - Turn structure: the app renders every exchange as one thread item
 *   (query + answer + the post-completion action row), so the M7
 *   AdapterTurn shape (root + user + answer) maps INSIDE the container —
 *   the chatgpt container rule, mirrored (claude is the flat-sibling
 *   variant, gemini the pair-walk variant).
 * - Citations (the M159 emphasis): the answer body hosts the sources tray
 *   as a semantic list with links; the shared M49 block walker classifies
 *   exactly that shape as ordered citation blocks (text + href), which is
 *   the payload the M121 citations panel consumes. The adapter resolves
 *   the answer body (and records the tray anchor per turn) — no
 *   citation-specific walk of its own.
 * - `isStreaming()` is the derived page-level signal of the M9 state
 *   machine (quiescence OR stop affordance) — no locale-dependent
 *   signals. The affordance signal is the app's own semantic stop/submit
 *   hooks (the COUNT rule does not transfer: this composer can host
 *   extra tools).
 * - M9: `turnState(turn)` combines the completion anchors (authoritative:
 *   the per-item action row or a following item), the adaptive
 *   mutation-quiescence window and the composer affordance; decisions log
 *   debug-level so false positives are diagnosable.
 * - M49: `responseModel()` serves the ordered block model with the
 *   perplexity adapter id (provenance: perplexity carries no page-side
 *   payload marker, so every block is honestly `reconstructed`).
 * - Registry: `createAdapterForPage()` (adapters/registry.ts) picks this
 *   adapter for perplexity.ai pages; boot.ts registers it as the active
 *   adapter, and the M6 `when` predicates follow its detect().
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
import { PERPLEXITY_ANCHORS as A } from './selectors.ts'

export interface PerplexityAdapterOptions {
  doc?: Document
  now?: () => number
  quiesceMs?: number
  /** M9 decision-log sink (the M5 logger in production; a spy in tests). */
  logger?: TurnStateDecisionLog
}

/**
 * URL-based perplexity detection (M159 task: the registry's host rule,
 * pinned by the loader-activation parity cases). Pure and exported for
 * the example, the bench and the registry. The app owns the perplexity.ai
 * host — subdomain lookalikes (`perplexity.example.com`) stay false.
 */
export function detectPerplexityFromUrl(href?: string): boolean {
  try {
    const raw = href ?? (typeof window !== 'undefined' ? (window.location?.href ?? '') : '')
    if (!raw) return false
    const host = new URL(raw).hostname
    return host === 'perplexity.ai'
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

export function createPerplexityAdapter(opts?: PerplexityAdapterOptions): SiteAdapter {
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
      const user = root.querySelector<HTMLElement>(A.turnUser)
      record('turn.user', user ? 'primary' : 'missing')
      const answer = root.querySelector<HTMLElement>(A.answerBody)
      record('turn.answer', answer ? 'primary' : 'missing')
      record('turn.root', 'primary')
      // The M159 citation seam: the sources tray lives INSIDE the answer
      // body as a semantic list with links — record its resolution so the
      // ledger (the M5 diagnostics + M8 canary payload) shows the
      // citation shape per thread, and the M121 panel's input is
      // diagnosable when a drift removes the tray.
      record('answer.citations', answer?.querySelector(A.citationSources) ? 'primary' : 'missing')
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
  // app's own stop/submit hooks (see the selector table: the COUNT rule
  // does not transfer to a composer with extra tools).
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
    id: 'perplexity',

    detect() {
      if (detectPerplexityFromUrl(currentHref())) {
        detected = true
        record('detect.url', 'primary')
        return true
      }
      // Structural probe: a thread item or the composer present.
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
      return { adapter: 'perplexity', detected, score, anchors }
    },

    attachments(): AdapterAttachment[] {
      return collectAttachments()
    },

    // M49 (milestones/M49.md): the ResponseModel seam — features consume
    // ordered blocks (heading/text/list/table/citation/code) with
    // provenance flags instead of walking the DOM themselves. Built fresh
    // over the current turns (lightweight handles, no caching — the M7
    // design note); perplexity carries no page-side payload carrier, so
    // every block is honestly `reconstructed`. The M159 citation emphasis
    // rides the shared walker's list-with-links rule: the sources tray
    // inside the answer body yields ordered citation blocks (text + href)
    // — the payload the M121 citations panel consumes.
    responseModel() {
      return buildFullResponseModel(collectTurns(), 'perplexity')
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
