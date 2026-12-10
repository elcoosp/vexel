/**
 * devtools-receiver — the M170 content-side attach receiver.
 *
 *   M170 (milestones/M170.md): "Attach as structured text with
 *   provenance." — the DevTools panel composes and gates the report; the
 *   background relay broadcasts it; THIS feature inserts it into the
 *   composer of the AI-Mode tab the user is debugging (the clipper card's
 *   insert path), with a notification carrying the outcome.
 *
 * Registered under the M6 registry as `devtools` (the kill switch
 * `features.devtools`, default on): a disabled feature never answers the
 * wire — and the background independently refuses the relay (the M6
 * wire-gate discipline). Nothing is stored.
 */
import { t } from '@lingui/core/macro'
import type { FeatureContext } from './host'
import { insertIntoComposer } from './clipper-panel.ts'
import {
  DEVTOOLS_ATTACH_MESSAGE_TYPE,
  type DevtoolsAttachMessage,
} from '../background/devtools-net'

/** The wire-shape check the listener runs before anything else. */
export function isDevtoolsAttachMessage(message: unknown): message is DevtoolsAttachMessage {
  return (
    !!message &&
    typeof message === 'object' &&
    (message as { type?: string }).type === DEVTOOLS_ATTACH_MESSAGE_TYPE &&
    typeof (message as { markdown?: unknown }).markdown === 'string' &&
    (message as { markdown?: string }).markdown !== ''
  )
}

/** The registry entry's init: the runtime-message listener + the insert. */
export function initDevtoolsReceiver(ctx: FeatureContext): () => void {
  const onMessage = (message: unknown): void => {
    // The kill switch is checked live (the M6 dispose contract): a
    // disabled feature answers the message with nothing.
    if (!ctx.settings.snapshot().features.devtools) return
    if (!isDevtoolsAttachMessage(message)) return
    const outcome = insertIntoComposer(message.markdown)
    ctx.ui.notify({
      kind: 'success',
      title:
        outcome === 'inserted'
          ? t`DevTools report attached to the composer.`
          : t`DevTools report copied — no composer found on this tab.`,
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
