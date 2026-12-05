/**
 * M0.3 (milestones/M0.md, BUG-08) — locale-independent streaming detection.
 *
 *   ""Is the answer still streaming?" is detected via
 *   `button[aria-label*="Stop"/"Arrêter"/"Interrompre"]`. In every other
 *   locale this is **always false**, so cards are finalized
 *   (`data-vexel-repaired-final`) mid-stream." → "Locale-independent detector
 *   (structure/ARIA state, `data-complete`, MutationObserver quiescence)."
 *
 * The detector never reads localized text: the page is *streaming* while it
 * is still mutating. `code-repair` combines this with its already
 * locale-free structural signals (`data-complete`, `data-zzy`) to decide
 * whether a turn may be finalized. False positives (mutating ads, Vexel's
 * own UI) only delay finalization — safe by construction.
 */

export interface StreamStateTracker {
  /** Record user-visible DOM activity (called by the observer and tests). */
  markActivity(): void
  /** True while the document mutated within the quiescence window. */
  isStreaming(): boolean
  dispose(): void
}

export interface StreamStateOptions {
  quiesceMs?: number
  now?: () => number
}

export function createStreamStateTracker(
  doc: Document,
  opts?: StreamStateOptions
): StreamStateTracker {
  const quiesceMs = opts?.quiesceMs ?? 1500
  const now = opts?.now ?? (() => Date.now())
  let lastActivityAt = -Infinity

  const ObserverCtor =
    typeof MutationObserver !== 'undefined'
      ? MutationObserver
      : typeof window !== 'undefined'
        ? (window as unknown as { MutationObserver?: typeof MutationObserver }).MutationObserver
        : undefined

  const observer = ObserverCtor
    ? new ObserverCtor(() => {
        lastActivityAt = now()
      })
    : null
  const watch = (): void => {
    if (!observer || !doc.body) return
    observer.observe(doc.body, { childList: true, characterData: true, subtree: true })
  }
  if (doc.body) watch()
  else doc.addEventListener('DOMContentLoaded', watch, { once: true })

  return {
    markActivity() {
      lastActivityAt = now()
    },
    isStreaming() {
      return now() - lastActivityAt < quiesceMs
    },
    dispose() {
      observer?.disconnect()
    },
  }
}
