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
 * - `isStreaming()` rides the shared mutation-quiescence tracker
 *   (features/stream-state.ts, BUG-08) — no locale-dependent signals.
 * - A module-level active adapter (the same singleton pattern as the
 *   settings controller and the storage stores) lets features consume the
 *   adapter primitives without re-plumbing every init signature:
 *   `setActiveAdapter()` in content.ts, `getActiveAdapter()` in features.
 */
import { createStreamStateTracker, type StreamStateTracker } from '../../features/stream-state.ts'
import type {
  AdapterAnchorReport,
  AdapterCodeCard,
  AdapterConfidence,
  AdapterHealth,
  AdapterResult,
  AdapterTurn,
  SiteAdapter,
} from '../types.ts'
import { AI_MODE_ANCHORS as A } from './selectors.ts'

export interface GoogleAiModeAdapterOptions {
  doc?: Document
  now?: () => number
  quiesceMs?: number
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
      return tracker?.isStreaming() ?? false
    },

    markActivity() {
      tracker?.markActivity()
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

    dispose() {
      tracker?.dispose()
      ledger.clear()
      detected = false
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
  AdapterCodeCard,
  AdapterConfidence,
  AdapterHealth,
  AdapterResult,
  AdapterTurn,
  SiteAdapter,
} from '../types.ts'
