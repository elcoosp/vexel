/**
 * M7 (milestones/M7.md) — the GoogleAiModeAdapter implementation.
 *
 *   "Introduce an adapter interface that is the only code allowed to know
 *   Google AI Mode's DOM — composer, turns, user prompts, answer bodies,
 *   code cards, streaming state, scroll container — implemented with
 *   semantic, ARIA and attribute anchors and with graceful degradation and
 *   health reporting."
 *
 * Design:
 * - PURE-ish module: the adapter is constructed over an injected Document
 *   (defaults to the global one) so DOM tests drive it without chrome.
 * - Every query records its anchor resolution into a health ledger; the
 *   health mirror (M5) and the canary (M8) read `health()`.
 * - `isStreaming()` is the derived page-level signal of the M9 state
 *   machine (quiescence OR stop affordance) — no locale-dependent signals.
 * - M9 (milestones/M9.md): `turnState(turn)` combines the completion
 *   anchors (authoritative), the adaptive mutation-quiescence window
 *   (250–600 ms), the composer's stop/send affordance (role + position,
 *   never label text) and the page's network-activity signal ("network
 *   idle from the observer hub", the injected `networkIdle` accessor boot
 *   wires from the hub); `onTurnComplete(cb)` delivers the `turn:complete`
 *   event; every decision is logged debug-level (scope `adapter.turn-state`)
 *   so false positives are diagnosable from the diagnostics bundle.
 * - A module-level active adapter (the same singleton pattern as the
 *   settings controller and the storage stores) lets features consume the
 *   adapter primitives without re-plumbing every init signature:
 *   `setActiveAdapter()` in content.ts, `getActiveAdapter()` in features.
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
// The factory resolves the EFFECTIVE anchor table (bundled + the M188
// drift hot-patch) per creation; AI_MODE_ANCHORS itself is re-exported
// below for the M8 fixture derivation, which always reads the bundled
// source of truth.
import { resolveAiModeAnchors, type AiModeAnchors } from './selectors.ts'

export interface GoogleAiModeAdapterOptions {
  doc?: Document
  now?: () => number
  quiesceMs?: number
  /** M9 decision-log sink (the M5 logger in production; a spy in tests). */
  logger?: TurnStateDecisionLog
  /**
   * M9 — "network idle from the observer hub": the accessor boot wires from
   * the observer hub's `networkIdle()` (the shared page tracker behind it).
   * Absent → the signal abstains and the three-signal classification stands.
   */
  networkIdle?: () => boolean
  /**
   * M188: explicit anchor overrides for this instance (the drill path in
   * tests). Production hot-patching rides the module-level overrides the
   * drift channel manager installs; absent overrides = bundled table.
   */
  anchorOverrides?: Readonly<Record<string, string>>
}

/**
 * URL-based AI Mode detection (M7 task: "Add AI-Mode detection (`udm=50`,
 * `atvm`, structural probe)"). Pure and exported for the example, the bench
 * and the feature `when` predicates. Same rule as the preview cache key
 * (BUG-21): `/search` + `udm=50` or `atvm=1`.
 */
export function detectAiModeFromUrl(href?: string): boolean {
  try {
    const raw = href ?? (typeof window !== 'undefined' ? (window.location?.href ?? '') : '')
    if (!raw) return false
    const url = new URL(raw)
    if (!url.pathname.startsWith('/search')) return false
    return url.searchParams.get('udm') === '50' || url.searchParams.get('atvm') === '1'
  } catch {
    return false
  }
}

function currentHref(): string {
  if (typeof window === 'undefined') return ''
  return window.location?.href ?? ''
}

/** Best-confidence upgrade path for the health ledger. */
const CONFIDENCE_RANK: Record<AdapterConfidence, number> = { missing: 0, fallback: 1, primary: 2 }

export function createGoogleAiModeAdapter(opts?: GoogleAiModeAdapterOptions): SiteAdapter {
  // M188: the effective anchor table — bundled + drift hot-patch.
  const A: AiModeAnchors = resolveAiModeAnchors(opts?.anchorOverrides)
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
    // earlier frame must not hide a later resolution (and vice versa the
    // newest miss after a resolution is still reported — last attempt wins
    // unless the new one is strictly better).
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

  function editableCandidates(): HTMLElement[] {
    if (!doc) return []
    return Array.from(doc.querySelectorAll<HTMLElement>(A.composerEditable)).filter(
      (el) => el.offsetParent !== null || el.tagName === 'TEXTAREA'
    )
  }

  function turnComplete(root: HTMLElement): boolean {
    if (root.getAttribute(A.completeAttr) === 'true') return true
    // A following response marker proves the turn finished even while
    // `data-complete` has not been stamped yet (code-repair's rule).
    return Boolean(root.parentElement?.querySelector(A.followingResponse))
  }

  function collectTurns(): AdapterTurn[] {
    if (!doc) return []
    const roots = Array.from(
      doc.querySelectorAll<HTMLElement>(`${A.turnRoot}, ${A.turnRootFallback}`)
    )
    const seen = new Set<HTMLElement>()
    const turns: AdapterTurn[] = []
    for (const root of roots) {
      if (seen.has(root)) continue
      seen.add(root)
      const user = root.querySelector<HTMLElement>(A.userPromptExtended)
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

  // ---- M41: composer attachments -----------------------------------------
  // "Adapter API to list composer attachments and remove them." The tray
  // scope follows the M39 paste rules: the plate's FORM is the scope (a
  // page-level Lens input is unreachable by construction); chips are
  // role=listitem rows inside it, names are READ as data only.
  function composerAttachmentScope(): ParentNode | null {
    if (!doc) return null
    const plate = doc.querySelector<HTMLElement>(A.composerPlateSelector)
    if (plate) return plate.closest('form') ?? plate
    return doc.querySelector(A.searchForm)
  }

  function collectAttachments(): AdapterAttachment[] {
    const scope = composerAttachmentScope()
    if (!scope) return []
    const items: AdapterAttachment[] = []
    const chips = Array.from(scope.querySelectorAll<HTMLElement>(A.composerAttachmentChips))
    for (const root of chips) {
      // The LAST control in the chip row is the remove affordance (the
      // composer corpus shape; verified by the bounded removal window).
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
  // the composer affordance is the structural corroboration and the
  // network tracker is the last word before idle (the DOM quiesced but the
  // page's network is still in flight). A false `streaming` only delays
  // finalization — safe by construction — and the decision log records
  // which signal fired so false positives are diagnosable from the
  // diagnostics bundle.
  function decideAffordance(): AdapterResult<ComposerAffordance> {
    if (!doc) return { value: 'unknown', confidence: 'missing', via: 'composer.affordance' }
    const plate =
      doc.querySelector<HTMLElement>(A.composerPlate) ??
      doc.querySelector<HTMLElement>(A.composerPlateAlt)
    if (!plate) {
      record('composer.affordance', 'missing')
      return { value: 'unknown', confidence: 'missing', via: 'composer.affordance' }
    }
    // ROLE AND POSITION only: the count of the plate's action buttons. The
    // idle shape is exactly one (send); the transient stop control makes
    // two. Labels are never read (M7 locale-neutral rule).
    const buttons = plate.querySelectorAll(A.composerActionButtons)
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
    // M9, the fourth combined signal — "network idle from the observer
    // hub": the DOM quiesced and the composer shows send, but the page's
    // network is still in flight (the model pauses between chunks). The
    // accessor is injected (boot wires the hub's); absent → abstain.
    if (opts?.networkIdle && !opts.networkIdle()) {
      logDecision('streaming', 'network-busy', affordance.value ?? 'unknown')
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
    id: 'google-ai-mode',

    detect() {
      if (detectAiModeFromUrl(currentHref())) {
        detected = true
        record('detect.url', 'primary')
        return true
      }
      // Structural probe: any AI Mode anchor present.
      const structural =
        !!doc &&
        (doc.querySelector(A.turnRoot) !== null ||
          doc.querySelector(A.composerPlateSelector) !== null ||
          (doc.querySelector(A.searchForm) !== null && editableCandidates().length > 0))
      detected = structural
      record('detect.url', structural ? 'fallback' : 'missing')
      return structural
    },

    composer() {
      if (!doc) return { value: null, confidence: 'missing', via: 'composer.plate' }
      return resolve(
        'composer.plate',
        () => {
          const plate = doc.querySelector<HTMLElement>(A.composerPlateSelector)
          if (!plate) return null
          return (
            plate.querySelector<HTMLElement>(A.composerEditable) ??
            (plate.closest(A.genericEditable) as HTMLElement | null)
          )
        },
        () => {
          // Generic semantic path: the composer form's first editable.
          const form = doc.querySelector<HTMLElement>(A.searchForm)
          const candidate =
            (form &&
              (form.querySelector<HTMLElement>(A.composerEditable) ??
                (form.matches(A.genericEditable) ? form : null))) ||
            null
          return candidate
        }
      )
    },

    submitButton() {
      if (!doc) return { value: null, confidence: 'missing', via: 'submit.button' }
      // Locale-neutral: a button inside the composer plate/form, never
      // matched by aria-label text (M7 design note). The plate handles are
      // tried individually — a comma-union selector would turn the
      // descendant combinator into a top-level alternation.
      return resolve(
        'submit.button',
        () => {
          const plate =
            doc.querySelector<HTMLElement>(A.composerPlate) ??
            doc.querySelector<HTMLElement>(A.composerPlateAlt)
          return plate?.querySelector<HTMLElement>('button, [role="button"]') ?? null
        },
        () => {
          const form = doc.querySelector<HTMLElement>(A.searchForm)
          return form?.querySelector<HTMLElement>('button, [role="button"]') ?? null
        }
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
      for (const code of Array.from(scope.querySelectorAll<HTMLElement>('pre code'))) {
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
      // Derived page-level signal (M9): quiescence OR the stop affordance
      // OR network busy (the hub's signal; absent accessor abstains).
      return (
        (tracker?.isStreaming() ?? false) ||
        decideAffordance().value === 'stop' ||
        (opts?.networkIdle ? !opts.networkIdle() : false)
      )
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
      return { adapter: 'google-ai-mode', detected, score, anchors }
    },

    attachments(): AdapterAttachment[] {
      return collectAttachments()
    },

    // M49 (milestones/M49.md): the ResponseModel seam — features consume
    // ordered blocks (heading/text/list/table/citation/code) with
    // provenance flags instead of walking the DOM themselves. Built fresh
    // over the current turns (lightweight handles, no caching — the M7
    // design note); the payload coverage rides in the model.
    responseModel() {
      return buildFullResponseModel(collectTurns())
    },

    async removeAttachment(attachment: AdapterAttachment): Promise<boolean> {
      const control = attachment.removeControl
      if (!control) return false
      // The risk mitigation (M41.md): "simulate user click on host remove
      // control via adapter, verify." A click that does not remove the
      // chip resolves false — never a hopeful true. The native click()
      // dispatches a bubbling click event in every realm (browser +
      // linkedom), where a hand-built MouseEvent is realm-bound.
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

// ---------------------------------------------------------------------------
// Module-level active adapter — the seam features consume (same singleton
// pattern as the settings controller and the versioned stores).
// ---------------------------------------------------------------------------

let active: SiteAdapter | null = null

/** content.ts registers the page adapter once at boot. */
export function setActiveAdapter(adapter: SiteAdapter | null): void {
  active = adapter
}

/** The active adapter, lazily created over the global document. */
export function getActiveAdapter(): SiteAdapter | null {
  if (active) return active
  if (typeof document === 'undefined') return null
  active = createGoogleAiModeAdapter()
  return active
}

/** Test seam: drop the singleton so unrelated suites stay isolated. */
export function resetActiveAdapter(): void {
  active = null
}

export { AI_MODE_ANCHORS } from './selectors.ts'
export type { AiModeAnchors } from './selectors.ts'
export type {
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
