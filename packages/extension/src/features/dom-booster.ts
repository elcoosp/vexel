import { AI_MODE_ANCHORS as A } from '../adapters/google-ai-mode/selectors.ts'
import {
  clearRepruneHook,
  isPrunedTurn,
  registerPrunedTurn,
  restoreAllPrunedTurns,
  setRepruneHook,
  takePrunedEntry,
} from './pruned-turns'
import {
  decideWindowing,
  OPT_OUT_SELECTORS,
  type VirtualizationAggressiveness,
} from './windowing-policy'
import {
  buildTurnIndex,
  getActiveTurnIndex,
  setActiveTurnIndex,
  turnIndexStats,
  type TurnIndex,
} from './turn-index'
import { compensateScroll } from './scroll-anchoring'
import { resolveDetachThreshold } from './windowing-policy'
import { getSettingsSnapshot, subscribeToSettings } from '../settings/store'
import { getShortcutCenter } from './shortcut-center'
const DEFAULT_ESTIMATED_HEIGHT = 480

function injectInstantVirtualizationCSS(): HTMLElement {
  if (document.getElementById('vexel-fast-load-css')) {
    return document.getElementById('vexel-fast-load-css') as HTMLElement
  }
  const style = document.createElement('style')
  style.id = 'vexel-fast-load-css'
  style.textContent = `
    html.vexel-booting *,
    html.vexel-booting *::before,
    html.vexel-booting *::after {
      animation-duration: 0.001ms !important;
      transition-duration: 0.001ms !important;
    }
    html.vexel-booting ${A.turnRoot}:not(:last-of-type),
    html.vexel-resizing ${A.turnRoot}:not(:nth-last-of-type(-n+2)) {
      content-visibility: hidden !important;
      contain-intrinsic-size: auto 480px;
      contain: strict !important;
    }
    ${A.turnRoot}:not(:nth-last-of-type(-n+2)) {
      content-visibility: auto;
      contain-intrinsic-size: auto ${DEFAULT_ESTIMATED_HEIGHT}px;
      contain: layout style paint;
    }
    ${A.turnLast},
    ${A.turnRoot}:nth-last-of-type(-n+3),
    .vexel-active-turn {
      content-visibility: visible !important;
      contain: none !important;
    }
  `
  ;(document.head || document.documentElement).appendChild(style)
  return style
}

export function scrollToLastUserPrompt(smooth = false): boolean {
  const lastTurn =
    document.querySelector<HTMLElement>(A.turnLast) ||
    Array.from(document.querySelectorAll<HTMLElement>(A.turnRoot)).pop() ||
    null
  if (!lastTurn) return false
  const target = lastTurn.querySelector<HTMLElement>(A.userPromptWrapper) || lastTurn
  target.style.scrollMarginTop = '92px'
  target.scrollIntoView({
    behavior: smooth ? 'smooth' : 'instant',
    block: 'start',
  })
  return true
}

export function initDomBooster(): () => void {
  document.documentElement.classList.add('vexel-booting')
  const virtualizationStyle = injectInstantVirtualizationCSS()

  const clearBooting = () => {
    document.documentElement.classList.remove('vexel-booting')
  }
  const bootingTimer = window.setTimeout(clearBooting, 1200)
  for (const evt of ['wheel', 'touchstart', 'scroll'] as const) {
    window.addEventListener(evt, clearBooting, { passive: true, once: true, capture: true })
  }

  let resizeClearTimer = 0
  const handleBoosterResize = () => {
    if (!document.documentElement.classList.contains('vexel-resizing')) {
      document.documentElement.classList.add('vexel-resizing')
    }
    if (resizeClearTimer) window.clearTimeout(resizeClearTimer)
    resizeClearTimer = window.setTimeout(() => {
      resizeClearTimer = 0
      document.documentElement.classList.remove('vexel-resizing')
    }, 140)
  }
  window.addEventListener('resize', handleBoosterResize, { passive: true })

  // Native Blink event: batch height reads then style writes in one rAF to prevent resize layout thrashing
  const pendingTurns = new Set<HTMLElement>()
  let measureScheduled = false
  let measureRaf = 0
  const handleCvStateChange = (ev: Event) => {
    const target = ev.target as HTMLElement | null
    if (!target || target.getAttribute(A.scopeIdAttr) !== A.scopeIdTurnValue) return
    const skipped = (ev as Event & { skipped?: boolean }).skipped
    if (!skipped) {
      pendingTurns.add(target)
      if (!measureScheduled) {
        measureScheduled = true
        measureRaf = window.requestAnimationFrame(() => {
          measureScheduled = false
          measureRaf = 0
          const updates: Array<[HTMLElement, number]> = []
          for (const el of pendingTurns) {
            if (!el.isConnected) continue
            const h = el.offsetHeight
            if (h > 40) updates.push([el, h])
          }
          pendingTurns.clear()
          for (const [el, h] of updates) {
            el.style.containIntrinsicSize = `auto ${h}px`
          }
        })
      }
    }
  }
  document.addEventListener('contentvisibilityautostatechange', handleCvStateChange, true)

  // BUG-07 (M0.3): Option+ArrowDown (macOS) moves to the end of a paragraph
  // and IME composition relies on arrow keys. M37: the shortcut itself
  // moved into the central keymap (registry id thread.scrollLastPrompt) —
  // the editable and IME guards now live in the shortcut center, which is
  // exactly the invariant the local guard used to enforce by hand.
  const offScrollShortcut = getShortcutCenter().register('thread.scrollLastPrompt', () => {
    scrollToLastUserPrompt(true)
  })

  // BUG-07 (M0.3): the initial auto-scroll runs exactly once and is
  // cancelled by any user input — wheel/touch/pointer AND reading keys
  // (Space, PageUp, Home, arrows), which used to fight the scroll.
  let autoScrollTimer = 0
  let autoScrollActive = false
  const cancelAutoScroll = () => {
    autoScrollActive = false
  }
  const CANCEL_KEYS = new Set([
    ' ',
    'PageUp',
    'PageDown',
    'Home',
    'End',
    'ArrowUp',
    'ArrowDown',
    'ArrowLeft',
    'ArrowRight',
  ])
  const handleAutoScrollKeydown = (e: KeyboardEvent): void => {
    if (CANCEL_KEYS.has(e.key)) cancelAutoScroll()
  }
  // M6 (leak harness): the once-listeners must be removable even if no event
  // ever fires before dispose — a pending `{ once: true }` listener is a leak
  // like any other.
  const autoScrollCancelers: Array<() => void> = []

  const runInitialAutoScroll = () => {
    autoScrollActive = true
    window.addEventListener('wheel', cancelAutoScroll, { passive: true, once: true })
    window.addEventListener('touchstart', cancelAutoScroll, { passive: true, once: true })
    window.addEventListener('pointerdown', cancelAutoScroll, { passive: true, once: true })
    window.addEventListener('keydown', handleAutoScrollKeydown, { once: true })
    autoScrollCancelers.push(
      () => window.removeEventListener('wheel', cancelAutoScroll, { capture: false }),
      () => window.removeEventListener('touchstart', cancelAutoScroll, { capture: false }),
      () => window.removeEventListener('pointerdown', cancelAutoScroll, { capture: false }),
      () => window.removeEventListener('keydown', handleAutoScrollKeydown, { capture: false })
    )

    autoScrollTimer = window.setTimeout(() => {
      if (!autoScrollActive) return
      const turns = document.querySelectorAll(A.turnRoot)
      if (turns.length >= 2) {
        scrollToLastUserPrompt(false)
      }
    }, 700)
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', runInitialAutoScroll, { once: true })
  } else {
    runInitialAutoScroll()
  }

  // Reversible True DOM Pruning for long threads (>12 turns): detaches offscreen older turn children
  // into the shared registry (features/pruned-turns.ts) while preserving exact
  // height & Wiz node identities.
  // BUG-09 (M0.3): the registry is the single source of truth — restore via
  // the observer AND restore for export both go through it, so the re-prune
  // handshake always sees consistent state.

  const restoreTurn = (turn: HTMLElement) => {
    const entry = takePrunedEntry(turn)
    if (!entry) return
    // M59 (milestones/M59.md): "Scroll anchoring on restore; compensate
    // height deltas" — the minHeight placeholder under-claims the real
    // height, so re-attaching shifts everything below; measure, restore,
    // then compensate in one write (batched reads then writes).
    const prevScrollTop = window.scrollY
    const prevScrollHeight = document.documentElement.scrollHeight
    const anchorOffset = turn.getBoundingClientRect().top + Math.max(0, prevScrollTop)
    turn.replaceChildren(entry.fragment)
    turn.style.minHeight = ''
    delete turn.dataset.vexelPruned
    const nextScrollHeight = document.documentElement.scrollHeight
    if (nextScrollHeight !== prevScrollHeight) {
      window.scrollTo(
        0,
        compensateScroll({
          prevScrollTop,
          prevScrollHeight,
          nextScrollHeight,
          anchorOffset,
          viewportHeight: window.innerHeight,
        })
      )
    }
  }

  const pruneObserver =
    typeof IntersectionObserver !== 'undefined'
      ? new IntersectionObserver(
          (entries) => {
            for (const entry of entries) {
              if (entry.isIntersecting) {
                const el = entry.target as HTMLElement
                pruneObserver?.unobserve(el)
                restoreTurn(el)
              }
            }
          },
          { rootMargin: '900px 0px' }
        )
      : null

  // M59: the plain-text index of every turn ("Keep a plain-text index of
  // every turn for search, TOC and export independent of DOM state").
  // Detached turns read their pre-detach capture from `capturedTexts`;
  // connected turns read live textContent. Published through
  // turn-index.ts's snapshot seam so thread-tools and search never depend
  // on DOM state.
  const capturedTexts = new WeakMap<HTMLElement, string>()
  let activeIndex: TurnIndex = buildTurnIndex([])
  // M59 last-turn exemption: the CSS rule keeps `[data-last-turn="true"]`
  // fully visible (`content-visibility: visible !important`). The
  // `:nth-last-of-type` clause alone misses the real last turn once Vexel's
  // own UI hosts trail the turns as same-tag siblings, so the flag the
  // selector table already declares (`turnLast`/`turnLastFlag`) must actually
  // be stamped — here, on every turn-index refresh (boot index, prune passes
  // and every render-complete), which is where turn-set changes surface.
  let flaggedLastTurn: HTMLElement | null = null
  const stampLastTurnFlag = (turns: readonly HTMLElement[]): void => {
    const next = turns.length > 0 ? turns[turns.length - 1]! : null
    if (next === flaggedLastTurn) return
    flaggedLastTurn?.removeAttribute(A.lastTurnAttr)
    flaggedLastTurn = next
    next?.setAttribute(A.lastTurnAttr, 'true')
  }
  const refreshTurnIndex = (turns: readonly HTMLElement[]): void => {
    const texts: string[] = []
    for (const turn of turns) {
      const captured = capturedTexts.get(turn)
      texts.push(captured !== undefined ? captured : (turn.textContent ?? ''))
    }
    activeIndex = buildTurnIndex(texts)
    setActiveTurnIndex(activeIndex)
    stampLastTurnFlag(turns)
  }

  const runPrunePass = (respectBooting: boolean): void => {
    // The booting guard protects only the automatic passes during initial
    // paint; explicit post-load passes (re-prune after export) skip it.
    if (respectBooting && document.documentElement.classList.contains('vexel-booting')) return
    // M4: the virtualization budget is a setting — enabled/keepRecentTurns
    // replace the hard-coded >12 / keep-8 constants (defaults identical).
    const virtualization = getSettingsSnapshot().virtualization
    if (!virtualization.enabled) return
    const keepRecent = Math.max(2, virtualization.keepRecentTurns)
    const aggressiveness: VirtualizationAggressiveness = virtualization.aggressiveness ?? 'balanced'
    const turns = Array.from(document.querySelectorAll<HTMLElement>(A.turnRoot))
    refreshTurnIndex(turns)
    let detachedAny = false
    for (let i = 0; i < turns.length; i++) {
      const turn = turns[i]!
      if (isPrunedTurn(turn) || !turn.isConnected) continue
      // M59: the windowing policy owns the decision — content-visibility
      // is the default, DOM detach is the last resort for ≥ 300 turns
      // (milestones/M59.md scope task 1), and turns hosting fixed
      // descendants (popovers/menus) stay fully visible (scope task 5).
      const rect = turn.getBoundingClientRect()
      const verdict = decideWindowing({
        turnCount: turns.length,
        keepRecentTurns: keepRecent,
        aggressiveness,
        offscreen: rect.bottom <= -900,
        isRecent: i >= turns.length - keepRecent,
        containsFixedUI: OPT_OUT_SELECTORS.some((sel) => turn.querySelector(sel) !== null),
      })
      if (verdict.action !== 'detach') continue
      // Capture the plain text BEFORE the children leave the DOM — the
      // turn index must stay complete regardless of DOM state.
      capturedTexts.set(turn, turn.textContent ?? '')
      const height = Math.max(120, Math.round(rect.height))
      const fragment = document.createDocumentFragment()
      while (turn.firstChild) {
        fragment.appendChild(turn.firstChild)
      }
      turn.appendChild(document.createComment('vexel-pruned'))
      turn.style.minHeight = `${height}px`
      turn.dataset.vexelPruned = '1'
      registerPrunedTurn(turn, { fragment, height })
      pruneObserver?.observe(turn)
      detachedAny = true
    }
    if (detachedAny) refreshTurnIndex(turns)
  }

  const pruneOldTurns = () => runPrunePass(true)

  // BUG-09 (M0.3): extraction paths re-prune through this hook (and
  // pruneOldTurnsNow) to reclaim restored turns after reading the full thread.
  setRepruneHook(() => runPrunePass(false))
  activePrunePass = () => runPrunePass(false)

  // M4 live propagation: the virtualization toggles apply without a reload —
  // disabling restores ALL pruned turns (acceptance criterion), re-enabling
  // and keep-N/aggressiveness changes re-run the prune pass against the new
  // budget.
  let lastVirtualization = { ...getSettingsSnapshot().virtualization }
  const unsubscribeSettings = subscribeToSettings((next) => {
    if (
      next.virtualization.enabled === lastVirtualization.enabled &&
      next.virtualization.keepRecentTurns === lastVirtualization.keepRecentTurns &&
      next.virtualization.aggressiveness === lastVirtualization.aggressiveness
    ) {
      return
    }
    lastVirtualization = { ...next.virtualization }
    if (!next.virtualization.enabled) {
      restoreAllPrunedTurns()
      return
    }
    runPrunePass(false)
  })

  // M59/M6: the deferred prune pass is feature-owned timer state — tracked
  // and cleared on dispose like every other timer, so a render-complete that
  // races the teardown can never re-index (and re-stamp the last-turn flag)
  // after the feature is gone.
  let pruneRenderTimer = 0
  const handlePruneRenderComplete = (): void => {
    // M59: new turns stream in — re-index the full thread before the
    // deferred prune pass captures any of them.
    refreshTurnIndex(Array.from(document.querySelectorAll<HTMLElement>(A.turnRoot)))
    if (pruneRenderTimer) window.clearTimeout(pruneRenderTimer)
    pruneRenderTimer = window.setTimeout(() => {
      pruneRenderTimer = 0
      pruneOldTurns()
    }, 400)
  }
  document.addEventListener(A.renderCompleteEvent, handlePruneRenderComplete, true)
  const pruneTimer = window.setTimeout(pruneOldTurns, 2600)
  // M59: index the thread at boot so search/TOC/export have coverage even
  // before the first deferred prune pass.
  refreshTurnIndex(Array.from(document.querySelectorAll<HTMLElement>(A.turnRoot)))

  // M2 dispose() contract: disconnect the pruning observer and drop globals.
  return () => {
    window.clearTimeout(bootingTimer)
    if (resizeClearTimer) window.clearTimeout(resizeClearTimer)
    window.clearTimeout(pruneTimer)
    window.clearTimeout(autoScrollTimer)
    if (pruneRenderTimer) window.clearTimeout(pruneRenderTimer)
    pruneRenderTimer = 0
    cancelAutoScroll()
    // M6 (leak harness): every pending once-listener and the batched rAF
    // have a teardown — the 50-cycle harness counts them like any listener.
    for (const cancel of autoScrollCancelers) cancel()
    autoScrollCancelers.length = 0
    if (measureRaf) {
      window.cancelAnimationFrame(measureRaf)
      measureRaf = 0
      measureScheduled = false
    }
    window.removeEventListener('keydown', handleAutoScrollKeydown)
    for (const evt of ['wheel', 'touchstart', 'scroll'] as const) {
      window.removeEventListener(evt, clearBooting, { capture: true })
    }
    window.removeEventListener('resize', handleBoosterResize)
    unsubscribeSettings()
    document.removeEventListener('contentvisibilityautostatechange', handleCvStateChange, true)
    offScrollShortcut()
    document.removeEventListener(A.renderCompleteEvent, handlePruneRenderComplete, true)
    clearRepruneHook()
    activePrunePass = null
    // M6 (leak harness): the injected <style> is feature-owned — dispose
    // removes it (M6 acceptance: no leftover [data-vexel-ui]/feature nodes).
    virtualizationStyle.remove()
    // The last-turn flag is Vexel-stamped DOM state — dispose un-stamps it
    // with the rest of the feature-owned surface.
    flaggedLastTurn?.removeAttribute(A.lastTurnAttr)
    flaggedLastTurn = null
    document.documentElement.classList.remove('vexel-booting')
    document.documentElement.classList.remove('vexel-resizing')
  }
}

/**
 * BUG-09 (M0.3): run the prune pass on demand — the export/TOC path
 * reclaims restored turns through this seam after reading the full thread.
 * Like the re-prune hook it skips the booting guard because it runs after
 * load by definition. No-op before initDomBooster().
 */
let activePrunePass: (() => void) | null = null
export function pruneOldTurnsNow(): void {
  activePrunePass?.()
}

/**
 * M59 — the telemetry-free local stats the diagnostics bundle prints
 * ("Settings: aggressiveness and keep-N turns; telemetry-free local stats
 * in diagnostics"): indexed turns, chars, truncation and coverage, plus
 * the live aggressiveness verdict thresholds. Reads the shared snapshot
 * (turn-index.ts), never the DOM.
 */
export function domBoosterDiagnostics(): {
  index: ReturnType<typeof turnIndexStats>
  detachThreshold: number
} {
  const aggressiveness: VirtualizationAggressiveness =
    getSettingsSnapshot().virtualization.aggressiveness ?? 'balanced'
  return {
    index: turnIndexStats(getActiveTurnIndex()),
    detachThreshold: resolveDetachThreshold(aggressiveness),
  }
}
