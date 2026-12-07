/**
 * M34 (milestones/M34.md) — the M18 outbound-secrets gate, extracted.
 *
 * No workspace document reaches the Inserter without this gate: bridge-served
 * documents carry the bridge's masked findings report (dialog: attach /
 * redact / allowlist / cancel), zero-server documents take the local
 * `secrets.scanMode` decision. Returns the content to attach, or null.
 */
import { rpc } from '@vexel/protocol'
import { redactSecrets } from '@vexel/core'
import { t } from '@lingui/core/macro'
import type { NotifyFn } from '../notify.ts'
import { showSecretsDialog } from '../secrets-dialog.ts'
import { decideOutboundScan, findingsSummary } from '../secrets-scan.ts'
import { getSettingsSnapshot } from '../../settings/store.ts'

export type OutboundReport = {
  findings?: ReadonlyArray<{
    ruleId: string
    line: number
    col: number
    preview: string
    length: number
  }>
} | null

export async function guardOutboundDocument(
  notify: NotifyFn,
  relPath: string,
  content: string,
  opts: { fromBridge: boolean; report: OutboundReport }
): Promise<string | null> {
  if (opts.fromBridge) {
    const findings = opts.report?.findings ?? []
    if (findings.length === 0) return content
    const choice = await showSecretsDialog({
      relPath,
      findings,
      onAllowlist: (rules) =>
        rpc('secrets.allow', {
          path: relPath,
          rules: [...rules],
          justification: 'Attachment allowlist chosen in the Vexel attach dialog (' + relPath + ')',
          ttlDays: 30,
        }).then((r) => r.ok),
    })
    if (choice.action === 'cancel') return null
    if (choice.action === 'redact') return redactSecrets(content).content
    return content
  }
  const decision = decideOutboundScan(content, getSettingsSnapshot().secrets.scanMode)
  if (!decision.proceed) {
    notify({
      title: t`Send blocked — possible secrets: ${findingsSummary(decision.findings)}`,
      kind: 'error',
    })
    return null
  }
  if (decision.findings.length > 0) {
    notify({
      title: t`Possible secrets detected: ${findingsSummary(decision.findings)}`,
      kind: 'info',
    })
  }
  return decision.content
}
