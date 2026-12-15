/**
 * M165 example — the terminal editor integrations without an editor.
 *
 * Walks the milestone the plan scopes ("Provide light integrations for
 * terminal editors via the CLI and a small protocol client."):
 *
 *   1. "Neovim Lua plugin; Emacs package; Helix recipes." — the target
 *      vocabulary with its client technologies, the unioned
 *      session-target resolution over all three families, and the
 *      thin-client drift gate.
 *   2. "Commands: attach selection, buffer, diagnostics, diff; apply
 *      patches." — the argv grammar (the CLI/LSP-style protocol) and
 *      the thin-client wire plans (byte-identical to the M163 attach
 *      plans).
 *   3. "Core attach/apply flows work in each editor." (acceptance) —
 *      the flow-parity gate per editor and the apply round trip: the
 *      rendered unified patch whose header echoes the SAME ack gate
 *      inputs (id + fingerprint, or the autoApply setting).
 *   4. "Docs verified by scripted run." (acceptance) — the doc command
 *      lines parse fail-closed (the unit test is the scripted run; the
 *      example shows the same grammar).
 *
 * Run: node examples/terminal-editors.mts
 */
import { planIdeApplyRequest } from '../packages/core/src/editor-bridge.ts'
import {
  TERMINAL_EDITOR_CLIENT_FILES,
  TERMINAL_EDITOR_COMMANDS,
  TERMINAL_EDITOR_TARGETS,
  parseTerminalEditorArgv,
  planIdeSessionTargetAll,
  planTerminalApplyPatch,
  planTerminalEditorClients,
  planTerminalEditorCommand,
  planTerminalEditorFlows,
  resolveTerminalEditorTarget,
} from '../packages/core/src/terminal-editors.ts'

const NOW = 1_700_000_000_000

// 1. The targets: three editors, three client technologies, one protocol.
console.log('1. the terminal editor targets (the CLI is the protocol)')
for (const target of TERMINAL_EDITOR_TARGETS) {
  console.log(
    '   ' + target.id.padEnd(6) + target.name.padEnd(8) + target.client.padEnd(14) + target.protocol
  )
}
console.log('   textpad refused:', !resolveTerminalEditorTarget('textpad').ok)
for (const id of ['vscode', 'intellij', 'nvim', 'emacs', 'helix']) {
  const verdict = planIdeSessionTargetAll(id)
  if (verdict.ok) console.log('   ' + id.padEnd(9) + '→ family ' + verdict.family)
}

// 2. The argv grammar → the thin-client wire plan.
console.log('\n2. the `vexel editor` grammar and the byte-identical wire plans')
const lines = [
  "vexel editor attach-selection --path src/a.ts --start 2:0 --end 8:4 --text 'const answer = 42'",
  'vexel editor attach-buffer --path src/main.py --text "import os\\ndef main():\\n    pass"',
  'vexel editor attach-diagnostics --params \'{"diagnostics":[{"severity":"error","path":"src/a.ts","line":11,"message":"x is not defined"}]}\'',
  'vexel editor attach-diff --path src/a.ts --mode range --ref v1.2.0',
]
for (const line of lines) {
  const tokens: string[] = []
  let current = ''
  let quote: string | null = null
  for (const ch of line) {
    if (quote !== null) {
      if (ch === quote) quote = null
      else current += ch
    } else if (ch === "'" || ch === '"') {
      quote = ch
    } else if (ch === ' ') {
      if (current.length > 0) tokens.push(current)
      current = ''
    } else {
      current += ch
    }
  }
  if (current.length > 0) tokens.push(current)
  const parsed = parseTerminalEditorArgv(tokens)
  if (!parsed.ok) {
    console.log('   refused:', parsed.reason)
    continue
  }
  const planned = planTerminalEditorCommand(parsed.command, parsed.params)
  if (planned.ok) {
    console.log(
      '   ' +
        parsed.command.padEnd(18) +
        '→ ' +
        planned.wire.method +
        ' (' +
        String(planned.payloadTokens ?? 0) +
        ' tokens est)'
    )
  } else {
    console.log('   ' + parsed.command.padEnd(18) + '→ refused: ' + planned.reason)
  }
}
const send = parseTerminalEditorArgv(['vexel', 'editor', 'send'])
console.log('   send refused:', !send.ok && send.reason === 'send-refused')

// 3. The apply round trip: plan → render the patch → the SAME ack gate.
console.log('\n3. the apply round trip (browser → claim → patch → editor ack)')
const planned = planIdeApplyRequest(
  {
    workspaceRoot: '/work/demo',
    workspaceTrusted: true,
    files: [{ path: 'src/a.ts', base: 'const a = 1\n', head: 'const a = 2\n' }],
    summary: 'the answer fix',
  },
  NOW
)
if (planned.ok) {
  const rendered = planTerminalApplyPatch(planned.request)
  if (rendered.ok) {
    console.log(rendered.patch)
    console.log(
      '   ack gate inputs — id: ' + rendered.ack.id + ', fingerprint: ' + rendered.ack.fingerprint
    )
  }
}

// 4. The per-editor structural gates (the clients cannot drift).
console.log('4. the structural gates (flows per editor, clients committed)')
for (const target of TERMINAL_EDITOR_TARGETS) {
  const flows = planTerminalEditorFlows(target.id, [...TERMINAL_EDITOR_COMMANDS])
  console.log('   ' + target.id.padEnd(6) + (flows.ok ? 'flows ok' : 'flows refused'))
}
const missingFlows = planTerminalEditorFlows('nvim', ['attach-selection'])
console.log(
  '   nvim minus four flows refused:',
  !missingFlows.ok && missingFlows.reason === 'parity-missing'
)
for (const client of TERMINAL_EDITOR_CLIENT_FILES) {
  console.log('   client: ' + client.path)
}
const ghost = planTerminalEditorClients('emacs', ';; no commands here')
console.log(
  '   a client missing every flow refused:',
  !ghost.ok && ghost.missing.length === TERMINAL_EDITOR_COMMANDS.length
)
