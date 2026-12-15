/**
 * forge-buttons — the M167 forge-page menu (content side).
 *
 *   M167 (milestones/M167.md): "Implementations for the three forges."
 *   / acceptance: "Parity with GitHub features where APIs allow."
 *
 * Registered under the M6 registry as `forgeContext` with the
 * `forgeOnly` when-predicate — the feature boots ONLY on gitlab.com,
 * bitbucket.org and gitea.com (the content.js loader stays dormant
 * there otherwise, the M11 discipline). The canary rule (the M166
 * mitigation carried over: "prefer API and canary"): the menu anchors
 * to structural header shapes; when the anchor shape is missing the
 * feature stays INACTIVE — no guessing, no hostile DOM churn.
 *
 * The menu per page kind (the pure `parseForgeUrl` router decides):
 * pull → the diff + review mode; issue → the thread; commit → the
 * commit; file → the file; ci → the failing logs. A click sends the
 * `forge-ask-ai` runtime message (the background's ONLY producer seam
 * besides the chrome command); a `private-confirm-required` answer
 * turns the menu into the confirm row ("Attach anyway") — the SECOND
 * click records the confirmation. Real <button> elements, keyboard
 * reachable, aria-labelled (the M31 discipline). Nothing is stored.
 */
import { t } from '@lingui/core/macro'
import type { FeatureContext } from './host'
import { parseForgeUrl, type ForgeContextKind } from './forge-context.ts'
import { FORGE_COMMAND_MESSAGE_TYPE, type ForgeCommandMessage } from '../background/forge-net.ts'

/** The menu root id (the dispose + the dom tests pin the same marker). */
export const FORGE_MENU_ID = 'vexel-forge-menu'

/** The anchor shapes the menu accepts (the canary corpus pins them). */
const MENU_ANCHORS = [
  '[data-testid="repo-header"]',
  'div.AppHeader',
  '[class*="AppHeader"]',
  '[class*="project-header"]',
  '[class*="repo-header"]',
]

function findAnchor(doc: Document): Element | null {
  for (const selector of MENU_ANCHORS) {
    const el = doc.querySelector(selector)
    if (el !== null) return el
  }
  return null
}

const INTENTS_BY_KIND: ReadonlyMap<
  ForgeContextKind,
  ReadonlyArray<{ intent: string; label: () => string }>
> = new Map([
  [
    'pull',
    [
      // The SAME msgids the M166 menu uses — the actions are identical,
      // the catalogs carry them already.
      { intent: 'attach-diff', label: () => t`Attach the diff to the composer` },
      { intent: 'review-mode', label: () => t`Review mode: draft the review checklist` },
    ],
  ],
  ['issue', [{ intent: 'attach-thread', label: () => t`Attach the thread to the composer` }]],
  ['commit', [{ intent: 'attach-commit', label: () => t`Attach the commit to the composer` }]],
  ['file', [{ intent: 'attach-file', label: () => t`Attach the file to the composer` }]],
  ['ci', [{ intent: 'attach-log', label: () => t`Attach the failing logs to the composer` }]],
])

function sendForgeCommand(confirmedPrivate: boolean): Promise<
  | {
      ok?: boolean
      reason?: string
    }
  | undefined
> {
  const api = (
    globalThis as unknown as {
      chrome?: {
        runtime?: {
          sendMessage?: (message: ForgeCommandMessage) => Promise<
            | {
                ok?: boolean
                reason?: string
              }
            | undefined
          >
        }
      }
    }
  ).chrome?.runtime
  return (
    api?.sendMessage?.({ type: FORGE_COMMAND_MESSAGE_TYPE, confirmedPrivate }) ??
    Promise.resolve(undefined)
  )
}

/** The registry entry's init: the canary-anchored menu. */
export function initForgeButtons(ctx: FeatureContext): () => void {
  const page = parseForgeUrl(location.href)
  if (!page.ok) return () => {}
  const anchor = findAnchor(document)
  if (anchor === null) {
    // The canary shape is gone (the forge DOM changed) — the feature
    // stays inactive, exactly the "prefer API and canary" mitigation.
    // Never guess.
    ctx.log.info('forge', 'menu anchor missing — staying inactive')
    return () => {}
  }
  const doc = document
  const menu = doc.createElement('div')
  menu.id = FORGE_MENU_ID
  menu.setAttribute('role', 'group')
  menu.setAttribute('aria-label', t`Vexel forge context`)
  const style = doc.createElement('style')
  style.textContent =
    '#' +
    FORGE_MENU_ID +
    ' { display: inline-flex; gap: 4px; margin: 0 8px; align-items: center; }' +
    '#' +
    FORGE_MENU_ID +
    ' button { cursor: pointer; font-size: 12px; padding: 3px 8px; }'
  menu.appendChild(style)

  const status = doc.createElement('span')
  status.setAttribute('role', 'status')
  status.setAttribute('aria-live', 'polite')
  menu.appendChild(status)

  let awaitingPrivateConfirm = false
  let disposed = false

  const setButtons = (rows: ReadonlyArray<{ intent: string; label: string }>): void => {
    for (const row of rows) {
      const button = doc.createElement('button')
      button.type = 'button'
      button.textContent = row.label
      button.addEventListener('click', () => {
        void onClick()
      })
      menu.appendChild(button)
    }
  }

  const onClick = async (): Promise<void> => {
    if (disposed) return
    const answer = await sendForgeCommand(awaitingPrivateConfirm)
    if (answer === undefined) return
    if (answer.ok === true) {
      awaitingPrivateConfirm = false
      status.textContent = ''
      // The AI-Mode receiver notifies on insert; the menu stays quiet.
      return
    }
    if (answer.reason === 'private-confirm-required') {
      awaitingPrivateConfirm = true
      status.textContent = t`This is a private repository — its content would be attached to your assistant tab.`
      const confirm = doc.createElement('button')
      confirm.type = 'button'
      confirm.textContent = t`Attach anyway`
      confirm.addEventListener('click', () => {
        void onClick()
      })
      menu.appendChild(confirm)
      return
    }
    if (answer.reason === 'permission-required') {
      status.textContent = t`Grant the ${page.provider} permission in Vexel settings first.`
      return
    }
    if (answer.reason === 'auth-required') {
      status.textContent = t`Sign in to ${page.provider} in the Vexel keychain first.`
      return
    }
    if (answer.reason === 'no-assistant-tab') {
      status.textContent = t`No assistant tab found — open your assistant and try again.`
      return
    }
    status.textContent = t`Could not attach this context.`
  }

  const rows = INTENTS_BY_KIND.get(page.kind) ?? []
  setButtons(rows.map((row) => ({ intent: row.intent, label: row.label() })))
  anchor.appendChild(menu)

  return () => {
    disposed = true
    menu.remove()
  }
}
