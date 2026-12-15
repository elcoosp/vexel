/**
 * github-receiver — the M166 AI-Mode-side attach receiver.
 *
 *   M166 (milestones/M166.md): "Open or focus the assistant tab and
 *   insert (no send)." — the background focuses (or opens) the user's
 *   assistant tab and broadcasts the composed payload; THIS feature
 *   inserts it into the composer through the SAME insertIntoComposer
 *   path the clipper card uses, with a notification carrying the
 *   outcome. There is no send on this wire (M96).
 *
 * Registered under the M6 registry as `githubContext` (the kill switch
 * `features.githubContext`, default on): a disabled feature never answers
 * the wire — and the background independently refuses the harvest (the
 * M6 wire-gate discipline). Nothing is stored.
 */
import { t } from '@lingui/core/macro'
import type { FeatureContext } from './host'
import { insertIntoComposer } from './clipper-panel.ts'
import {
  GITHUB_CONTEXT_MESSAGE_TYPE,
  type GithubContextPresentMessage,
} from '../background/github-net'

/** The wire-shape check the listener runs before anything else. */
export function isGithubContextPresentMessage(
  message: unknown
): message is GithubContextPresentMessage {
  return (
    !!message &&
    typeof message === 'object' &&
    (message as { type?: string }).type === GITHUB_CONTEXT_MESSAGE_TYPE &&
    typeof (message as { payload?: unknown }).payload === 'string' &&
    (message as { payload?: string }).payload !== ''
  )
}

/** The registry entry's init: the runtime-message listener + the insert. */
export function initGithubReceiver(ctx: FeatureContext): () => void {
  const onMessage = (message: unknown): void => {
    // The kill switch is checked live (the M6 dispose contract): a
    // disabled feature answers the message with nothing.
    if (!ctx.settings.snapshot().features.githubContext) return
    if (!isGithubContextPresentMessage(message)) return
    const outcome = insertIntoComposer(message.payload)
    void ctx.ui.notify({
      kind: 'success',
      title:
        outcome === 'inserted'
          ? t`GitHub context attached to the composer (not sent).`
          : t`GitHub context copied — no composer found on this tab.`,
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
