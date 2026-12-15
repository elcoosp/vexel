/**
 * M149 walkthrough — enterprise managed policy.
 *
 *   M149 (milestones/M149.md): "Managed schema covering all
 *   policy-relevant settings." / "ADMX/ADML, macOS plist, Linux JSON
 *   templates and docs." / "Audit log export for compliance."
 *
 * Run: node examples/managed-policy.mts
 */
import {
  describeManagedLocks,
  exportAuditArchive,
  parseManagedPolicyFile,
  renderPolicyTemplates,
  validatePolicyTemplates,
} from '../packages/core/src/index.ts'

// 1. The policy file: curated, typed, fail-closed.
const verdict = parseManagedPolicyFile({
  schema: 'vexel.managed-policy/v1',
  values: {
    'features.export': false,
    'secrets.scanMode': 'block',
    'voice.cloudAllowed': false,
    'piiRestore.exportMode': 'keep-placeholders',
  },
  explanation: 'Acme baseline (2027-01)',
})
console.log(
  'parse:',
  verdict.ok ? verdict.policy.pinnedPaths.length + ' pinned paths' : verdict.reason
)

// 2. The locked-UI rows (what the options page renders).
if (verdict.ok) {
  for (const row of describeManagedLocks(verdict.policy).slice(0, 2)) {
    console.log('  ' + row.path + ' = ' + String(row.value) + ' — ' + row.explanation)
  }

  // 3. The four OS projections — deterministic, CI-validated.
  const templates = renderPolicyTemplates(verdict.policy)
  console.log('admx bytes:', templates.admx.length, '| plist bytes:', templates.plist.length)
  console.log('templates valid:', validatePolicyTemplates(templates).ok)
}

// 4. The compliance archive over a hash-chained audit log.
const entries = [0, 1].map((n) => ({
  actor: 'companion' as const,
  capability: 'fs.write',
  action: 'fs.write',
  target: '/tmp/f' + String(n),
  outcome: 'ok' as const,
  seq: n,
  ts: new Date(1_700_000_000_000 + n * 1_000).toISOString(),
  prev: n === 0 ? '0'.repeat(64) : 'hash-0',
  hash: 'hash-' + String(n),
}))
const archive = exportAuditArchive(entries, { scope: 'companion', exportedAt: 1_700_100_000_000 })
console.log(
  'audit archive:',
  archive.schema,
  'entries=' + String(archive.entryCount),
  'head=' + String(archive.chainHead)
)

console.log('\nM149 example complete.')
