/**
 * M163 example — the editor bridge (VS Code integration) without an IDE.
 *
 * Walks the milestone the plan scopes ("Provide a VS Code extension to
 * send selections, diagnostics and diffs to the composer and apply
 * changes from the browser back to the editor."):
 *
 *   1. "Extension with commands for attach selection/file/diagnostics/
 *      diff." — the fail-closed command grammar and the composed
 *      payloads the editor sends.
 *   2. The thin client — every command plans onto the EXISTING M146
 *      wire methods (automation.attach / automation.insert); there is
 *      no second page executor and no send path.
 *   3. "Apply-from-browser through the companion with confirmation in
 *      editor." — the apply round trip: request → editor ack (id +
 *      fingerprint) → settled write.
 *   4. "No apply without editor-side acknowledgment (setting)." — the
 *      editor.autoApply setting is the only bypass and the verdict says
 *      which ack fired.
 *   5. "Workspace sync with Vexel workspaces and policies." — folders →
 *      the M16 registry, with the trust states the flows must honor.
 *   6. "Telemetry-free diagnostics." — identity-shaped fields are
 *      refused by name.
 *   7. "Works on VS Code and forks." — one target vocabulary, one
 *      extension-host contract.
 *
 * Run: node examples/editor-bridge.mts
 */
import {
  EDITOR_TARGETS,
  confirmIdeApply,
  parseIdeCommandParams,
  planIdeApplyRequest,
  planIdeAttach,
  planWorkspaceSync,
} from '../packages/core/src/editor-bridge.ts'

const NOW = 1_700_000_000_000

// 1. The four attach commands, fail-closed.
console.log('1. the attach commands (fail-closed grammar)')
const selection = {
  path: 'src/engine/scheduler.ts',
  start: { line: 40, character: 0 },
  end: { line: 43, character: 8 },
  text: 'const slot = schedule(step)\nconst slot2 = schedule(step2)\n',
}
const diagnostics = {
  diagnostics: [
    { severity: 'error', path: 'src/a.ts', line: 11, message: "Property 'x' does not exist" },
    { severity: 'warning', path: 'src/b.ts', line: 2, message: 'unused import', source: 'tslint' },
  ],
}
const parsed = parseIdeCommandParams('attach-selection', selection)
console.log('   attach-selection parsed:', parsed.ok)
console.log(
  '   attach-diagnostics parsed:',
  parseIdeCommandParams('attach-diagnostics', diagnostics).ok
)
const hostile = parseIdeCommandParams('attach-selection', {
  ...selection,
  path: '../secrets.env',
})
console.log('   traversal path refused:', !hostile.ok)

// 2. The thin-client wire plan — the M146 methods, no second executor.
console.log('\n2. the wire plan (thin client over the companion protocol)')
const filePlan = planIdeAttach('attach-file', { path: 'logs/run.txt', note: 'the failed run' })
if (filePlan.ok) {
  console.log('   attach-file →', filePlan.wire.method, JSON.stringify(filePlan.wire.params))
}
const selectionPlan = planIdeAttach('attach-selection', selection)
if (selectionPlan.ok && selectionPlan.wire.method === 'automation.insert') {
  console.log(
    '   attach-selection →',
    selectionPlan.wire.method,
    'payload',
    String(selectionPlan.wire.params['text']).split('\n')[0]
  )
  console.log('   payload tokens:', selectionPlan.payloadTokens)
}

// 3. The apply round trip with confirmation.
console.log('\n3. the apply round trip (editor → browser → editor)')
const planned = planIdeApplyRequest(
  {
    workspaceRoot: '/work/demo',
    workspaceTrusted: true,
    files: [{ path: 'src/a.ts', base: 'const a = 1\n', head: 'const a = 2\n' }],
    summary: 'the fix from the chat',
  },
  NOW
)
if (planned.ok) {
  console.log('   request', planned.request.id, 'fingerprint', planned.request.fingerprint)
  const confirmed = confirmIdeApply({
    request: planned.request,
    ackId: planned.request.id,
    ackFingerprint: planned.request.fingerprint,
    autoApply: false,
    now: NOW + 1_000,
  })
  console.log('   editor confirmed:', confirmed.ok ? confirmed.ack : confirmed.reason)
}

// 4. "No apply without editor-side acknowledgment (setting)."
console.log('\n4. the ack gate')
if (planned.ok) {
  const refused = confirmIdeApply({ request: planned.request, autoApply: false, now: NOW + 1_000 })
  console.log('   without any ack:', refused.ok ? 'confirmed' : refused.reason)
  const auto = confirmIdeApply({ request: planned.request, autoApply: true, now: NOW + 1_000 })
  console.log('   with editor.autoApply on:', auto.ok ? auto.ack : auto.reason)
}

// 5. Workspace sync over the M16 registry.
console.log('\n5. workspace sync')
const sync = planWorkspaceSync({
  editorFolders: ['/work/demo', '/work/locked', '/work/other'],
  workspaces: [
    { root: '/work/demo', trusted: true },
    { root: '/work/locked', trusted: false },
  ],
})
if (sync.ok) {
  console.log(
    '   connected:',
    sync.plan.connected.map((c) => c.folder + (c.trusted ? ' (trusted)' : ' (UNTRUSTED)'))
  )
  console.log('   to register:', sync.plan.toRegister)
}

// 6. Telemetry-free diagnostics.
console.log('\n6. telemetry-free diagnostics')
const tracking = parseIdeCommandParams('attach-diagnostics', {
  diagnostics: [{ severity: 'error', path: 'a.ts', line: 1, message: 'm', machineId: 'nope' }],
})
console.log('   machineId refused:', !tracking.ok, tracking.ok ? '' : '(' + tracking.reason + ')')

// 7. VS Code and forks over one contract.
console.log('\n7. the editor targets')
for (const target of EDITOR_TARGETS) {
  console.log('   ' + target.id.padEnd(10) + target.name + ' — ' + target.extensionHostContract)
}
