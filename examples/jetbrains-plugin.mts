/**
 * M164 example — the JetBrains plugin parity layer without an IDE.
 *
 * Walks the milestone the plan scopes ("Provide a JetBrains plugin with
 * the same capabilities as the VS Code integration."):
 *
 *   1. "Plugin using the companion protocol." — one session-target
 *      vocabulary over BOTH flavors (the VS Code family and the
 *      JetBrains IDEs); an unknown target refuses.
 *   2. "Compat across IDE versions." — the build-number grammar and the
 *      per-target minimum decision.
 *   3. "Passes plugin verifier." — the fixed check vocabulary; errors
 *      fail, warnings are carried named, unknown checks refuse.
 *   4. "Attach/apply flows with IDE diff UI." — the diff-dialog rows
 *      rendered over the SHARED M163 apply request; the accept path is
 *      the SAME confirm gate.
 *   5. "Parity with VS Code integration core flows." (acceptance) —
 *      the structural flow-parity gate.
 *
 * Run: node examples/jetbrains-plugin.mts
 */
import {
  EDITOR_BRIDGE_LIMITS,
  EDITOR_TARGETS,
  planIdeApplyRequest,
  confirmIdeApply,
} from '../packages/core/src/editor-bridge.ts'
import {
  JETBRAINS_REQUIRED_FLOWS,
  JETBRAINS_TARGETS,
  parseJetBrainsBuild,
  planIdeDiffPreview,
  planJetBrainsFlows,
  planPluginVerifierChecks,
  resolveIdeSessionTarget,
  resolveJetBrainsCompat,
} from '../packages/core/src/jetbrains.ts'

const NOW = 1_700_000_000_000

// 1. One session-target vocabulary over both flavors.
console.log('1. the session targets (one wire surface, two flavors)')
for (const target of [...EDITOR_TARGETS.map((t) => t.id), 'intellij', 'pycharm', 'webstorm']) {
  const verdict = resolveIdeSessionTarget(target)
  if (verdict.ok) console.log('   ' + target.padEnd(12) + verdict.family)
}
// M165 landed the terminal family (nvim/emacs/helix speak the same wire),
// so the unknown-editor probe uses an id from no family.
console.log('   textpad refused:', !resolveIdeSessionTarget('textpad').ok)

// 2. The build grammar and the compatibility decision.
console.log('\n2. compat across IDE versions')
const parsed = parseJetBrainsBuild('241.18034.55')
console.log('   241.18034.55 →', parsed.ok ? 'branch ' + String(parsed.branch) : parsed.reason)
const bad = parseJetBrainsBuild('99999.1')
console.log('   99999.1 refused:', !bad.ok)
const modern = resolveJetBrainsCompat('intellij', '241.18034.55')
const ancient = resolveJetBrainsCompat('intellij', '222.1.1')
console.log('   intellij @ 241:', modern.ok ? 'supported' : modern.reason)
console.log('   intellij @ 222:', ancient.ok ? 'supported' : ancient.reason)
for (const target of JETBRAINS_TARGETS.slice(0, 3)) {
  console.log(
    '   ' + target.id.padEnd(12) + target.product + ' (min ' + String(target.minBuild) + ')'
  )
}

// 3. The plugin verifier.
console.log('\n3. the plugin verifier ("Passes plugin verifier")')
const clean = planPluginVerifierChecks({
  targetId: 'intellij',
  build: '241.18034.55',
  checks: [{ id: 'deprecated-api-usage', severity: 'warning', message: 'ActionManager.getAction' }],
})
console.log(
  '   clean + warning:',
  clean.ok ? clean.verdict + ' (' + String(clean.errors) + ' errors)' : clean.reason
)
const failing = planPluginVerifierChecks({
  targetId: 'intellij',
  build: '241.18034.55',
  declaredSinceBuild: 222,
  checks: [],
})
if (failing.ok) {
  console.log('   since-build 222 vs min 231 →', failing.verdict)
  for (const row of failing.rows) console.log('     -', row.id, '(' + row.severity + ')')
}
const smuggled = planPluginVerifierChecks({
  targetId: 'intellij',
  build: '241.18034.55',
  checks: [{ id: 'my-own-check', severity: 'warning', message: 'x' }],
})
console.log(
  '   unknown check id refused:',
  !smuggled.ok,
  smuggled.ok ? '' : '(' + smuggled.reason + ')'
)

// 4. The IDE diff UI over the SHARED apply request.
console.log('\n4. the IDE diff UI (attach/apply flows)')
const planned = planIdeApplyRequest(
  {
    workspaceRoot: '/work/demo',
    workspaceTrusted: true,
    files: [
      { path: 'src/a.ts', base: 'one\ntwo\n', head: 'one\ntwo changed\nthree\n' },
      { path: 'src/new.ts', base: '', head: 'new file\n' },
    ],
  },
  NOW
)
if (planned.ok) {
  const preview = planIdeDiffPreview(planned.request)
  for (const row of preview.rows)
    console.log('   ' + row.label + '  [' + row.acceptLabel + '/' + row.rejectLabel + ']')
  console.log('   accept gate:', preview.confirmGate.requestId, preview.confirmGate.fingerprint)
  const confirmed = confirmIdeApply({
    request: planned.request,
    ackId: preview.confirmGate.requestId,
    ackFingerprint: preview.confirmGate.fingerprint,
    autoApply: false,
    now: NOW + EDITOR_BRIDGE_LIMITS.applyAckTtlMs - 1,
  })
  console.log('   the SAME ack gate confirms:', confirmed.ok ? confirmed.ack : confirmed.reason)
}

// 5. The structural parity gate.
console.log('\n5. parity with the VS Code integration core flows')
console.log('   required flows:', JETBRAINS_REQUIRED_FLOWS.join(', '))
const shipped = planJetBrainsFlows(JETBRAINS_REQUIRED_FLOWS)
console.log(
  '   shipped surface:',
  shipped.ok ? 'parity ok' : 'MISSING: ' + shipped.missing.join(', ')
)
const partial = planJetBrainsFlows(['attach-selection', 'apply-ack'])
console.log(
  '   partial surface refused:',
  !partial.ok,
  partial.ok ? '' : '(' + partial.reason + ': ' + partial.missing.join(', ') + ')'
)
const invented = planJetBrainsFlows([...JETBRAINS_REQUIRED_FLOWS, 'auto-send'])
console.log('   invented flow refused:', !invented.ok)
