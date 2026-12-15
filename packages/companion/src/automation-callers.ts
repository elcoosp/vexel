/**
 * M146 (milestones/M146.md) — the automation caller consent store.
 *
 * "Externally connectable messaging restricted to allowlisted extension
 * IDs with permission prompt." — the companion persists the caller
 * allowlist and the consent records the extension enforces on
 * `chrome.runtime.onMessageExternal`. The store rides the M74
 * policy.json discipline: 0600, fail-closed parse over the core tables
 * (`parseAutomationAllowlist` + `planCallerConsent`), the operator
 * authorizes through `vexel callers authorize <extension-id>` and the
 * extension reads the state through the `automation.callers` wire
 * method. The file lives under the companion state dir — same trust
 * boundary as trust.json.
 */
import fsSync from 'node:fs'
import path from 'node:path'
import { parseAutomationAllowlist, planCallerConsent, type ConsentPlan } from '@vexel/core'

export interface AutomationCallerState {
  /** The extension IDs allowed to CONNECT (the outer fence). */
  allowlist: string[]
  /** The subset the operator consented to (the inner fence). */
  consented: string[]
}

export interface CallerStorePorts {
  read(path: string): string | null
  write(path: string, data: string): void
}

const SCHEMA_COMMENT =
  '// vexel.automation-callers/v1 — managed by `vexel callers`; do not hand-edit\n'

/** The default store path: <stateDir>/automation-callers.json. */
export function automationCallersPath(stateDir: string): string {
  return path.join(stateDir, 'automation-callers.json')
}

function livePorts(): CallerStorePorts {
  return {
    read: (p) => (fsSync.existsSync(p) ? fsSync.readFileSync(p, 'utf8') : null),
    write: (p, data) => {
      fsSync.mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 })
      fsSync.writeFileSync(p, data, { mode: 0o600 })
    },
  }
}

/**
 * Read the caller state; a missing file answers the honest empty state
 * (no callers configured), a malformed one answers an empty allowlist —
 * fail closed: no parse, no callers, no automation.
 */
export function readAutomationCallers(
  filePath: string,
  ports: CallerStorePorts = livePorts()
): AutomationCallerState {
  const raw = ports.read(filePath)
  if (raw === null) return { allowlist: [], consented: [] }
  try {
    const parsed = JSON.parse(raw.replace(/^\/\/.*$/gm, '')) as unknown
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return { allowlist: [], consented: [] }
    }
    const record = parsed as { allowlist?: unknown; consented?: unknown }
    const allowlist = parseAutomationAllowlist(record['allowlist'])
    const consented = parseAutomationAllowlist(record['consented'])
    if (!allowlist.ok || !consented.ok) return { allowlist: [], consented: [] }
    // Consent never widens the allowlist (the inner fence rides the outer).
    return {
      allowlist: allowlist.callers,
      consented: consented.callers.filter((c) => allowlist.callers.includes(c)),
    }
  } catch {
    return { allowlist: [], consented: [] }
  }
}

/** Persist the caller state (0600). */
export function writeAutomationCallers(
  filePath: string,
  state: AutomationCallerState,
  ports: CallerStorePorts = livePorts()
): void {
  ports.write(
    filePath,
    SCHEMA_COMMENT +
      JSON.stringify({ allowlist: state.allowlist, consented: state.consented }, null, 2) +
      '\n'
  )
}

/** Authorize or revoke one caller through the core consent plan. */
export function planCallerStoreChange(input: {
  action: 'authorize' | 'revoke'
  callerId: string
  state: AutomationCallerState
}): ConsentPlan & { allowlistAfter?: string[] } {
  if (input.action === 'authorize') {
    if (!input.state.allowlist.includes(input.callerId)) {
      // Authorizing implies allowing to connect: the outer fence grows
      // with the consent (the operator typed the id deliberately).
      const allowlist = [...input.state.allowlist, input.callerId].sort()
      const consent = planCallerConsent({
        action: 'authorize',
        callerId: input.callerId,
        consented: input.state.consented,
      })
      if (!consent.ok) return consent
      return { ...consent, allowlistAfter: allowlist }
    }
    const consent = planCallerConsent({
      action: 'authorize',
      callerId: input.callerId,
      consented: input.state.consented,
    })
    if (!consent.ok) return consent
    return { ...consent, allowlistAfter: input.state.allowlist }
  }
  const consent = planCallerConsent({
    action: 'revoke',
    callerId: input.callerId,
    consented: input.state.consented,
  })
  return consent
}
