/**
 * error-capture-feature — the M171 content-side capture entry.
 *
 *   M171 (milestones/M171.md): "Capture errors locally with a viewer and
 *   an explicit, previewed, user-initiated share flow for bug reports."
 *
 * The registered feature wires the window hooks (`error` +
 * `unhandledrejection`) into the extension-internal wire: every record is
 * fire-and-forget over `errorLog.record`, the background store sanitizes
 * it AGAIN and applies the retention plan. The kill switch is the
 * `features.errorLog` opt-out (default on — capture is local-only, and
 * the acceptance "Nothing is transmitted automatically." is structural:
 * no network primitive exists in any `src/features/` module, the PRIV-04
 * guard).
 */
import type { FeatureContext } from './host'
import { installGlobalErrorCapture, productionErrorSend } from './error-capture-hooks.ts'

/** The registry entry's init: the window hooks, disposed with the feature. */
export function initErrorCapture(ctx: FeatureContext): () => void {
  const handle = installGlobalErrorCapture({
    enabled: () => ctx.settings.snapshot().features.errorLog === true,
    send: productionErrorSend,
  })
  return () => {
    handle.dispose()
  }
}
