/**
 * github-buttons — the M166 GitHub-page menu (content side).
 *
 *   M166 (milestones/M166.md): "On GitHub pages, add Ask AI about this
 *   actions (PR diff, issue, commit, failing Actions log)…" / "Privacy
 *   controls and private repo warnings."
 *
 * Registered under the M6 registry as `githubContext` with the
 * `githubOnly` when-predicate — the feature boots ONLY on github.com
 * (the content.js loader stays dormant there otherwise, the M11
 * discipline). The canary rule (the milestone's own mitigation: "prefer
 * API and canary"): the menu anchors to the repo header; when the
 * anchor shape is missing the feature stays INACTIVE — no guessing, no
 * hostile DOM churn.
 *
 * The menu per page kind (the pure `parseGithubUrl` router decides):
 * pull → the diff + review mode; issue → the thread; commit → the
 * commit; file → the file; actions → the failing logs. A click sends
 * the `github-ask-ai` runtime message (the background's ONLY producer
 * seam besides the chrome command); a `private-confirm-required` answer
 * turns the menu into the confirm row ("Attach anyway") — the SECOND
 * click records the confirmation. Real <button> elements, keyboard
 * reachable, aria-labelled (the M31 discipline). Nothing is stored.
 */
import { t } from '@lingui/core/macro'
import type { FeatureContext } from './host'
import { parseGithubUrl, type GithubContextKind } from './github-context'
import { GITHUB_COMMAND_MESSAGE_TYPE, type GithubCommandMessage } from '../background/github-net'

/** The menu root id (the dispose + the dom tests pin the same marker). */
export const GITHUB_MENU_ID = 'vexel-github-menu'

/** The anchor shapes the menu accepts (the canary corpus pins them). */
const MENU_ANCHORS = ['[data-testid="repo-header"]', 'div.AppHeader', '[class*="AppHeader"]']

function findAnchor(doc: Document): Element | null {
  for (const selector of MENU_ANCHORS) {
    const el = doc.querySelector(selector)
    if (el !== null) return el
  }
  return null
}

const INTENTS_BY_KIND: ReadonlyMap<
  GithubContextKind,
  ReadonlyArray<{ intent: string; label: () => string }>
> = new Map([
  [
    'pull',
    [
      { intent: 'attach-diff', label: () => t`Attach the diff to the composer` },
      { intent: 'review-mode', label: () => t`Review mode: draft the review checklist` },
    ],
  ],
  ['issue', [{ intent: 'attach-thread', label: () => t`Attach the thread to the composer` }]],
  ['commit', [{ intent: 'attach-commit', label: () => t`Attach the commit to the composer` }]],
  ['file', [{ intent: 'attach-file', label: () => t`Attach the file to the composer` }]],
  ['actions', [{ intent: 'attach-log', label: () => t`Attach the failing logs to the composer` }]],
])

function sendGithubCommand(confirmedPrivate: boolean): Promise<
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
          sendMessage?: (message: GithubCommandMessage) => Promise<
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
    api?.sendMessage?.({ type: GITHUB_COMMAND_MESSAGE_TYPE, confirmedPrivate }) ??
    Promise.resolve(undefined)
  )
}

/** The registry entry's init: the canary-anchored menu. */
export function initGithubButtons(ctx: FeatureContext): () => void {
  const page = parseGithubUrl(location.href)
  if (!page.ok) return () => {}
  const anchor = findAnchor(document)
  if (anchor === null) {
    // The canary shape is gone (GitHub DOM changed) — the feature stays
    // inactive, exactly the "prefer API and canary" mitigation. Never guess.
    ctx.log.info('github', 'menu anchor missing — staying inactive')
    return () => {}
  }
  const doc = document
  const menu = doc.createElement('div')
  menu.id = GITHUB_MENU_ID
  menu.setAttribute('role', 'group')
  menu.setAttribute('aria-label', t`Vexel GitHub context`)
  const style = doc.createElement('style')
  style.textContent =
    '#' +
    GITHUB_MENU_ID +
    ' { display: inline-flex; gap: 4px; margin: 0 8px; align-items: center; }' +
    '#' +
    GITHUB_MENU_ID +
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
    const answer = await sendGithubCommand(awaitingPrivateConfirm)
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
      status.textContent = t`Grant the github.com permission in Vexel settings first.`
      return
    }
    if (answer.reason === 'auth-required') {
      status.textContent = t`Sign in to GitHub in the Vexel keychain first.`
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
