/**
 * RFC-0002 example — companion tool composition with human gates, end to
 * end on this machine: a REAL stdio MCP server process is spawned (the
 * M97 manager performs the initialize handshake and every tools/call
 * round trip against it), a SIGNED manifest is verified (the M141
 * signature envelope), and the run machine drives the chain with a human
 * gate before the mutating step — preview, confirm, undo, exactly the
 * M17 write-pipeline contract.
 *
 *   "Execution through the existing policy engine: every step re-checked,
 *    the run aborts fail-closed on the first denial."
 *   "A human gate before every mutating step: preview, confirm, undo —
 *    the M17 write-pipeline contract, unchanged."
 *   "No background execution, no scheduling: the composition runs only
 *    while the user is driving it."
 *
 * This walkthrough stands in for the daemon's `composition.*` wire
 * surface (packages/companion/src/services/index.ts) and the
 * `vexel composition <manifest.json>` CLI (composition-cli.ts): the same
 * machine, the same seams — the script plays the driver the user is.
 *
 * Run: node examples/composition-gate.mts
 */
import fsSync from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createCompanionMcpManager } from '../packages/companion/src/mcp.ts'
import { parseMcpServerConfig } from '../packages/core/src/mcp-client.ts'
import {
  confirmGate,
  createCompositionRun,
  nextCompositionAction,
  parseCompositionDocument,
  planCompositionUndo,
  recordStepResult,
  recordUndoResult,
  signCompositionManifest,
  verifyCompositionManifest,
  type CompositionManifest,
  type RegistryKeyLike,
} from '../packages/core/src/mcp-composition.ts'

const section = (title: string): void => console.log('\n== ' + title + ' ==')

// 1. The stub MCP server: a real child process speaking the MCP reference
//    dialect over stdio (spawn → handshake → tools/call).
const SERVER_SCRIPT = `
const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n')
let buffer = ''
process.stdin.on('data', (chunk) => {
  buffer += chunk.toString('utf8')
  let nl
  while ((nl = buffer.indexOf('\\n')) !== -1) {
    const frame = JSON.parse(buffer.slice(0, nl))
    buffer = buffer.slice(nl + 1)
    if (frame.method === 'initialize') {
      reply(frame.id, { protocolVersion: frame.params.protocolVersion, capabilities: {}, serverInfo: { name: 'notes-demo', version: '1.0.0' } })
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\\n')
    } else if (frame.method === 'notifications/initialized') {
      // no answer to a notification
    } else if (frame.method === 'tools/list') {
      reply(frame.id, { tools: [{ name: 'search', description: 'find notes' }, { name: 'append', description: 'append a note' }, { name: 'erase', description: 'erase a note' }] })
    } else if (frame.method === 'tools/call') {
      reply(frame.id, { content: [{ type: 'text', text: frame.params.name + ':' + JSON.stringify(frame.params.arguments ?? {}) }], isError: false })
    } else if (frame.method === 'ping') {
      reply(frame.id, {})
    } else {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: frame.id, error: { code: -32601, message: 'method not found' } }) + '\\n')
    }
  }
})
`

// 2. The signed manifest: "declared, signed, reviewed like the M141
//    bundles" — the signature envelope rides the same registry-key shape.
const MANIFEST: CompositionManifest = {
  schema: 'vexel.composition/v1',
  id: 'review-then-record',
  steps: [
    {
      id: 'scan',
      server: 'notes',
      tool: 'search',
      mutating: false,
      args: { q: 'draft' },
      undo: null,
    },
    {
      id: 'record',
      server: 'notes',
      tool: 'append',
      mutating: true,
      args: { text: 'hello from the gate' },
      undo: { tool: 'erase', args: { text: 'hello from the gate' } },
    },
    {
      id: 'verify',
      server: 'notes',
      tool: 'search',
      mutating: false,
      args: { q: 'hello' },
      undo: null,
    },
  ],
}

const KEY: RegistryKeyLike = {
  keyId: 'demo-composition-key',
  material: new TextEncoder().encode('demo-signing-material'),
}

section('1. a real stdio MCP server process (spawn + handshake)')
// The manager owns the process lifetime (stop() closes it); the config
// rides the fail-closed parser the daemon uses (envSecretRefs resolve
// through the M86 keychain at spawn time — none here). The server script
// lands in the OS tmp dir (the per-arg length cap makes inline `-e`
// scripts a no-go — the parser is right).
const serverScriptPath = path.join(os.tmpdir(), 'vexel-composition-demo-server.mjs')
fsSync.writeFileSync(serverScriptPath, SERVER_SCRIPT)
const config = parseMcpServerConfig(
  JSON.stringify({
    schema: 'vexel.mcp-server/v1',
    name: 'notes',
    transport: 'stdio',
    command: process.execPath,
    args: [serverScriptPath],
    trust: 'untrusted',
    timeoutMs: 5_000,
  })
)
if (!config.ok) throw new Error('config invalid: ' + config.violations.join('; '))

const manager = createCompanionMcpManager({ servers: [config.config], restartBaseMs: 20 })
const connected = await manager.connect('notes')
if (!connected.ok) throw new Error('handshake failed: ' + connected.reason)
console.log('  session ready: ' + (manager.status()[0]?.serverName ?? '?'))

section('2. the signed manifest verifies (M141 envelope, same key shape)')
const signed = await signCompositionManifest(JSON.stringify(MANIFEST), KEY.keyId, KEY.material)
const verdict = await verifyCompositionManifest(signed, [KEY])
console.log(
  '  verdict: ' + (verdict.ok ? 'ok, key ' + verdict.keyId : 'refused: ' + JSON.stringify(verdict))
)
if (!verdict.ok) process.exit(1)

section('3. the parse gate refuses scheduling surface (no background execution)')
const scheduled = JSON.stringify({
  ...MANIFEST,
  steps: [{ id: 'scan', server: 'notes', tool: 'search', mutating: false, cron: '* * * * *' }],
})
const refused = parseCompositionDocument(scheduled)
console.log(
  '  scheduled manifest → ' +
    (refused.ok ? 'ACCEPTED (wrong!)' : 'refused: ' + refused.reason + ' — ' + refused.detail)
)

section('4. the drive: every step re-checked, gate before the mutation')
const run = createCompositionRun(verdict.manifest)
let gateAnswer = 'confirm'
for (let pass = 0; pass < 64; pass++) {
  const decision = nextCompositionAction(run, (params) => {
    // The policy seam: here the caller grants everything — the daemon's
    // composition.step runs the REAL requireGrant('mcp.call', params)
    // against the M74 store instead (same target: mcp:<server>/<tool>).
    console.log('    grant check → mcp:' + params.server + '/' + params.tool + ' ✓')
    return true
  })
  if (decision.action === 'done') {
    console.log('  chain completed: ' + run.executed.length + ' step(s) executed')
    break
  }
  if (decision.action === 'deny') {
    console.log('  DENIED at ' + decision.stepId + ' → ' + decision.reason + ' (fail-closed)')
    break
  }
  if (decision.action === 'gate') {
    console.log(
      '  GATE ' +
        decision.preview.stepId +
        ' · ' +
        decision.preview.server +
        '/' +
        decision.preview.tool +
        ' · MUTATING (undo: ' +
        (decision.preview.undoTool ?? 'none declared') +
        ', args ' +
        decision.preview.argsBytes +
        ' B)'
    )
    confirmGate(run, gateAnswer)
    continue
  }
  const called = await manager.call(
    decision.params.server,
    decision.params.tool,
    decision.params.arguments
  )
  if (called.ok && !called.value.isError) {
    console.log('  ' + decision.step.id + ' → ' + called.value.text)
    recordStepResult(run, true, called.value.text)
  } else {
    const reason = called.ok ? called.value.text : called.reason
    console.log('  ' + decision.step.id + ' → ERROR: ' + reason + ' (run aborts fail-closed)')
    recordStepResult(run, false, reason)
    break
  }
}

section('5. the undo contract — the declared chain runs through the real server')
const undo = planCompositionUndo(run)
if (undo.length === 0) {
  console.log('  nothing executed that declares an undo — the chain stays as-is')
} else {
  for (const call of undo) {
    const done = await manager.call(call.params.server, call.params.tool, call.params.arguments)
    const ok = done.ok && !done.value.isError
    recordUndoResult(run, call.stepId, ok)
    console.log(
      '  undo ' + call.stepId + ' → ' + call.tool + ': ' + (ok ? done.value.text : 'DENIED/failed')
    )
  }
}

section('6. stop — no background surface survives the drive')
await manager.stop()
console.log('  manager stopped; the run lived only inside this script (no timer, no queue)')
