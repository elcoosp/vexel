/**
 * forge-receiver — the M167 AI-Mode-side attach receiver.
 *
 *   M167 (milestones/M167.md): "Parity with GitHub features where APIs
 *   allow." — the M166 receiver discipline carries over: "Open or focus
 *   the assistant tab and insert (no send)." The background focuses (or
 *   opens) the user's assistant tab and broadcasts the composed payload;
 *   THIS feature inserts it into the composer through the SAME
 *   insertIntoComposer path the clipper card uses, with a notification
 *   carrying the outcome. There is no send on this wire (M96).
 *
 * Registered under the M6 registry as `forgeContext` (the kill switch
 * `features.forgeContext`, default on): a disabled feature never answers
 * the wire — and the background independently refuses the harvest (the
 * M6 wire-gate discipline). Nothing is stored.
 */
import { t } from '@lingui/core/macro'
import type { FeatureContext } from './host'
import { insertIntoComposer } from './clipper-panel.ts'
import {
  FORGE_CONTEXT_MESSAGE_TYPE,
  type ForgeContextPresentMessage,
} from '../background/forge-net.ts'

/** The wire-shape check the listener runs before anything else. */
export function isForgeContextPresentMessage(
  message: unknown
): message is ForgeContextPresentMessage {
  return (
    !!message &&
    typeof message === 'object' &&
    (message as { type?: string }).type === FORGE_CONTEXT_MESSAGE_TYPE &&
    typeof (message as { payload?: unknown }).payload === 'string' &&
    (message as { payload?: string }).payload !== ''
  )
}

/** The registry entry's init: the runtime-message listener + the insert. */
export function initForgeReceiver(ctx: FeatureContext): () => void {
  const onMessage = (message: unknown): void => {
    // The kill switch is checked live (the M6 dispose contract): a
    // disabled feature answers the message with nothing.
    if (!ctx.settings.snapshot().features.forgeContext) return
    if (!isForgeContextPresentMessage(message)) return
    const outcome = insertIntoComposer(message.payload)
    void ctx.ui.notify({
      kind: 'success',
      title:
        outcome === 'inserted'
          ? t`Forge context attached to the composer (not sent).`
          : t`Forge context copied — no composer found on this tab.`,
    })
  }
  const chromeApi = (
    globalThis as unknown as {
      chrome?: {
        runtime?: {
          onMessage?: {
            addListener?: (fn: (message: unknown) => void) => void
            removeListener?: (fn: (message: unknown) => void) => void
          }
        }
      }
    }
  ).chrome?.runtime?.onMessage
  chromeApi?.addListener?.(onMessage)
  return () => {
    chromeApi?.removeListener?.(onMessage)
  }
}
