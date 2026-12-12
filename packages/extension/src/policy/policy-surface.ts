/**
 * policy/policy-surface — the M74 options-page capability prompt and
 * revocation UI.
 *
 * M74 (milestones/M74.md): "Prompt UI states what will happen, with the
 * exact path/command and risk label" / "Policy storage and revocation UI;
 * companion enforces regardless of extension claims" / "Enterprise lock
 * (managed policy) placeholder."
 *
 * The surface renders over the PolicyPort (the companion's
 * capability.{list,check,grant,revoke} wire methods): a feature that hits
 * `E_GRANT` re-opens this surface with the pending request, the prompt
 * shows core's planGrantPrompt copy (the exact target + risk label — the
 * same text the companion error carries), and the three decision buttons
 * record once / session / always through capability.grant. The grants list
 * is the revocation UI — revoke unwinds the grant immediately (the
 * companion enforces on the next call). Under the managed lock the
 * decisions disable and the notice explains why ("the Enterprise lock
 * placeholder").
 *
 * Port note: the surface stays decoupled from the transport (the doctor /
 * site-access discipline) — companion-port.ts binds the real
 * chrome.runtime.connectNative('vexel_companion') session; tests inject
 * their own port.
 */
import { t } from '@lingui/core/macro'
import '../i18n'
import type { CapabilityGrant, GrantDuration, GrantPrompt } from '@vexel/core'
import { buildGrantInput, grantRow, type PolicyCheckInput } from './prompt-model.ts'

export interface PolicyPort {
  listGrants(): Promise<{ grants: CapabilityGrant[]; managedLock: boolean }>
  check(input?: PolicyCheckInput): Promise<{
    decision: 'granted' | 'prompt' | 'locked'
    grant?: CapabilityGrant
    prompt?: GrantPrompt
  }>
  grant(input: {
    cap: string
    wsId: string
    scope:
      | { kind: 'workspace' }
      | { kind: 'directory'; dir: string }
      | { kind: 'command'; pattern: string }
    duration: GrantDuration
  }): Promise<{ grant: CapabilityGrant }>
  revoke(id: string): Promise<{ revoked: number }>
}

const SURFACE_CSS = `
  :host { display: block; font-family: inherit; color: inherit; }
  .prompt-card { border: 1px solid var(--vx-border, #dadce0); border-radius: 10px;
    padding: 12px; margin: 8px 0; }
  .headline { font-weight: 600; font-size: 13px; margin: 0 0 6px; }
  .detail { margin: 2px 0; font-size: 12px; color: var(--vx-on-surface-muted, #80868b); }
  .risk { display: inline-block; font-size: 10.5px; font-weight: 700; text-transform: uppercase;
    border-radius: 999px; padding: 2px 8px; margin: 6px 0; letter-spacing: 0.4px; }
  .risk[data-risk="high"] { background: #fce8e6; color: #c5221f; }
  .risk[data-risk="medium"] { background: #fef7e0; color: #b06000; }
  .risk[data-risk="low"] { background: #e6f4ea; color: #137333; }
  .actions { display: flex; gap: 8px; margin-top: 8px; }
  .grant-row { display: flex; justify-content: space-between; align-items: center;
    padding: 6px 0; border-bottom: 1px solid var(--vx-border, #eceff3); }
  .grant-meta { font-family: ui-monospace, monospace; font-size: 12px; }
  .lock-notice { margin: 8px 0; font-size: 12px; color: #b06000; }
  .empty { margin: 8px 0; font-size: 12px; color: var(--vx-on-surface-muted, #80868b); }
  .status { margin-top: 8px; font-size: 11.5px; color: var(--vx-on-surface-muted, #80868b); }
  .status.error { color: #c5221f; }
  button { appearance: none; border: 1px solid var(--vx-border, #dadce0); background: transparent;
    color: var(--vx-accent, #1a73e8); font: inherit; font-size: 11.5px; font-weight: 600;
    padding: 4px 10px; border-radius: 999px; cursor: pointer; }
  button:disabled { opacity: 0.5; cursor: default; }
`

const DURATION_LABELS: Record<GrantDuration, string> = {
  once: 'Once',
  session: 'This session',
  always: 'Always',
}

/**
 * Mount the surface into `root` (the options-page container). `pending` is
 * the request a feature re-opens after an E_GRANT denial; the port may be
 * injected (tests) or bound to the live companion session.
 */
export function mountPolicySurface(
  root: HTMLElement,
  port: PolicyPort,
  pending?: PolicyCheckInput
): void {
  const host = document.createElement('vexel-policy-surface')
  host.setAttribute('data-vexel-ui', 'true')
  const shadow = host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = SURFACE_CSS
  shadow.append(style)
  const listSection = document.createElement('div')
  const promptSection = document.createElement('div')
  const lockNotice = document.createElement('div')
  const status = document.createElement('p')
  status.className = 'status'
  status.setAttribute('role', 'status')
  shadow.append(promptSection, lockNotice, listSection, status)
  root.replaceChildren(host)

  const report = (message: string): void => {
    status.textContent = message
  }

  const renderGrants = async (): Promise<void> => {
    const state = await port.listGrants()
    listSection.textContent = ''
    if (state.managedLock) {
      lockNotice.textContent = ''
      const notice = document.createElement('p')
      notice.className = 'lock-notice'
      notice.textContent = t`Capability decisions are managed by your organization's policy — prompts and remembered grants are disabled.`
      lockNotice.append(notice)
    } else {
      lockNotice.textContent = ''
    }
    if (state.grants.length === 0) {
      const empty = document.createElement('p')
      empty.className = 'empty'
      empty.textContent = t`No remembered capability decisions.`
      listSection.append(empty)
      return
    }
    for (const row of state.grants.map(grantRow)) {
      const line = document.createElement('div')
      line.className = 'grant-row'
      const meta = document.createElement('span')
      meta.className = 'grant-meta'
      meta.textContent =
        row.grant.cap + ' · ' + row.scopeLabel + ' · ' + DURATION_LABELS[row.grant.duration]
      const revoke = document.createElement('button')
      revoke.className = 'revoke'
      revoke.textContent = t`Revoke`
      revoke.addEventListener('click', () => {
        void port
          .revoke(row.grant.id)
          .then(() => {
            report('')
            return renderGrants()
          })
          .catch(() => {
            report(t`The companion refused the revocation — is it running the M74 policy surface?`)
          })
      })
      line.append(meta, revoke)
      listSection.append(line)
    }
  }

  const renderPrompt = async (input: PolicyCheckInput): Promise<void> => {
    const answer = await port.check(input)
    promptSection.textContent = ''
    if (answer.decision === 'granted' || answer.prompt === undefined) return
    const card = document.createElement('div')
    card.className = 'prompt-card'
    const headline = document.createElement('p')
    headline.className = 'headline'
    headline.textContent = answer.prompt.headline
    card.append(headline)
    for (const line of answer.prompt.detail) {
      const detail = document.createElement('p')
      detail.className = 'detail'
      detail.textContent = line
      card.append(detail)
    }
    const risk = document.createElement('span')
    risk.className = 'risk'
    risk.setAttribute('data-risk', answer.prompt.risk)
    risk.textContent = answer.prompt.risk + ' risk'
    card.append(risk)
    const actions = document.createElement('div')
    actions.className = 'actions'
    const locked = answer.decision === 'locked'
    for (const duration of answer.prompt.durations) {
      const button = document.createElement('button')
      button.setAttribute('data-duration', duration)
      button.textContent = DURATION_LABELS[duration]
      button.disabled = locked
      button.addEventListener('click', () => {
        if (locked) return
        void port
          .grant(buildGrantInput(answer.prompt as GrantPrompt, duration))
          .then(() => {
            report('')
            void renderGrants()
            promptSection.textContent = ''
          })
          .catch(() => {
            report(t`The companion refused the decision — is it running the M74 policy surface?`)
          })
      })
      actions.append(button)
    }
    card.append(actions)
    promptSection.append(card)
  }

  void renderGrants()
  if (pending !== undefined) void renderPrompt(pending)
}
