/**
 * M160 (milestones/M160.md) — the generic heuristic fallback adapter.
 *
 *   "Generic fallback detecting a textarea/contenteditable composer and
 *    enabling paste and palette only."
 *
 * Design:
 * - The fallback adapter owns NO site vocabulary: its anchors are the
 *   generic semantic shapes every web app renders (role=textbox, textarea,
 *   the contenteditable variants, the composer's form region, fenced
 *   `pre code` blocks). It exists so a GRANTED unknown origin (the M160
 *   site-access ledger — "New origins require explicit permission") gets
 *   the safe subset of Vexel — the paste pipeline and the palette dock —
 *   instead of nothing, while every thread-structured feature (repair,
 *   export, citations, the response model) honestly finds no signal.
 * - Honest degenerate contract: `turns()` answers the EMPTY array (the
 *   adapter cannot know a host's thread structure without site
 *   knowledge), `isStreaming()` abstains false, the composer affordance
 *   abstains `unknown`, and the optional M41 attachments / M49
 *   response-model seams stay ABSENT. The v2 declaration
 *   (`createGenericAdapterV2`) pins the composer-only capability set —
 *   the conformance suite's honesty rule holds the declaration against
 *   the implementation.
 * - Fail-closed host safety (the M160 risk mitigation: "Generic fallback
 *   never breaks host sites"): every query is the same M7 pattern the
 *   site adapters use — resolve or `missing`, never throw — and
 *   `dispose()` is idempotent. The ten-site breakage sweep in
 *   generic-adapter.test.ts pins this over the real fixture corpora and
 *   hostile DOM mutations.
 * - This adapter NEVER dispatches for a known adapter host: the registry
 *   consults it only when the host table misses AND the origin is
 *   granted, so it can never shadow a site adapter (the M156+ "one
 *   host→adapter table" rule).
 */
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
} from '../types.ts'
import { defineAdapter, type AdapterV2 } from '../v2/contract.ts'

export interface GenericAdapterOptions {
  doc?: Document
}

/**
 * The composer heuristic (the scope line, pinned): a `role=textbox`
 * editable, then a plain textarea, then the contenteditable variants —
 * `true`, `plaintext-only` and the empty value (BUG-06 parity with the
 * site adapters' generic editable). Exported for the site-access example
 * and the diagnostics.
 */
export const GENERIC_EDITABLE_SELECTORS = [
  '[role="textbox"]',
  'textarea',
  '[contenteditable="true"]',
  '[contenteditable="plaintext-only"]',
  '[contenteditable=""]',
] as const

/** Best-confidence upgrade path for the health ledger (M7 rule, shared). */
const CONFIDENCE_RANK: Record<AdapterConfidence, number> = { missing: 0, fallback: 1, primary: 2 }

export function createGenericAdapter(opts?: GenericAdapterOptions): SiteAdapter {
  const doc: Document | undefined =
    opts?.doc ?? (typeof document !== 'undefined' ? document : undefined)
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

  function composerHeuristic(): HTMLElement | null {
    if (!doc) return null
    for (const selector of GENERIC_EDITABLE_SELECTORS) {
      const found = doc.querySelector<HTMLElement>(selector)
      if (found) return found
    }
    return null
  }

  /**
   * The composer's host region: the nearest form around the editable, or
   * its closest container ancestor — the scope the submit probe reads
   * THROUGH (a page-wide button scan would match answer-side chrome on a
   * real app; the M7 relationship rule).
   */
  function composerRegion(editable: HTMLElement | null): HTMLElement | null {
    if (!doc) return null
    return editable?.closest('form') ?? editable?.parentElement ?? doc.body
  }

  /**
   * The structural submit probe: `button[type=submit]` inside the
   * composer region first (the generic semantic shape), then the LAST
   * control in the region — the position rule, never the label text (the
   * M7 locale-neutral rule; the COUNT rule does not transfer either —
   * chatgpt's composer permanently hosts extra tools, so a generic
   * adapter cannot assume one).
   */
  function submitProbe(region: HTMLElement | null): HTMLElement | null {
    if (!region) return null
    const submit = region.querySelector<HTMLElement>('button[type="submit"], input[type="submit"]')
    if (submit) return submit
    const controls = region.querySelectorAll<HTMLElement>('button, [role="button"]')
    return controls.length > 0 ? controls[controls.length - 1] : null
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

  const completeSubscribers = new Set<(turn: AdapterTurn) => void>()

  const adapter: SiteAdapter = {
    id: 'generic',

    detect() {
      // The composer heuristic IS the detection: on a granted origin with
      // an editable, paste and palette enable; without one the page stays
      // untouched (fail-closed — the M160 risk mitigation).
      const found = composerHeuristic()
      detected = found !== null
      record('detect.composer', found ? 'primary' : 'missing')
      return detected
    },

    composer() {
      const found = composerHeuristic()
      if (found) {
        record('composer.plate', 'primary')
        return { value: found, confidence: 'primary', via: 'composer.generic' }
      }
      record('composer.plate', 'missing')
      return { value: null, confidence: 'missing', via: 'composer.generic' }
    },

    submitButton() {
      const region = composerRegion(composerHeuristic())
      const submit = submitProbe(region)
      if (submit) {
        record('submit.button', 'fallback')
        return { value: submit, confidence: 'fallback', via: 'submit.generic' }
      }
      record('submit.button', 'missing')
      return { value: null, confidence: 'missing', via: 'submit.generic' }
    },

    turns(): AdapterTurn[] {
      // Honest degenerate contract: no site knowledge, no thread model —
      // the thread-structured features find nothing and stay inert.
      record('turn.root', 'missing')
      return []
    },

    codeCards(rootScope?: ParentNode): AdapterCodeCard[] {
      if (!doc && !rootScope) return []
      const scope = rootScope ?? doc
      if (!scope) return []
      // The one generic read-only walk that is safe on ANY host: fenced
      // `pre code` blocks with the `language-*` tag (paste/palette
      // consume it for code attachments).
      const cards: AdapterCodeCard[] = []
      for (const code of Array.from(scope.querySelectorAll<HTMLElement>('pre code'))) {
        const pre = code.closest('pre')
        record('code.card', 'primary')
        cards.push({
          root: pre?.parentElement ?? null,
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

    isStreaming(): boolean {
      // Honest abstain: without the site's completion vocabulary the
      // adapter cannot know — a false positive here would wedge the
      // quiescence consumers, so the answer is false (the M9 rule: a
      // false `streaming` only delays finalization, a false `idle` is
      // the unsafe direction).
      return false
    },

    markActivity(): void {
      // No tracker: the generic adapter has no streaming window to feed.
    },

    turnState(_turn: AdapterTurn): TurnState {
      // Never reached for real consumers (turns() is empty); answers the
      // safe vocabulary value so the conformance turn-state rule holds on
      // a hostile shape.
      return 'idle'
    },

    composerAffordance(): AdapterResult<ComposerAffordance> {
      // Honest abstain: the stop/send vocabulary is per-site (the COUNT
      // rule does not transfer — see the chatgpt affordance note).
      record('composer.affordance', 'missing')
      return { value: 'unknown', confidence: 'missing', via: 'composer.affordance' }
    },

    onTurnComplete(cb: (turn: AdapterTurn) => void): () => void {
      // The subscription shape stays honest: with turns() empty the event
      // never fires; the unsubscribe still works (the M6 dispose
      // contract).
      completeSubscribers.add(cb)
      return () => {
        completeSubscribers.delete(cb)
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
      // The observer-hub seam still works (palette re-render on DOM
      // changes) even though no turn ever completes.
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
      return { adapter: 'generic', detected, score, anchors }
    },

    dispose() {
      ledger.clear()
      detected = false
      completeSubscribers.clear()
    },
  }

  return adapter
}

/**
 * The v2 shape (the M155 SDK): the composer-only capability declaration,
 * frozen by `defineAdapter`. `streaming` is declared false even though
 * `isStreaming` exists — under-claiming is the honest direction (the
 * conformance honesty rule only blocks declared-true without a backing
 * implementation).
 */
export function createGenericAdapterV2(opts?: GenericAdapterOptions): AdapterV2 {
  return defineAdapter(
    {
      id: 'generic',
      label: 'generic fallback',
      capabilities: {
        composer: true,
        attachments: false,
        streaming: false,
        'code-model': false,
        history: false,
      },
    },
    createGenericAdapter(opts)
  )
}
