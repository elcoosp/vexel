/**
 * M185 (milestones/M185.md) — the page half of the omnibus quick actions.
 *
 * The background omnibus provider WRITES prepared content into the
 * assistant tab (never reads page state); this bridge receives it:
 *
 *   `vexel-omnibox-pack`     → the composed bundle lands in the composer
 *                              through the M129 insert seam (the user
 *                              reviews the draft and sends it themselves);
 *   `vexel-omnibox-workflow` → the runner's own `WORKFLOW_START_EVENT`
 *                              fires, the same seam the panel's buttons
 *                              use (the runner starts/resumes the run).
 *
 * The feature registers through the M6 lifecycle like every other page
 * feature; there is no DOM read, no observer, no network egress.
 */
import { t } from '@lingui/core/macro'
import '../i18n'
import { WORKFLOW_START_EVENT, type WorkflowStartDetail } from './workflow-runner.ts'
import { insertIntoComposer } from './clipper-panel.ts'
import type { FeatureContext } from './host'

const PACK_MESSAGE_TYPE = 'vexel-omnibox-pack'
const WORKFLOW_MESSAGE_TYPE = 'vexel-omnibox-workflow'

export function initOmniboxBridge(ctx: FeatureContext): () => void {
  const onMessage = (message: unknown): void => {
    if (!!message && typeof message === 'object') {
      const m = message as {
        type?: string
        content?: unknown
        tokensEst?: unknown
        packName?: unknown
        workflowId?: unknown
      }
      if (m.type === PACK_MESSAGE_TYPE && typeof m.content === 'string') {
        const verdict = insertIntoComposer(m.content)
        ctx.ui.notify({
          title:
            verdict === 'inserted'
              ? t`Omnibox pack inserted — review before sending.`
              : t`No composer found — the pack is on the clipboard.`,
          kind: 'success',
        })
        return
      }
      if (m.type === WORKFLOW_MESSAGE_TYPE && typeof m.workflowId === 'string') {
        const detail: WorkflowStartDetail = { source: m.workflowId }
        document.dispatchEvent(new CustomEvent(WORKFLOW_START_EVENT, { detail }))
        return
      }
    }
  }
  chrome.runtime.onMessage.addListener(onMessage)
  return () => chrome.runtime.onMessage.removeListener(onMessage)
}
